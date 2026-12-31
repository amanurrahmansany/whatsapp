import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AppDb } from '../src/app-db.js';
import { AuditLog, describeRequest } from '../src/audit.js';
import { AuthService } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { createApp } from '../src/server.js';
import { base32Decode, base32Encode, totpCode, totpStep, verifyTotp } from '../src/totp.js';

const PASSWORD = 'correct horse battery';

async function startServer({ apiKey = '' } = {}) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-auth-'));
  const config = loadConfig({
    API_KEY: apiKey,
    SETTINGS_FILE: path.join(dir, 'settings.json'),
    NOTES_FILE: path.join(dir, 'notes.json'),
    SCHEDULES_FILE: path.join(dir, 'schedules.json'),
    MEMBER_ADD_LOG_FILE: path.join(dir, 'member-adds.json'),
    USERS_FILE: path.join(dir, 'users.json'),
    AUDIT_LOG_FILE: path.join(dir, 'audit.jsonl'),
  });
  const clock = { now: Date.now() };
  const db = new AppDb();
  const auth = new AuthService({ db, now: () => clock.now });
  const audit = new AuditLog({ db });
  const gateway = { isConnected: () => true, getStatus: () => ({ status: 'connected' }), logout: async () => {} };
  const queue = { getStats: () => ({}), listJobs: () => [], pause() {}, resume() {}, clearAll: async () => {} };
  const app = createApp({ gateway, queue, config, auth, audit });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const call = async (method, url, { body, cookie, headers = {} } = {}) => {
    const res = await fetch(baseUrl + url, {
      method,
      redirect: 'manual',
      headers: { 'Content-Type': 'application/json', ...(cookie ? { Cookie: cookie } : {}), ...headers },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      // Not every response is JSON.
    }
    return { status: res.status, json, headers: res.headers, cookie: res.headers.get('set-cookie')?.split(';')[0] };
  };
  const nextCode = (secret) => {
    clock.now += 60_000;
    return totpCode(secret, totpStep(clock.now));
  };
  /** Password + QR enrolment for a new account. */
  const enroll = async (url, username, password = PASSWORD) => {
    const first = await call('POST', url, { body: { username, password } });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    assert.equal(first.json.step, 'enroll');
    const done = await call('POST', '/api/auth/verify', { body: { ticket: first.json.ticket, code: nextCode(first.json.secret) } });
    assert.equal(done.status, 200);
    return { secret: first.json.secret, qr: first.json.qrDataUrl, cookie: done.cookie, codes: done.json.recoveryCodes, user: done.json.user };
  };
  return {
    baseUrl, call, enroll, nextCode, clock, auth, audit, db, config,
    async close() {
      app.closeStreams();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test('TOTP matches the RFC 6238 SHA-1 vectors and refuses reused or stale codes', () => {
  const secret = base32Encode(Buffer.from('12345678901234567890'));
  assert.equal(base32Decode(secret).toString(), '12345678901234567890');
  for (const [seconds, code] of [[59, '287082'], [1111111109, '081804'], [1234567890, '005924'], [20000000000, '353130']]) {
    assert.equal(totpCode(secret, totpStep(seconds * 1000)), code);
  }
  const nowMs = 1111111109_000;
  const step = verifyTotp(secret, '081 804', { nowMs });
  assert.equal(step, totpStep(nowMs));
  assert.equal(verifyTotp(secret, '081804', { nowMs, lastUsedStep: step }), null);
  assert.equal(verifyTotp(secret, '081804', { nowMs: nowMs + 90_000 }), null);
  assert.equal(verifyTotp(secret, undefined, { nowMs }), null);
});

test('first admin setup requires an authenticator, and the API is closed without a session', async () => {
  const ctx = await startServer();
  try {
    assert.equal((await ctx.call('GET', '/')).headers.get('location'), '/login');
    assert.equal((await ctx.call('GET', '/login')).status, 200);
    for (const url of ['/api/status', '/api/events', '/api/users', '/api/audit', '/api/me/avatar', '/api/auth/me']) {
      assert.equal((await ctx.call('GET', url)).status, 401, url);
    }
    assert.equal((await ctx.call('POST', '/api/logout')).status, 401);

    const proxied = { headers: { 'X-Forwarded-For': '203.0.113.5' }, body: { username: 'evil', password: PASSWORD } };
    assert.equal((await ctx.call('POST', '/api/auth/setup', proxied)).status, 403);
    assert.equal((await ctx.call('POST', '/api/auth/setup', { body: { username: 'admin', password: 'short' } })).status, 400);

    const admin = await ctx.enroll('/api/auth/setup', 'Admin');
    assert.match(admin.qr, /^data:image\/png;base64,/);
    assert.equal(admin.user.role, 'master');
    assert.equal(admin.codes.length, 8);
    assert.equal((await ctx.call('GET', '/api/status', { cookie: admin.cookie })).status, 200);
    assert.equal((await ctx.call('POST', '/api/auth/setup', { body: { username: 'second', password: PASSWORD } })).status, 409);

    const stored = JSON.stringify(ctx.db.sql('SELECT * FROM users').all());
    assert.ok(stored.includes('admin'));
    assert.ok(!stored.includes(PASSWORD));
    assert.ok(!stored.includes(admin.codes[0]));

    await ctx.call('POST', '/api/auth/logout', { cookie: admin.cookie });
    assert.equal((await ctx.call('GET', '/api/status', { cookie: admin.cookie })).status, 401);
  } finally {
    await ctx.close();
  }
});

test('sign-in needs password and code; codes and recovery codes work once; guessing is limited', async () => {
  const ctx = await startServer();
  try {
    const admin = await ctx.enroll('/api/auth/setup', 'admin');
    const login = async (password = PASSWORD) => ctx.call('POST', '/api/auth/login', { body: { username: 'admin', password } });
    const verify = (ticket, code) => ctx.call('POST', '/api/auth/verify', { body: { ticket, code } });

    let step = await login();
    assert.equal(step.json.step, 'code');
    assert.equal(step.json.secret, undefined);
    assert.equal(step.cookie, undefined);
    const code = ctx.nextCode(admin.secret);
    assert.equal((await verify(step.json.ticket, code)).status, 200);
    step = await login();
    assert.equal((await verify(step.json.ticket, code)).status, 401);
    assert.equal((await verify(step.json.ticket, admin.codes[0].toLowerCase())).status, 200);
    step = await login();
    assert.equal((await verify(step.json.ticket, admin.codes[0])).status, 401);

    // Parallel guesses cannot exceed the five tries of one ticket.
    step = await login();
    const guesses = await Promise.all(Array.from({ length: 12 }, () => verify(step.json.ticket, '000000')));
    assert.ok(guesses.filter((r) => r.status === 401).length <= 5);
    assert.equal((await verify(step.json.ticket, ctx.nextCode(admin.secret))).status, 410);

    const unknown = await ctx.call('POST', '/api/auth/login', { body: { username: 'nobody', password: PASSWORD } });
    const wrong = await login('wrong password');
    assert.equal(unknown.status, 401);
    assert.deepEqual(unknown.json, wrong.json);
    for (let i = 0; i < 8; i += 1) await login('wrong password');
    assert.equal((await login()).status, 429);
    ctx.clock.now += 16 * 60 * 1000;
    assert.equal((await login()).status, 200);
  } finally {
    await ctx.close();
  }
});

test('roles, user management and session revocation', async () => {
  const ctx = await startServer({ apiKey: 'script-key' });
  try {
    const admin = await ctx.enroll('/api/auth/setup', 'admin');
    const as = (cookie) => (method, url, body) => ctx.call(method, url, { cookie, body });
    const asAdmin = as(admin.cookie);
    const created = await asAdmin('POST', '/api/users', { username: 'rahim', password: PASSWORD, role: 'operator', adminId: admin.user.id });
    assert.equal(created.status, 201);
    assert.equal(created.json.user.passwordHash, undefined);
    const add = (username, role, adminId) => asAdmin('POST', '/api/users', { username, password: PASSWORD, role, adminId });
    assert.equal((await add('rahim', 'operator', admin.user.id)).status, 409);
    assert.equal((await add('karim', 'operator')).status, 400, 'an operator needs an admin');
    assert.equal((await add('karim', 'operator', created.json.user.id)).status, 400, 'an operator has no operators');
    assert.equal((await add('karim', 'master')).status, 400, 'there is only one master');

    const rahim = await ctx.enroll('/api/auth/login', 'rahim');
    const asRahim = as(rahim.cookie);
    assert.equal((await asRahim('GET', '/api/status')).status, 200);
    assert.equal((await asRahim('GET', '/api/users')).status, 403);
    assert.equal((await asRahim('GET', '/api/audit')).status, 403);
    assert.equal((await asRahim('PUT', `/api/users/${rahim.user.id}`, { role: 'admin' })).status, 403);

    const key = { headers: { 'x-api-key': 'script-key' } };
    assert.equal((await ctx.call('GET', '/api/status', key)).status, 200);
    assert.equal((await ctx.call('GET', '/api/users', key)).status, 403);
    assert.equal((await ctx.call('GET', '/api/status', { headers: { 'x-api-key': 'nope' } })).status, 401);

    // An open event stream ends when the account is disabled.
    const stream = await fetch(`${ctx.baseUrl}/api/events`, { headers: { Cookie: rahim.cookie } });
    assert.equal(stream.status, 200);
    await stream.body.cancel();

    assert.equal((await asAdmin('POST', `/api/users/${rahim.user.id}/reset-2fa`)).status, 200);
    assert.equal((await asRahim('GET', '/api/status')).status, 401);
    const again = await ctx.enroll('/api/auth/login', 'rahim');
    assert.notEqual(again.secret, rahim.secret);
    assert.equal((await asAdmin('PUT', `/api/users/${rahim.user.id}`, { disabled: true })).status, 200);
    assert.equal((await as(again.cookie)('GET', '/api/status')).status, 401);
    assert.equal((await ctx.call('POST', '/api/auth/login', { body: { username: 'rahim', password: PASSWORD } })).status, 401);

    assert.equal((await asAdmin('DELETE', `/api/users/${admin.user.id}`)).status, 409);
    assert.equal((await asAdmin('PUT', `/api/users/${admin.user.id}`, { role: 'operator' })).status, 409);

    assert.equal((await asAdmin('POST', '/api/auth/password', { currentPassword: 'wrong', newPassword: 'another long one' })).status, 400);
    assert.equal((await asAdmin('POST', '/api/auth/password', { currentPassword: PASSWORD, newPassword: 'another long one' })).status, 200);
    assert.equal((await asAdmin('GET', '/api/status')).status, 200);
  } finally {
    await ctx.close();
  }
});

test('a session cookie cannot be used from another origin', async () => {
  const ctx = await startServer();
  try {
    const { cookie } = await ctx.enroll('/api/auth/setup', 'admin');
    const pause = (headers) => ctx.call('POST', '/api/queue/pause', { cookie, headers });
    assert.equal((await pause({ Origin: 'http://localhost:5173' })).status, 403);
    assert.equal((await pause({ 'Sec-Fetch-Site': 'same-site' })).status, 403);
    assert.equal((await pause({ Origin: ctx.baseUrl })).status, 200);
  } finally {
    await ctx.close();
  }
});

test('audit log records who did what without message text or secrets, and survives a restart', async () => {
  const ctx = await startServer({ apiKey: 'script-key' });
  try {
    const { cookie } = await ctx.enroll('/api/auth/setup', 'admin');
    await ctx.call('POST', '/api/auth/login', { body: { username: 'admin', password: 'wrong password' } });
    await ctx.call('POST', '/api/queue/pause', { cookie });
    await ctx.call('POST', '/api/logout', { headers: { 'x-api-key': 'script-key' } });
    await ctx.call('POST', '/api/logout', { headers: { 'x-api-key': 'bad' } });

    const { json } = await ctx.call('GET', '/api/audit', { cookie });
    assert.deepEqual(json.entries.map((e) => [e.actor, e.action, e.ok]), [
      ['API key', 'API key rejected', false],
      ['API key', 'WhatsApp account unlinked', true],
      ['admin', 'Queue paused', true],
      ['admin', 'Sign-in failed', false],
      ['admin', 'Signed in', true],
      ['admin', 'Master account created', true],
    ]);
    assert.equal(json.entries[0].ip, '127.0.0.1');
    const failed = await ctx.call('GET', '/api/audit?result=failed&q=sign-in', { cookie });
    assert.equal(failed.json.total, 1);

    const raw = JSON.stringify(ctx.db.sql('SELECT * FROM audit').all());
    assert.ok(!raw.includes(PASSWORD) && !raw.includes('wrong password'));
    const reloaded = new AuditLog({ db: ctx.db });
    await reloaded.load();
    assert.equal(reloaded.list().total, 6);

    const sent = describeRequest('POST', '/api/send', { phone: '01712345678', message: 'private text' });
    assert.deepEqual(sent, { action: 'Message sent', detail: '' });
    assert.equal(describeRequest('POST', '/api/chats/123%40g.us/read', {}), null);
  } finally {
    await ctx.close();
  }
});

test('a damaged user file stops loading instead of reopening setup', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-auth-'));
  try {
    const usersFile = path.join(dir, 'users.json');
    await fs.writeFile(usersFile, '{"users": [');
    const db = new AppDb();
    await assert.rejects(new AuthService({ db, usersFile }).load(), /damaged/);
    await assert.rejects(new AuthService({ db, usersFile }).load(), /damaged/);

    const file = path.join(dir, 'gateway.db');
    await fs.writeFile(file, 'x'.repeat(8192));
    assert.throws(() => new AppDb(file), /not a database/);

    const empty = new AuthService({ db: new AppDb(), usersFile: path.join(dir, 'missing.json') });
    await empty.load();
    assert.equal(empty.needsSetup(), true);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test('an older user file gets a master, and operators never outlive their admin\'s access', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-roles-'));
  const usersFile = path.join(dir, 'users.json');
  const old = (id, role, createdAt) => ({ id, username: id, role, passwordHash: 'x', createdAt });
  await fs.writeFile(usersFile, JSON.stringify({ users: [old('second', 'admin', '2026-02'), old('first', 'admin', '2026-01'), old('helper', 'operator', '2026-01')] }));
  try {
    const db = new AppDb();
    const auth = new AuthService({ db, usersFile });
    await auth.load();
    const roles = () => Object.fromEntries(auth.listUsers().map((u) => [u.id, [u.role, u.adminId]]));
    assert.deepEqual(roles(), { second: ['admin', null], first: ['master', null], helper: ['operator', null] });
    for (const change of [{ role: 'admin' }, { disabled: true }]) await assert.rejects(auth.updateUser('first', change), /master/);
    await assert.rejects(auth.deleteUser('first'), /master/);
    await assert.rejects(auth.updateUser('second', { role: 'operator', adminId: 'second' }), /Choose the admin/);

    await auth.updateUser('helper', { adminId: 'second' });
    await auth.updateUser('second', { role: 'operator', adminId: 'first' });
    assert.deepEqual(roles(), { second: ['operator', 'first'], first: ['master', null], helper: ['operator', null] });
    await auth.updateUser('second', { role: 'admin' });
    await auth.updateUser('helper', { adminId: 'second' });
    await auth.deleteUser('second');
    assert.deepEqual(roles(), { first: ['master', null], helper: ['operator', null] });

    // The file is taken over once and not changed; from then on the database counts.
    assert.equal(JSON.parse(await fs.readFile(usersFile, 'utf8')).users.length, 3);
    const again = new AuthService({ db, usersFile });
    await again.load();
    assert.deepEqual(again.listUsers().map((u) => u.id), ['first', 'helper']);
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
