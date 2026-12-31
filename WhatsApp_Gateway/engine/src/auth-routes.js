import express from 'express';
import QRCode from 'qrcode';

const COOKIE_NAME = 'whatsapp_gateway_session';
const LOOPBACK_IP_RE = /^(::1|(::ffff:)?127\.\d+\.\d+\.\d+)$/;
const LOOPBACK_HOST_RE = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;

export function readSessionToken(req) {
  for (const part of String(req.headers.cookie || '').split(';')) {
    const at = part.indexOf('=');
    if (at > 0 && part.slice(0, at).trim() === COOKIE_NAME) return part.slice(at + 1).trim();
  }
  return '';
}

/** First-run setup is open to nobody but a browser on this computer (or an SSH tunnel to it). */
export function isLocalRequest(req) {
  return LOOPBACK_IP_RE.test(req.socket.remoteAddress || '')
    && LOOPBACK_HOST_RE.test(req.headers.host || '')
    && !req.headers['x-forwarded-for']
    && !req.headers.forwarded;
}

function cookieOptions(req) {
  return {
    httpOnly: true,
    sameSite: 'strict',
    secure: req.secure || req.headers['x-forwarded-proto'] === 'https',
    path: '/',
  };
}

/**
 * Routes for signing in, managing users and reading the audit log.
 * Handlers set `res.locals.audit`; the audit middleware in server.js writes it.
 */
export function createAuthRouter({ auth, audit, accounts = null, templates = null, requireSession, requireMaster }) {
  const router = express.Router();
  const handle = (fn) => async (req, res, next) => {
    try {
      await fn(req, res);
    } catch (err) {
      next(err);
    }
  };

  const sendTicket = async (res, result) => {
    const body = { step: result.step, ticket: result.ticket };
    if (result.step === 'enroll') {
      body.secret = result.secret;
      body.qrDataUrl = await QRCode.toDataURL(result.otpauthUri, { width: 220, margin: 1 });
    }
    res.json(body);
  };

  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  router.get('/auth/state', (req, res) => {
    res.json({ needsSetup: auth.needsSetup(), setupAllowed: isLocalRequest(req) });
  });

  router.post('/auth/setup', handle(async (req, res) => {
    if (!isLocalRequest(req)) {
      return res.status(403).json({ error: 'Create the first account on the computer that runs the gateway.' });
    }
    const { username, password } = req.body || {};
    const result = await auth.setup({ username, password });
    res.locals.audit = { actor: result.username, action: 'Master account created' };
    return sendTicket(res, result);
  }));

  router.post('/auth/login', handle(async (req, res) => {
    const { username, password } = req.body || {};
    res.locals.audit = {
      actor: typeof username === 'string' ? username.trim().toLowerCase() : 'unknown',
      action: 'Sign-in failed',
      detail: 'Password',
    };
    const result = await auth.login({ username, password, ip: req.ip });
    res.locals.audit = null;
    return sendTicket(res, result);
  }));

  router.post('/auth/verify', handle(async (req, res) => {
    const { ticket, code } = req.body || {};
    res.locals.audit = {
      actor: auth.ticketUsername(ticket) || 'unknown',
      action: 'Sign-in failed',
      detail: 'Authenticator code',
    };
    const result = await auth.verify({ ticket, code, ip: req.ip });
    let detail = '';
    if (result.recoveryCodes) detail = 'Authenticator set up';
    if (result.usedRecoveryCode) detail = 'Recovery code used';
    res.locals.audit = { actor: result.user.username, action: 'Signed in', detail };
    res.cookie(COOKIE_NAME, result.token, { ...cookieOptions(req), maxAge: auth.sessionTtlMs });
    return res.json({ ok: true, user: result.user, recoveryCodes: result.recoveryCodes });
  }));

  router.post('/auth/logout', (req, res) => {
    const token = readSessionToken(req);
    const user = auth.getSessionUser(token);
    if (user) res.locals.audit = { actor: user.username, action: 'Signed out' };
    auth.logout(token);
    res.clearCookie(COOKIE_NAME, cookieOptions(req));
    res.json({ ok: true });
  });

  router.get('/auth/me', requireSession, (req, res) => {
    res.json({ user: req.user });
  });

  router.post('/auth/password', requireSession, handle(async (req, res) => {
    res.locals.audit = { action: 'Own password changed' };
    await auth.changeOwnPassword({
      userId: req.user.id,
      currentPassword: req.body?.currentPassword,
      newPassword: req.body?.newPassword,
      token: readSessionToken(req),
      ip: req.ip,
    });
    res.json({ ok: true });
  }));

  router.get('/audit', requireMaster, (req, res) => {
    const limit = Math.min(200, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
    const offset = Math.max(0, Number.parseInt(req.query.offset, 10) || 0);
    res.json(audit.list({ query: String(req.query.q || ''), result: String(req.query.result || 'all'), offset, limit }));
  });

  const targetName = (id) => auth.listUsers().find((u) => u.id === id)?.username || id;

  /** The master manages everybody, an admin with the right to do so only their own operators. */
  const requireUserManager = (req, res, next) => requireSession(req, res, (err) => {
    if (err) return next(err);
    if (!req.user.canAddOperators) return res.status(403).json({ error: 'You cannot manage users.' });
    return next();
  });
  const managerId = (req) => (req.user.role === 'master' ? null : req.user.id);

  router.get('/users', requireUserManager, (req, res) => {
    const manager = managerId(req);
    const users = auth.listUsers().filter((user) => !manager || user.adminId === manager);
    res.json({ users: users.map((user) => ({ ...user, whatsapp: user.role === 'operator' ? null : accounts?.describe(user.id) ?? null })) });
  });

  router.post('/users', requireUserManager, handle(async (req, res) => {
    const manager = managerId(req);
    const { username, password, role, adminId = manager } = req.body || {};
    res.locals.audit = { action: 'User created', detail: `${username} (${role}${adminId ? ` for ${targetName(adminId)}` : ''})` };
    res.status(201).json({ user: await auth.createUser({ username, password, role, adminId, managerId: manager }) });
  }));

  router.put('/users/:id', requireMaster, handle(async (req, res) => {
    const { role, adminId, disabled, canAddOperators } = req.body || {};
    const changes = [
      role !== undefined && `role: ${role}`,
      adminId && `works for: ${targetName(adminId)}`,
      disabled !== undefined && (disabled ? 'disabled' : 'enabled'),
      canAddOperators !== undefined && `can add operators: ${canAddOperators ? 'yes' : 'no'}`,
    ].filter(Boolean).join(', ');
    res.locals.audit = { action: 'User updated', detail: `${targetName(req.params.id)} (${changes})` };
    const user = await auth.updateUser(req.params.id, { role, adminId, disabled, canAddOperators });
    if (user.disabled || user.role === 'operator') await accounts?.close(user.id);
    else await accounts?.startLinked(user.id);
    res.json({ user });
  }));

  router.post('/users/:id/password', requireUserManager, handle(async (req, res) => {
    res.locals.audit = { action: 'User password reset', detail: targetName(req.params.id) };
    res.json({ user: await auth.setPassword(req.params.id, req.body?.password, { managerId: managerId(req) }) });
  }));

  router.post('/users/:id/reset-2fa', requireMaster, handle(async (req, res) => {
    res.locals.audit = { action: 'User 2FA reset', detail: targetName(req.params.id) };
    res.json({ user: await auth.resetTwoFactor(req.params.id) });
  }));

  router.delete('/users/:id', requireUserManager, handle(async (req, res) => {
    res.locals.audit = { action: 'User deleted', detail: targetName(req.params.id) };
    const user = await auth.deleteUser(req.params.id, { managerId: managerId(req) });
    templates?.removeAccount(user.id);
    await accounts?.close(user.id, { erase: true });
    res.json({ user });
  }));

  return router;
}
