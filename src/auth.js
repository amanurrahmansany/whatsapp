import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { promisify } from 'node:util';
import { atomicWriteJson } from './atomic-fs.js';
import { base32Encode, generateTotpSecret, totpUri, verifyTotp } from './totp.js';

const scrypt = promisify(crypto.scrypt);
const SCRYPT = { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
const KEY_LENGTH = 32;
const ISSUER = 'WhatsApp Gateway';
const TICKET_TTL_MS = 10 * 60 * 1000;
const TICKET_MAX_ATTEMPTS = 5;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILURES_PER_ACCOUNT = 8;
const MAX_FAILURES_PER_IP = 30;
const RECOVERY_CODE_COUNT = 8;

export const ROLES = ['admin', 'operator'];
export const MIN_PASSWORD_LENGTH = 10;

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scrypt(password, salt, KEY_LENGTH, SCRYPT);
  return `scrypt$${salt.toString('base64')}$${key.toString('base64')}`;
}

async function verifyPassword(password, stored) {
  const [, salt, key] = String(stored).split('$');
  const actual = await scrypt(password, Buffer.from(salt, 'base64'), KEY_LENGTH, SCRYPT);
  return crypto.timingSafeEqual(actual, Buffer.from(key, 'base64'));
}

function hashRecoveryCode(code) {
  const clean = String(code).toUpperCase().replace(/[^A-Z2-7]/g, '');
  return crypto.createHash('sha256').update(clean).digest('hex');
}

function createRecoveryCodes() {
  return Array.from({ length: RECOVERY_CODE_COUNT }, () => {
    const raw = base32Encode(crypto.randomBytes(10)).slice(0, 12);
    return `${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8)}`;
  });
}

function normalizeUsername(value) {
  const username = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!/^[a-z0-9][a-z0-9._-]{2,31}$/.test(username)) {
    throw httpError(400, 'Username must be 3-32 characters: letters, numbers, dot, dash or underscore.');
  }
  return username;
}

function checkPassword(value) {
  if (typeof value !== 'string' || value.length < MIN_PASSWORD_LENGTH || value.length > 128) {
    throw httpError(400, `Password must be ${MIN_PASSWORD_LENGTH}-128 characters.`);
  }
  return value;
}

function checkRole(value) {
  if (!ROLES.includes(value)) throw httpError(400, 'Role must be "admin" or "operator".');
  return value;
}

function publicUser(user) {
  return {
    id: user.id,
    username: user.username,
    role: user.role,
    disabled: Boolean(user.disabled),
    twoFactor: Boolean(user.totpSecret),
    recoveryCodesLeft: user.recoveryCodes?.length || 0,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
  };
}

/**
 * Users, passwords, authenticator codes and sessions.
 * Users live in one JSON file; sessions live in memory, so a restart signs everyone out.
 */
export class AuthService {
  constructor({ usersFile, sessionTtlMs = 12 * 60 * 60 * 1000, now = Date.now }) {
    this.usersFile = usersFile;
    this.sessionTtlMs = sessionTtlMs;
    this.now = now;
    this.users = [];
    this.sessions = new Map();
    this.tickets = new Map();
    this.failures = new Map();
    this.lock = Promise.resolve();
    this.dummyHash = null;
  }

  /** Read users from disk. Only a missing file means "no users": a damaged one must not reopen setup. */
  async load() {
    let raw;
    try {
      raw = await fs.readFile(this.usersFile, 'utf8');
    } catch (err) {
      if (err.code !== 'ENOENT') throw err;
      this.users = [];
      return;
    }
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = null;
    }
    if (!Array.isArray(parsed?.users)) {
      throw new Error(`User file is damaged: ${this.usersFile}`);
    }
    this.users = parsed.users;
  }

  /** Run one change at a time on the latest file content, then save it. */
  #update(change) {
    const run = this.lock.then(async () => {
      await this.load();
      const draft = structuredClone(this.users);
      const result = await change(draft);
      await atomicWriteJson(this.usersFile, { users: draft });
      await fs.chmod(this.usersFile, 0o600);
      this.users = draft;
      return result;
    });
    this.lock = run.catch(() => {});
    return run;
  }

  /** Pick up changes made by scripts/reset-user.mjs while the gateway is running. */
  #reload() {
    const run = this.lock.then(() => this.load());
    this.lock = run.catch(() => {});
    return run;
  }

  needsSetup() {
    return this.users.length === 0;
  }

  listUsers() {
    return this.users.map(publicUser);
  }

  // --- Failed attempt limits ---

  #recentFailures(key) {
    const cutoff = this.now() - FAILURE_WINDOW_MS;
    const recent = (this.failures.get(key) || []).filter((at) => at > cutoff);
    if (recent.length) this.failures.set(key, recent);
    else this.failures.delete(key);
    return recent;
  }

  #assertNotLimited(ip, username) {
    if (
      this.#recentFailures(`ip:${ip}`).length >= MAX_FAILURES_PER_IP
      || this.#recentFailures(`user:${ip}:${username}`).length >= MAX_FAILURES_PER_ACCOUNT
    ) {
      throw httpError(429, 'Too many failed attempts. Try again in 15 minutes.');
    }
  }

  #recordFailure(ip, username) {
    if (this.failures.size > 5000) {
      for (const key of [...this.failures.keys()]) this.#recentFailures(key);
    }
    for (const key of [`ip:${ip}`, `user:${ip}:${username}`]) {
      this.failures.set(key, [...this.#recentFailures(key), this.now()]);
    }
  }

  // --- Sign in: password first, then authenticator code ---

  async setup({ username, password }) {
    if (!this.needsSetup()) throw httpError(409, 'Setup is already complete.');
    const name = normalizeUsername(username);
    const passwordHash = await hashPassword(checkPassword(password));
    const user = await this.#update((users) => {
      if (users.length > 0) throw httpError(409, 'Setup is already complete.');
      const created = this.#newUser(name, passwordHash, 'admin');
      users.push(created);
      return created;
    });
    return this.#issueTicket(user);
  }

  async login({ username, password, ip }) {
    const name = typeof username === 'string' ? username.trim().toLowerCase().slice(0, 64) : '';
    this.#assertNotLimited(ip, name);
    await this.#reload();
    const user = this.users.find((u) => u.username === name);
    this.dummyHash ??= await hashPassword(crypto.randomUUID());
    const candidate = typeof password === 'string' ? password.slice(0, 128) : '';
    const matches = await verifyPassword(candidate, user?.passwordHash || this.dummyHash);
    if (!user || !matches || user.disabled) {
      this.#recordFailure(ip, name);
      throw httpError(401, 'Incorrect username or password.');
    }
    return this.#issueTicket(user);
  }

  #issueTicket(user) {
    const now = this.now();
    for (const [key, ticket] of this.tickets) {
      if (ticket.expiresAt <= now) this.tickets.delete(key);
    }
    const id = crypto.randomBytes(32).toString('base64url');
    const secret = user.totpSecret ? null : generateTotpSecret();
    this.tickets.set(id, {
      userId: user.id,
      passwordHash: user.passwordHash,
      secret,
      attempts: 0,
      expiresAt: now + TICKET_TTL_MS,
    });
    return {
      ticket: id,
      username: user.username,
      step: secret ? 'enroll' : 'code',
      secret,
      otpauthUri: secret ? totpUri({ secret, username: user.username, issuer: ISSUER }) : null,
    };
  }

  ticketUsername(ticketId) {
    const ticket = this.tickets.get(ticketId);
    return this.users.find((u) => u.id === ticket?.userId)?.username || null;
  }

  /** Finish sign-in. First use saves the authenticator secret and returns the recovery codes once. */
  async verify({ ticket: ticketId, code, ip }) {
    const ticket = typeof ticketId === 'string' ? this.tickets.get(ticketId) : null;
    if (!ticket || ticket.expiresAt <= this.now()) {
      this.tickets.delete(ticketId);
      throw httpError(410, 'This sign-in has expired. Start again.');
    }
    const username = this.ticketUsername(ticketId) || '';
    this.#assertNotLimited(ip, username);
    // Counted before any await, so parallel guesses cannot pass the limit.
    ticket.attempts += 1;
    if (ticket.attempts >= TICKET_MAX_ATTEMPTS) this.tickets.delete(ticketId);

    let recoveryCodes = null;
    let usedRecoveryCode = false;
    try {
      const user = await this.#update((users) => {
        const target = users.find((u) => u.id === ticket.userId);
        const stale = !target || target.disabled || target.passwordHash !== ticket.passwordHash
          || Boolean(target.totpSecret) === Boolean(ticket.secret);
        if (stale) {
          this.tickets.delete(ticketId);
          throw httpError(410, 'This sign-in has expired. Start again.');
        }
        const step = verifyTotp(ticket.secret || target.totpSecret, code, {
          nowMs: this.now(),
          lastUsedStep: ticket.secret ? 0 : target.lastTotpStep || 0,
        });
        if (step !== null) {
          target.lastTotpStep = step;
        } else if (!ticket.secret && target.recoveryCodes?.includes(hashRecoveryCode(code))) {
          const used = hashRecoveryCode(code);
          target.recoveryCodes = target.recoveryCodes.filter((h) => h !== used);
          usedRecoveryCode = true;
        } else {
          throw httpError(401, 'Incorrect code.');
        }
        if (ticket.secret) {
          target.totpSecret = ticket.secret;
          recoveryCodes = createRecoveryCodes();
          target.recoveryCodes = recoveryCodes.map(hashRecoveryCode);
        }
        target.lastLoginAt = new Date(this.now()).toISOString();
        return target;
      });
      this.tickets.delete(ticketId);
      this.failures.delete(`user:${ip}:${username}`);
      return { ...this.#createSession(user), recoveryCodes, usedRecoveryCode };
    } catch (err) {
      if (err.statusCode === 401) this.#recordFailure(ip, username);
      throw err;
    }
  }

  // --- Sessions ---

  #createSession(user) {
    const now = this.now();
    for (const [key, session] of this.sessions) {
      if (session.expiresAt <= now) this.sessions.delete(key);
    }
    const token = crypto.randomBytes(32).toString('base64url');
    this.sessions.set(token, { userId: user.id, expiresAt: now + this.sessionTtlMs });
    return { token, user: publicUser(user) };
  }

  /** @returns {object | null} the signed-in user */
  getSessionUser(token) {
    const session = token ? this.sessions.get(token) : null;
    if (!session) return null;
    const user = this.users.find((u) => u.id === session.userId);
    if (session.expiresAt <= this.now() || !user || user.disabled) {
      this.sessions.delete(token);
      return null;
    }
    return publicUser(user);
  }

  logout(token) {
    this.sessions.delete(token);
  }

  #endSessions(userId, exceptToken = null) {
    for (const [token, session] of this.sessions) {
      if (session.userId === userId && token !== exceptToken) this.sessions.delete(token);
    }
    for (const [id, ticket] of this.tickets) {
      if (ticket.userId === userId) this.tickets.delete(id);
    }
  }

  // --- User management ---

  #newUser(username, passwordHash, role) {
    return {
      id: crypto.randomUUID(),
      username,
      role,
      passwordHash,
      totpSecret: null,
      recoveryCodes: [],
      disabled: false,
      createdAt: new Date(this.now()).toISOString(),
      lastLoginAt: null,
    };
  }

  #change(id, apply) {
    return this.#update((users) => {
      const user = users.find((u) => u.id === id);
      if (!user) throw httpError(404, 'User not found.');
      apply(user, users);
      if (!users.some((u) => u.role === 'admin' && !u.disabled)) {
        throw httpError(409, 'At least one active admin is required.');
      }
      return publicUser(user);
    });
  }

  async createUser({ username, password, role }) {
    const name = normalizeUsername(username);
    checkRole(role);
    const passwordHash = await hashPassword(checkPassword(password));
    return this.#update((users) => {
      if (users.some((u) => u.username === name)) throw httpError(409, 'That username is already taken.');
      const user = this.#newUser(name, passwordHash, role);
      users.push(user);
      return publicUser(user);
    });
  }

  async updateUser(id, { role, disabled }) {
    if (role !== undefined) checkRole(role);
    if (disabled !== undefined && typeof disabled !== 'boolean') {
      throw httpError(400, 'Field "disabled" must be true or false.');
    }
    const user = await this.#change(id, (u) => {
      if (role !== undefined) u.role = role;
      if (disabled !== undefined) u.disabled = disabled;
    });
    if (user.disabled) this.#endSessions(id);
    return user;
  }

  async setPassword(id, password, { keepToken = null } = {}) {
    const passwordHash = await hashPassword(checkPassword(password));
    const user = await this.#change(id, (u) => {
      u.passwordHash = passwordHash;
    });
    this.#endSessions(id, keepToken);
    return user;
  }

  async changeOwnPassword({ userId, currentPassword, newPassword, token, ip }) {
    const user = this.users.find((u) => u.id === userId);
    if (!user) throw httpError(404, 'User not found.');
    this.#assertNotLimited(ip, user.username);
    const current = typeof currentPassword === 'string' ? currentPassword.slice(0, 128) : '';
    if (!(await verifyPassword(current, user.passwordHash))) {
      this.#recordFailure(ip, user.username);
      throw httpError(400, 'Current password is incorrect.');
    }
    return this.setPassword(userId, newPassword, { keepToken: token });
  }

  /** Forget the authenticator. The next sign-in shows a new QR code. */
  async resetTwoFactor(id) {
    const user = await this.#change(id, (u) => {
      u.totpSecret = null;
      u.recoveryCodes = [];
      u.lastTotpStep = 0;
    });
    this.#endSessions(id);
    return user;
  }

  async deleteUser(id) {
    const user = await this.#change(id, (u, users) => {
      users.splice(users.indexOf(u), 1);
    });
    this.#endSessions(id);
    return user;
  }
}
