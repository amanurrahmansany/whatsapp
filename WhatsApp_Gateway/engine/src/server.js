import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import { describeRequest } from './audit.js';
import { createAuthRouter, isLocalRequest, readSessionToken } from './auth-routes.js';
import { buildAutoGroups } from './auto-groups.js';
import { spawnWindowsUpdater } from './auto-updater.js';
import { computeBuildId } from './build-id.js';
import { parseMediaListPayload, toBaileysMessageContent } from './media.js';
import { MemberAddQueue } from './member-add-queue.js';
import { GroupNotesStore } from './notes.js';
import { normalizeGroupJid, normalizePhoneToJid } from './phone.js';
import { MessageScheduler } from './scheduler.js';
import { saveRuntimeSettings } from './settings.js';
import { createTemplateRouter } from './templates.js';
import { renderDashboardHtml, renderLoginHtml } from './ui.js';
import { checkForUpdates, parseGitHubRepo, readPackageMeta } from './updater.js';

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public');
const LOOPBACK_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i;
const MAX_QUEUES_SHOWN = 200;
const MAX_QUEUE_MESSAGES_SHOWN = 500;
const QUEUE_MESSAGE_ORDER = ['sending', 'queued', 'failed', 'sent'];
/** What the master sees of other accounts. Chats and single messages stay private; the API key is the master's own. */
const MASTER_SOURCES = ['Broadcast', 'Schedule', 'Bulk', 'API'];
const MASTER_SCHEDULES_DONE = 20;
const MUTATING_METHODS = new Set(['POST', 'PUT', 'DELETE', 'PATCH']);

function safeEquals(a, b) {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Extract bearer, x-api-key header, or SSE query token credential.
 * @param {import('express').Request} req
 * @param {{ allowQuery?: boolean }} [options]
 * @returns {string}
 */
function extractApiKey(req, { allowQuery = false } = {}) {
  const headerKey = req.header('x-api-key');
  if (headerKey) return headerKey.trim();

  const auth = req.header('authorization') || '';
  if (auth.toLowerCase().startsWith('bearer ')) {
    return auth.slice(7).trim();
  }

  if (allowQuery && typeof req.query?.apiKey === 'string') {
    return req.query.apiKey.trim();
  }
  return '';
}

function createSlidingRateLimiter({ maxAttempts, windowMs }) {
  const hits = new Map();
  return {
    consume(ip) {
      const now = Date.now();
      const key = String(ip || 'unknown');
      const existing = hits.get(key) || [];
      const recent = existing.filter((ts) => now - ts < windowMs);
      recent.push(now);
      hits.set(key, recent);
      if (hits.size > 1000) {
        const firstKey = hits.keys().next().value;
        hits.delete(firstKey);
      }
      return recent.length <= maxAttempts;
    },
    isBlocked(ip) {
      const now = Date.now();
      const key = String(ip || 'unknown');
      const existing = hits.get(key) || [];
      const recent = existing.filter((ts) => now - ts < windowMs);
      if (recent.length !== existing.length) {
        hits.set(key, recent);
      }
      return recent.length >= maxAttempts;
    },
  };
}

function isOriginAllowed(origin, req, configuredOrigins) {
  if (!origin) return true;
  const normalizedOrigin = origin.trim();
  const host = req.get('host');
  if (host) {
    const sameOriginHttp = `http://${host}`;
    const sameOriginHttps = `https://${host}`;
    if (normalizedOrigin === sameOriginHttp || normalizedOrigin === sameOriginHttps) {
      return true;
    }
  }
  if (Array.isArray(configuredOrigins) && configuredOrigins.length > 0) {
    return configuredOrigins.includes(normalizedOrigin);
  }
  return LOOPBACK_ORIGIN_RE.test(normalizedOrigin);
}

/** Stricter than the CORS list: a cookie is sent from any port on this host, so other local pages are refused. */
function isSameOriginRequest(req) {
  const fetchSite = req.get('sec-fetch-site');
  if (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') return false;
  const origin = req.get('origin');
  return !origin || origin === `http://${req.get('host')}` || origin === `https://${req.get('host')}`;
}

function parseOptionalDelayOverrides(body = {}) {
  const hasMinSec = body.minDelaySeconds !== undefined || body.delaySeconds !== undefined;
  const hasMaxSec = body.maxDelaySeconds !== undefined;
  const hasMinMs = body.minDelayMs !== undefined;
  const hasMaxMs = body.maxDelayMs !== undefined;

  if (!hasMinSec && !hasMaxSec && !hasMinMs && !hasMaxMs) {
    return null;
  }

  let minDelayMs;
  if (hasMinSec) {
    const raw = Number(body.minDelaySeconds ?? body.delaySeconds);
    if (!Number.isFinite(raw) || raw < 0 || raw > 3600) {
      throw new Error('Field "minDelaySeconds" must be between 0 and 3600 seconds.');
    }
    minDelayMs = Math.round(raw * 1000);
  } else if (hasMinMs) {
    const raw = Number(body.minDelayMs);
    if (!Number.isFinite(raw) || raw < 0 || raw > 3600000) {
      throw new Error('Field "minDelayMs" must be between 0 and 3600000 ms.');
    }
    minDelayMs = Math.round(raw);
  }

  let maxDelayMs;
  if (hasMaxSec) {
    const raw = Number(body.maxDelaySeconds);
    if (!Number.isFinite(raw) || raw < 0 || raw > 3600) {
      throw new Error('Field "maxDelaySeconds" must be between 0 and 3600 seconds.');
    }
    maxDelayMs = Math.round(raw * 1000);
  } else if (hasMaxMs) {
    const raw = Number(body.maxDelayMs);
    if (!Number.isFinite(raw) || raw < 0 || raw > 3600000) {
      throw new Error('Field "maxDelayMs" must be between 0 and 3600000 ms.');
    }
    maxDelayMs = Math.round(raw);
  } else if (minDelayMs !== undefined) {
    maxDelayMs = minDelayMs;
  }

  if (minDelayMs !== undefined && maxDelayMs !== undefined && maxDelayMs < minDelayMs) {
    maxDelayMs = minDelayMs;
  }

  return { minDelayMs, maxDelayMs };
}

/**
 * Parse and normalize target group IDs and member phone numbers for group add requests.
 * @param {object} body
 * @param {object} config
 */
function parseAddMembersPayload(body, config) {
  const { groupIds, groupId, phones, phone, targetLabels, sendInviteOn403 } = body || {};
  const rawGroups = Array.isArray(groupIds)
    ? groupIds
    : typeof groupId === 'string' && groupId.trim()
      ? [groupId.trim()]
      : [];

  if (rawGroups.length === 0) {
    throw Object.assign(new Error('Field "groupIds" must contain at least one group ID.'), { statusCode: 400 });
  }
  if (rawGroups.length > 500) {
    throw Object.assign(new Error('Maximum 500 groups per add-members request.'), { statusCode: 400 });
  }

  let rawPhones = [];
  if (Array.isArray(phones)) {
    rawPhones = phones;
  } else if (typeof phones === 'string') {
    rawPhones = phones.split(/[\r\n,;\t]+/).map((s) => s.trim()).filter(Boolean);
  } else if (typeof phone === 'string' && phone.trim()) {
    rawPhones = [phone.trim()];
  }

  if (rawPhones.length === 0) {
    throw Object.assign(new Error('Provide at least one member phone number.'), { statusCode: 400 });
  }
  if (rawPhones.length > 1000) {
    throw Object.assign(new Error('Maximum 1000 member numbers per request.'), { statusCode: 400 });
  }

  const labelMap = targetLabels && typeof targetLabels === 'object' ? targetLabels : {};
  const targetGroups = [];
  const seenGroups = new Set();
  for (let i = 0; i < rawGroups.length; i += 1) {
    try {
      const normalized = normalizeGroupJid(rawGroups[i]);
      if (seenGroups.has(normalized.jid)) continue;
      seenGroups.add(normalized.jid);
      targetGroups.push({
        ...normalized,
        subject: String(labelMap[rawGroups[i]] || labelMap[normalized.jid] || labelMap[normalized.groupId] || normalized.groupId),
      });
    } catch (err) {
      throw Object.assign(new Error(`Group at index ${i}: ${err.message}`), { statusCode: 400 });
    }
  }

  const participantJids = [];
  const seenPhones = new Set();
  for (let i = 0; i < rawPhones.length; i += 1) {
    try {
      const normalized = normalizePhoneToJid(String(rawPhones[i]), config.defaultCountryCode);
      if (normalized.isGroup) {
        throw new Error('Phone cannot be a group JID.');
      }
      if (seenPhones.has(normalized.jid)) continue;
      seenPhones.add(normalized.jid);
      participantJids.push(normalized.jid);
    } catch (err) {
      throw Object.assign(new Error(`Phone at index ${i}: ${err.message}`), { statusCode: 400 });
    }
  }

  let delayOverrides;
  try {
    delayOverrides = parseOptionalDelayOverrides(body || {});
  } catch (err) {
    throw Object.assign(err, { statusCode: 400 });
  }

  let cooldownEvery;
  if (body?.cooldownEvery !== undefined) {
    const raw = Number(body.cooldownEvery);
    if (!Number.isFinite(raw) || raw < 0 || raw > 100) {
      throw Object.assign(new Error('Field "cooldownEvery" must be between 0 and 100.'), { statusCode: 400 });
    }
    cooldownEvery = Math.round(raw);
  }

  let cooldownMs;
  if (body?.cooldownSeconds !== undefined) {
    const raw = Number(body.cooldownSeconds);
    if (!Number.isFinite(raw) || raw < 0 || raw > 600) {
      throw Object.assign(new Error('Field "cooldownSeconds" must be between 0 and 600 seconds.'), { statusCode: 400 });
    }
    cooldownMs = Math.round(raw * 1000);
  }

  return {
    targetGroups,
    participantJids,
    sendInviteOn403: Boolean(sendInviteOn403),
    delayOverrides,
    cooldownEvery,
    cooldownMs,
  };
}

/**
 * Create the Express HTTP app exposing the WhatsApp REST API and localhost QR UI.
 * With `auth` set, every API route needs a signed-in session or the API key. Without it (tests, embedding)
 * only the API key is checked.
 * With `accounts` set, each admin has a WhatsApp account of their own. Otherwise `gateway` and `queue` serve everyone.
 * @param {{ gateway?: object, queue?: object, accounts?: import('./accounts.js').AccountManager, config: object, auth?: object, audit?: object, messageLog?: object, templates?: object, notesStore?: GroupNotesStore, scheduler?: MessageScheduler, memberAddQueue?: MemberAddQueue }} deps
 */
export function createApp({
  gateway = null,
  queue = null,
  config,
  accounts = null,
  notesStore = undefined,
  scheduler = undefined,
  memberAddQueue = undefined,
  autoUpdater = null,
  checkUpdatesFn = checkForUpdates,
  applyUpdateFn = spawnWindowsUpdater,
  auth = null,
  audit = null,
  messageLog = null,
  templates = null,
}) {
  const app = express();
  const sseClosers = new Set();
  app.closeStreams = () => {
    for (const closeFn of Array.from(sseClosers)) {
      closeFn();
    }
  };
  const buildId = computeBuildId();
  const pkgMeta = readPackageMeta();
  const authFailLimiter = createSlidingRateLimiter({ maxAttempts: 30, windowMs: 60_000 });
  const pairCodeLimiter = createSlidingRateLimiter({ maxAttempts: 12, windowMs: 60_000 });

  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    res.setHeader('Referrer-Policy', 'no-referrer');
    const origin = req.header('origin');
    if (origin && MUTATING_METHODS.has(req.method) && !isOriginAllowed(origin, req, config.corsOrigins)) {
      return res.status(403).json({ error: 'Forbidden: cross-origin state changes are not allowed.' });
    }
    return next();
  });

  app.use((req, res, next) =>
    cors({
      origin: (origin, callback) => {
        if (isOriginAllowed(origin, req, config.corsOrigins)) {
          callback(null, true);
        } else {
          callback(null, false);
        }
      },
    })(req, res, next),
  );
  app.use('/api', (req, res, next) => {
    if (!audit || !MUTATING_METHODS.has(req.method)) return next();
    const pathname = req.originalUrl.split('?')[0];
    res.on('finish', () => {
      const custom = res.locals.audit;
      if (custom === null || (!custom && !req.actor)) return;
      const entry = custom || describeRequest(req.method, pathname, req.body);
      if (!entry) return;
      audit.record({ actor: req.actor, ip: req.ip, ok: res.statusCode < 400, ...entry });
    });
    return next();
  });
  // Sign-in bodies are tiny; do not accept large uploads from visitors who are not signed in.
  app.use('/api/auth', express.json({ limit: '16kb' }));
  app.use(express.json({ limit: '120mb' }));
  app.use('/assets', express.static(PUBLIC_DIR, {
    maxAge: 0,
    setHeaders: (res) => {
      res.setHeader('Cache-Control', 'no-cache');
    },
  }));

  const createAuthMiddleware = ({ allowQuery = false } = {}) => (req, res, next) => {
    if (auth) {
      const user = auth.getSessionUser(readSessionToken(req));
      if (user) {
        if (MUTATING_METHODS.has(req.method) && !isSameOriginRequest(req)) {
          return res.status(403).json({ error: 'Forbidden: cross-origin state changes are not allowed.' });
        }
        req.user = user;
        req.actor = user.username;
        return next();
      }
      if (!config.apiKey || !extractApiKey(req, { allowQuery })) {
        return res.status(401).json({ error: 'Sign in required.' });
      }
    }
    if (!config.apiKey) return next();
    if (authFailLimiter.isBlocked(req.ip)) {
      return res.status(429).json({ error: 'Too many failed authentication attempts. Wait 60 seconds.' });
    }
    const provided = extractApiKey(req, { allowQuery });
    if (!provided || !safeEquals(provided, config.apiKey)) {
      authFailLimiter.consume(req.ip);
      if (provided && audit) {
        res.locals.audit = null;
        audit.record({ actor: 'API key', action: 'API key rejected', detail: `${req.method} ${req.path}`, ip: req.ip, ok: false });
      }
      return res.status(401).json({ error: 'Unauthorized: missing or invalid API key.' });
    }
    req.actor = 'API key';
    return next();
  };
  const requireApiKey = createAuthMiddleware();
  const requireSseApiKey = createAuthMiddleware({ allowQuery: true });

  // Operators work for an admin, but linking WhatsApp is up to the admin.
  const blockOperators = (req, res, next) => {
    if (req.user?.role === 'operator') return res.status(403).json({ error: 'Admin access required.' });
    return next();
  };
  // Sending limits and updates.
  const masterOnly = (req, res, next) => {
    if (req.user && req.user.role !== 'master') return res.status(403).json({ error: 'Master access required.' });
    return next();
  };
  const accountRoutes = {
    config, auth, messageLog, autoUpdater, requireApiKey, requireSseApiKey, blockOperators, masterOnly, sseClosers, pairCodeLimiter,
  };
  const routers = new WeakMap();
  const routerOf = (account) => {
    if (!routers.has(account)) {
      const router = express.Router();
      registerAccountRoutes(router, {
        ...accountRoutes, ...account, saveLimits: (limits) => accounts.applyLimits(limits),
      });
      routers.set(account, router);
    }
    return routers.get(account);
  };

  const isSignedIn = (req) => Boolean(auth?.getSessionUser(readSessionToken(req)));

  app.get('/', (req, res) => {
    res.set('Cache-Control', 'no-store');
    if (auth && !isSignedIn(req)) return res.redirect('/login');
    return res.type('html').send(renderDashboardHtml({ buildId, appName: config.appName }));
  });

  if (auth) {
    app.get('/login', (req, res) => {
      res.set('Cache-Control', 'no-store');
      if (isSignedIn(req)) return res.redirect('/');
      const mode = !auth.needsSetup() ? 'login' : isLocalRequest(req) ? 'setup' : 'restricted';
      return res.type('html').send(renderLoginHtml(config.appName, mode));
    });

    // Account pages need a person: the API key cannot manage users or read the audit log.
    const requireSession = (req, res, next) => requireApiKey(req, res, (err) => {
      if (err) return next(err);
      if (!req.user) return res.status(403).json({ error: 'Sign in with a user account.' });
      return next();
    });
    const requireAdmin = (req, res, next) => requireSession(req, res, (err) => {
      if (err) return next(err);
      return blockOperators(req, res, next);
    });
    const requireMaster = (req, res, next) => requireSession(req, res, (err) => {
      if (err) return next(err);
      return masterOnly(req, res, next);
    });
    app.use('/api', createAuthRouter({ auth, audit, accounts, templates, requireSession, requireMaster }));
    if (templates) app.use('/api', createTemplateRouter({ auth, templates, requireSession, requireAdmin }));
    if (accounts) registerMasterRoutes(app, { auth, accounts, requireMaster, routerOf });

    if (messageLog) {
      const readDays = (req) => ([1, 7, 30].includes(Number(req.query.days)) ? Number(req.query.days) : 7);
      /** An admin sees everything sent from their own account. The master sees every account, but no chats. */
      const reportScope = (user) => (user.role === 'master' ? { sources: MASTER_SOURCES } : { account: user.id });
      const usernamesFor = (user) => auth.listUsers()
        .filter((u) => user.role === 'master' || u.id === user.id || u.adminId === user.id)
        .map((u) => u.username);
      app.get('/api/overview', requireAdmin, async (req, res, next) => {
        try {
          let stats = queue;
          if (accounts) stats = req.user.role === 'master' ? accounts : (await accounts.getForUser(req.user)).queue;
          const { pending, dailySent, dailyLimit } = stats.getStats();
          return res.json({
            ...messageLog.overview({ days: readDays(req), usernames: usernamesFor(req.user), ...reportScope(req.user) }),
            queue: { pending, dailySent, dailyLimit },
          });
        } catch (err) {
          return next(err);
        }
      });
      app.get('/api/sent-messages', requireAdmin, (req, res) => {
        const text = (name) => (typeof req.query[name] === 'string' ? req.query[name] : '');
        res.json({
          ...messageLog.list({
            ...reportScope(req.user),
            user: text('user'),
            source: text('source'),
            result: text('result'),
            query: text('q'),
            days: readDays(req),
            offset: Math.max(0, Number.parseInt(text('offset'), 10) || 0),
            limit: Math.min(200, Math.max(1, Number.parseInt(text('limit'), 10) || 50)),
          }),
          users: [...new Set([...usernamesFor(req.user), ...messageLog.senders(reportScope(req.user))])].sort(),
        });
      });
    }
  }

  app.get('/favicon.ico', (_req, res) => {
    res.status(204).end();
  });

  app.get('/api/health', (_req, res) => {
    const connection = accounts
      ? (accounts.isAnyConnected() ? 'connected' : 'disconnected')
      : gateway.getStatus().status;
    res.json({
      ok: true,
      version: pkgMeta.version,
      buildId,
      connection,
      features: [
        'send',
        'send-bulk',
        'groups',
        'send-groups',
        'group-members',
        'safe-group-members',
        'resume-member-add',
        'scheduler',
        'settings',
        'group-notes',
        'media',
        'multi-media',
        'inbox',
        'pair-code',
        'events',
        'auto-update',
        'live-chats',
        'rich-chat-media',
        'chat-replies',
        'chat-forward',
        'chat-reactions',
        'full-history-sync',
      ],
    });
  });

  if (accounts) {
    // From here on, a request reaches only the WhatsApp account that its sender works with.
    app.use((req, res, next) => {
      if (!req.path.startsWith('/api/')) return next();
      return requireSseApiKey(req, res, async (authError) => {
        if (authError) return next(authError);
        try {
          // The same address has different content for each person.
          res.vary('Cookie');
          const account = await (req.user ? accounts.getForUser(req.user) : accounts.getForApiKey());
          return routerOf(account)(req, res, next);
        } catch (err) {
          return next(err);
        }
      });
    });
  } else {
    registerAccountRoutes(app, { ...accountRoutes, gateway, queue, notesStore, scheduler, memberAddQueue });
  }

  app.get('/api/version', requireApiKey, (_req, res) => {
    const configuredRepo = parseGitHubRepo(config.githubRepo || pkgMeta.repositoryRepo);
    return res.json({
      ok: true,
      name: pkgMeta.name,
      version: pkgMeta.version,
      buildId,
      githubRepo: configuredRepo || null,
      updateConfigured: Boolean(configuredRepo || config.updateManifestUrl),
      autoUpdate: config.autoUpdate !== false,
      autoUpdater: autoUpdater ? autoUpdater.getStatus() : null,
    });
  });

  app.post('/api/update/check', requireApiKey, masterOnly, async (_req, res, next) => {
    try {
      const result = await checkUpdatesFn({
        currentVersion: pkgMeta.version,
        githubRepo: config.githubRepo,
        githubToken: config.githubToken,
        updateManifestUrl: config.updateManifestUrl,
      });
      return res.json({ ok: true, ...result });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/update/apply', requireApiKey, masterOnly, async (_req, res, next) => {
    try {
      const status = await checkUpdatesFn({
        currentVersion: pkgMeta.version,
        githubRepo: config.githubRepo,
        githubToken: config.githubToken,
        updateManifestUrl: config.updateManifestUrl,
      });
      if (!status.configured) {
        return res.status(400).json({ error: 'GitHub repository is not configured in .env (GITHUB_REPO).' });
      }
      if (!status.updateAvailable) {
        return res.json({
          ok: true,
          updating: false,
          status,
          message: `Already running the latest version (v${status.currentVersion}).`,
        });
      }
      const launched = await applyUpdateFn(status);
      return res.status(202).json({
        ok: true,
        updating: true,
        status,
        pid: launched?.pid || null,
        message: 'Update process started. Gateway will restart automatically shortly.',
      });
    } catch (err) {
      return next(err);
    }
  });

  app.use((err, _req, res, _next) => {
    if (err?.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Invalid JSON request body.' });
    }
    if (err?.type === 'entity.too.large') {
      return res.status(413).json({ error: 'Request payload is too large (max ~50 MB attachment).' });
    }
    const status = err?.statusCode || 500;
    return res.status(status).json({ error: err?.message || 'Internal server error.' });
  });

  return app;
}

/**
 * The master panel: broadcasts and schedules of every admin, and the same actions the admins have for them.
 * Nothing here gives access to chats.
 */
function registerMasterRoutes(app, { auth, accounts, requireMaster, routerOf }) {
  app.get('/api/master/accounts', requireMaster, async (_req, res, next) => {
    try {
      const users = auth.listUsers();
      const admins = users.filter((user) => user.role !== 'operator');
      const list = await Promise.all(admins.map(async ({ id, username, disabled }) => {
        const { queue, scheduler } = disabled ? {} : await accounts.view(id);
        const schedules = (await scheduler?.list()) || [];
        const isDone = (schedule) => schedule.status === 'completed';
        return {
          id,
          username,
          disabled,
          whatsapp: accounts.describe(id),
          operators: users.filter((user) => user.adminId === id).map((user) => user.username),
          queues: (queue?.listGroups() || []).filter((group) => MASTER_SOURCES.includes(group.source)).slice(0, MAX_QUEUES_SHOWN),
          schedules: [...schedules.filter((s) => !isDone(s)), ...schedules.filter(isDone).slice(-MASTER_SCHEDULES_DONE)]
            .map((schedule) => ({ ...schedule, targets: schedule.targets.slice(0, 3), targetCount: schedule.targets.length })),
        };
      }));
      return res.json({ accounts: list });
    } catch (err) {
      return next(err);
    }
  });

  /** Hand a request to the routes of the chosen account, as if its admin had sent it. */
  const passOn = (label) => async (req, res, next) => {
    try {
      const { userId, id } = req.params;
      const owner = auth.listUsers().find((user) => user.id === userId);
      if (!owner) return res.status(404).json({ error: 'User not found.' });
      const account = await accounts.view(userId);
      if (label === 'queue') {
        const group = account.queue.listGroups().find((g) => g.id === id);
        if (!group || !MASTER_SOURCES.includes(group.source)) {
          return res.status(404).json({ error: 'This queue is finished or was deleted.' });
        }
      } else {
        res.locals.audit = {
          action: { PUT: 'Schedule edited', POST: 'Schedule run', DELETE: 'Schedule deleted' }[req.method],
          detail: `Account of ${owner.username}`,
        };
      }
      req.url = req.url.replace(`/api/master/accounts/${userId}/`, '/api/');
      return routerOf(account)(req, res, next);
    } catch (err) {
      return next(err);
    }
  };
  const base = '/api/master/accounts/:userId';
  app.get(`${base}/queue/:id/messages`, requireMaster, passOn('queue'));
  app.post(['pause', 'resume', 'first'].map((action) => `${base}/queue/:id/${action}`), requireMaster, passOn('queue'));
  app.put([`${base}/queue/:id`, `${base}/queue/:id/messages/:jobId`], requireMaster, passOn('queue'));
  app.delete([`${base}/queue/:id`, `${base}/queue/:id/messages/:jobId`], requireMaster, passOn('queue'));
  app.put(`${base}/schedules/:id`, requireMaster, passOn('schedule'));
  app.post(`${base}/schedules/:id/run`, requireMaster, passOn('schedule'));
  app.delete(`${base}/schedules/:id`, requireMaster, passOn('schedule'));
}

/**
 * Messages of an operator end with "--BR_<username>". Signatures already at the end are replaced, so editing
 * a message does not repeat them and nobody can sign as someone else.
 * An empty text stays empty, unless a file is sent that can carry a caption.
 */
function signText(user, text, media = null) {
  if (user?.role !== 'operator') return text;
  const words = text.split(/(\s+)/);
  while (words.length > 0 && (!words.at(-1).trim() || /^--BR_/i.test(words.at(-1)))) words.pop();
  const written = words.join('');
  if (!written && (!media || media.kind === 'audio')) return '';
  return `${written}${written ? '\n' : ''}--BR_${user.username}`;
}

/** Everything that works with one WhatsApp account: connection, chats, sending, queue, schedules and groups. */
function registerAccountRoutes(app, {
  gateway,
  queue,
  config,
  auth,
  messageLog,
  autoUpdater,
  requireApiKey,
  requireSseApiKey,
  blockOperators,
  masterOnly,
  sseClosers,
  pairCodeLimiter,
  userId = null,
  notesStore = new GroupNotesStore(config.notesFile),
  scheduler = new MessageScheduler({
    schedulesFile: config.schedulesFile,
    queue,
    isReadyFn: () => gateway.isConnected(),
  }),
  memberAddQueue = new MemberAddQueue({
    gateway,
    logFile: config.memberAddLogFile,
    minDelayMs: config.memberAddMinDelayMs ?? 15000,
    maxDelayMs: config.memberAddMaxDelayMs ?? 30000,
    dailyLimit: config.memberAddDailyLimit ?? 250,
    cooldownEvery: config.memberAddCooldownEvery ?? 5,
    cooldownMs: config.memberAddCooldownMs ?? 45000,
  }),
  saveLimits = (limits) => {
    Object.assign(config, { minDelayMs: limits.minDelayMs, maxDelayMs: limits.maxDelayMs, dailyLimit: limits.dailyLimit });
    return saveRuntimeSettings(config.settingsFile, limits);
  },
}) {
  const parseMediaList = (body) =>
    parseMediaListPayload(body, { allowPrivateUrls: Boolean(config.allowPrivateMediaUrls) });
  const origin = (req, source) => ({ sentBy: req.actor || null, source: req.user ? source : 'API' });

  /** Send right away (not through the queue) and note the outcome in the message log. */
  const sendNow = async (req, source, { jid, text = '', media = null }, send) => {
    const { sentBy, source: from } = origin(req, source);
    const entry = { account: userId, user: sentBy, source: from, to: jid, name: gateway.getChatName?.(jid), text, media };
    try {
      const result = await send();
      messageLog?.record(entry);
      return result;
    } catch (err) {
      messageLog?.record({ ...entry, ok: false, error: err.message });
      throw err;
    }
  };

  app.get('/api/events', requireSseApiKey, async (req, res) => {
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.flushHeaders?.();

    let closed = false;
    let pushTimer = null;

    const sessionToken = req.user ? readSessionToken(req) : '';
    const sendSnapshot = async () => {
      if (closed) return;
      if (sessionToken && !auth.getSessionUser(sessionToken)) {
        closeStream();
        return;
      }
      try {
        const conn = gateway.getStatus();
        const qrState = conn.status === 'qr' && typeof gateway.getQr === 'function' ? gateway.getQr() : null;
        const [memberAdd, schedules] = await Promise.all([
          memberAddQueue.getStatus(),
          scheduler.list(),
        ]);
        const payload = {
          connection: conn,
          qrDataUrl: (req.user?.role !== 'operator' && qrState?.qrDataUrl) || null,
          queue: queue.getStats(),
          inbox: typeof gateway.getInbox === 'function' ? gateway.getInbox(15) : [],
          jobs: queue.listJobs({ limit: 15 }),
          queues: queue.listGroups().slice(0, MAX_QUEUES_SHOWN),
          memberAdd,
          schedules,
          update: autoUpdater ? autoUpdater.getStatus() : null,
          chatSummary: typeof gateway.getChatSummary === 'function' ? gateway.getChatSummary() : null,
        };
        if (!closed) {
          res.write(`event: snapshot\ndata: ${JSON.stringify(payload)}\n\n`);
        }
      } catch {
        // Keep stream open if one subsystem read fails transiently.
      }
    };

    const schedulePush = () => {
      if (closed || pushTimer) return;
      pushTimer = setTimeout(() => {
        pushTimer = null;
        void sendSnapshot();
      }, 80);
      pushTimer.unref?.();
    };

    const unsubs = [
      gateway.subscribe?.(schedulePush),
      queue.subscribe?.(schedulePush),
      scheduler.subscribe?.(schedulePush),
      memberAddQueue.subscribe?.(schedulePush),
      autoUpdater?.subscribe?.(schedulePush),
    ].filter((fn) => typeof fn === 'function');

    const heartbeat = setInterval(() => {
      if (!closed) {
        res.write(': heartbeat\n\n');
      }
    }, 25_000);
    heartbeat.unref?.();

    const closeStream = () => {
      if (closed) return;
      closed = true;
      sseClosers.delete(closeStream);
      if (pushTimer) clearTimeout(pushTimer);
      clearInterval(heartbeat);
      for (const unsub of unsubs) {
        unsub();
      }
      try {
        res.end();
      } catch {
        // Ignore already-closed stream errors.
      }
    };
    sseClosers.add(closeStream);
    req.on('close', closeStream);

    await sendSnapshot();
  });

  app.get('/api/status', requireApiKey, (_req, res) => {
    const stats = queue.getStats();
    res.json({
      connection: gateway.getStatus(),
      queue: stats,
      chatSummary: typeof gateway.getChatSummary === 'function' ? gateway.getChatSummary() : null,
      config: {
        defaultCountryCode: config.defaultCountryCode,
        minDelayMs: stats.minDelayMs,
        maxDelayMs: stats.maxDelayMs,
        minDelaySeconds: stats.minDelaySeconds,
        maxDelaySeconds: stats.maxDelaySeconds,
        dailyLimit: stats.dailyLimit,
      },
    });
  });

  app.get('/api/settings', requireApiKey, (_req, res) => {
    const stats = queue.getStats();
    res.json({
      minDelayMs: stats.minDelayMs,
      maxDelayMs: stats.maxDelayMs,
      minDelaySeconds: stats.minDelaySeconds,
      maxDelaySeconds: stats.maxDelaySeconds,
      dailyLimit: stats.dailyLimit,
    });
  });

  const handleUpdateSettings = async (req, res, next) => {
    try {
      const body = req.body || {};
      let delayUpdates = null;
      try {
        delayUpdates = parseOptionalDelayOverrides(body);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      let dailyLimit;
      if (body.dailyLimit !== undefined) {
        const parsed = Number(body.dailyLimit);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100000) {
          return res.status(400).json({ error: 'Field "dailyLimit" must be between 0 and 100000.' });
        }
        dailyLimit = Math.round(parsed);
      }

      if (!delayUpdates && dailyLimit === undefined) {
        return res.status(400).json({ error: 'Provide minDelaySeconds/maxDelaySeconds or dailyLimit to update.' });
      }

      const updated = queue.updateSettings({
        ...(delayUpdates || {}),
        ...(dailyLimit !== undefined ? { dailyLimit } : {}),
      });

      await saveLimits(updated);
      return res.json({ ok: true, settings: updated });
    } catch (err) {
      return next(err);
    }
  };

  app.post('/api/settings', requireApiKey, masterOnly, handleUpdateSettings);
  app.put('/api/settings', requireApiKey, masterOnly, handleUpdateSettings);

  app.get('/api/qr', requireApiKey, (req, res) => {
    const qrState = gateway.getQr();
    if (req.user?.role === 'operator') return res.json({ status: qrState.status, qr: null, qrDataUrl: null });
    return res.json({
      status: qrState.status,
      qr: qrState.qr,
      qrDataUrl: qrState.qrDataUrl,
    });
  });

  app.get('/api/qr.png', requireApiKey, blockOperators, (_req, res) => {
    const qrState = gateway.getQr();
    if (!qrState.qrBuffer) {
      return res.status(404).json({ error: 'No active QR code available.' });
    }
    return res.type('image/png').send(qrState.qrBuffer);
  });

  app.post('/api/send', requireApiKey, async (req, res, next) => {
    try {
      const { phone, message = '', immediate = false, metadata = null } = req.body || {};
      let mediaItems = [];
      try {
        mediaItems = parseMediaList(req.body || {});
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const cleanMessage = signText(req.user, typeof message === 'string' ? message.trim() : '', mediaItems[0]);

      if (mediaItems.length === 0 && !cleanMessage) {
        return res.status(400).json({ error: 'Provide either a non-empty "message" or at least one "media" attachment.' });
      }

      let normalized;
      try {
        normalized = normalizePhoneToJid(phone, config.defaultCountryCode);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      if (immediate) {
        if (!gateway.isConnected()) {
          return res.status(503).json({
            error: 'WhatsApp is not connected yet. Scan the QR code first.',
          });
        }
        if (mediaItems.length === 0) {
          const result = await sendNow(req, 'Direct', { jid: normalized.jid, text: cleanMessage }, () =>
            gateway.sendText(normalized.jid, cleanMessage));
          return res.json({
            ok: true,
            immediate: true,
            phone: normalized.phone,
            jid: normalized.jid,
            messageId: result?.messageId ?? null,
          });
        }

        const messageIds = [];
        for (let i = 0; i < mediaItems.length; i += 1) {
          const item = mediaItems[i];
          const caption = i === 0 ? cleanMessage : '';
          const sent = await sendNow(req, 'Direct', { jid: normalized.jid, text: caption, media: item }, () =>
            gateway.sendContent(normalized.jid, toBaileysMessageContent(item, caption)));
          messageIds.push(sent?.messageId ?? null);
        }
        return res.json({
          ok: true,
          immediate: true,
          phone: normalized.phone,
          jid: normalized.jid,
          count: mediaItems.length,
          media: mediaItems.length === 1 ? { kind: mediaItems[0].kind, fileName: mediaItems[0].fileName } : undefined,
          messageId: messageIds[0] ?? null,
          messageIds,
        });
      }

      const cleanMeta = metadata && typeof metadata === 'object' ? metadata : null;
      if (mediaItems.length <= 1) {
        const singleMedia = mediaItems[0] || null;
        const job = queue.enqueue({
          phone: normalized.phone,
          jid: normalized.jid,
          message: cleanMessage,
          mediaPayload: singleMedia,
          metadata: cleanMeta,
          ...origin(req, 'Direct'),
        });
        return res.status(202).json({
          ok: true,
          queued: true,
          count: 1,
          job,
        });
      }

      const items = mediaItems.map((mediaItem, idx) => ({
        phone: normalized.phone,
        jid: normalized.jid,
        message: idx === 0 ? cleanMessage : '',
        mediaPayload: mediaItem,
        metadata: cleanMeta,
      }));
      const batch = queue.enqueueBatch(items, origin(req, 'Direct'));
      return res.status(202).json({
        ok: true,
        queued: true,
        batchId: batch.batchId,
        count: batch.count,
        job: batch.jobs[0],
        jobs: batch.jobs,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/send-bulk', requireApiKey, (req, res) => {
    const { messages } = req.body || {};
    if (!Array.isArray(messages) || messages.length === 0) {
      return res.status(400).json({ error: 'Field "messages" must be a non-empty array.' });
    }
    if (messages.length > 1000) {
      return res.status(400).json({ error: 'Maximum 1000 messages per bulk request.' });
    }

    let sharedMediaItems;
    try {
      sharedMediaItems = parseMediaList(req.body || {});
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const normalizedItems = [];
    for (let i = 0; i < messages.length; i += 1) {
      const item = messages[i];
      if (!item || typeof item !== 'object') {
        return res.status(400).json({ error: `Item at index ${i} must be an object.` });
      }
      let itemMediaList = sharedMediaItems;
      const hasItemMedia =
        item.media !== undefined && item.media !== null
        || item.attachments !== undefined && item.attachments !== null
        || item.mediaList !== undefined && item.mediaList !== null;

      if (hasItemMedia) {
        try {
          itemMediaList = parseMediaList(item);
        } catch (err) {
          return res.status(400).json({ error: `Item at index ${i}: ${err.message}` });
        }
      }

      const cleanMessage = signText(req.user, typeof item.message === 'string' ? item.message.trim() : '', itemMediaList[0]);
      if (itemMediaList.length === 0 && !cleanMessage) {
        return res.status(400).json({ error: `Item at index ${i} must provide a "message" or "media".` });
      }
      try {
        const normalized = normalizePhoneToJid(item.phone, config.defaultCountryCode);
        const itemMeta = item.metadata && typeof item.metadata === 'object' ? item.metadata : null;
        if (itemMediaList.length === 0) {
          normalizedItems.push({
            phone: normalized.phone,
            jid: normalized.jid,
            message: cleanMessage,
            mediaPayload: null,
            metadata: itemMeta,
          });
        } else {
          for (let mIdx = 0; mIdx < itemMediaList.length; mIdx += 1) {
            normalizedItems.push({
              phone: normalized.phone,
              jid: normalized.jid,
              message: mIdx === 0 ? cleanMessage : '',
              mediaPayload: itemMediaList[mIdx],
              metadata: itemMeta,
            });
          }
        }
      } catch (err) {
        return res.status(400).json({ error: `Item at index ${i}: ${err.message}` });
      }
    }

    const result = queue.enqueueBatch(normalizedItems, origin(req, 'Bulk'));
    return res.status(202).json({
      ok: true,
      batchId: result.batchId,
      count: result.count,
      jobs: result.jobs,
    });
  });

  app.get('/api/jobs', requireApiKey, (req, res) => {
    const status = typeof req.query.status === 'string' ? req.query.status : null;
    const batchId =
      typeof req.query.batch_id === 'string'
        ? req.query.batch_id
        : typeof req.query.batchId === 'string'
          ? req.query.batchId
          : null;
    const rawLimit = Number.parseInt(String(req.query.limit || '50'), 10);
    const limit = Number.isNaN(rawLimit) ? 50 : Math.min(200, Math.max(1, rawLimit));

    res.json({
      jobs: queue.listJobs({ status, batchId, limit }),
      stats: queue.getStats(),
    });
  });

  app.get('/api/jobs/:id', requireApiKey, (req, res) => {
    const job = queue.getJob(req.params.id);
    if (!job) {
      return res.status(404).json({ error: 'Job not found.' });
    }
    return res.json({ job });
  });

  app.delete('/api/queue', requireApiKey, async (req, res, next) => {
    try {
      const deleted = await queue.clearQueued();
      res.locals.audit = { action: 'Queued messages deleted', detail: `${deleted} message${deleted === 1 ? '' : 's'}` };
      return res.json({ ok: true, deleted });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/queue', requireApiKey, (_req, res) => {
    res.json({ queues: queue.listGroups().slice(0, MAX_QUEUES_SHOWN) });
  });

  /** Loads `req.queueGroup`. */
  const findQueue = (req, res, next) => {
    req.queueGroup = queue.listGroups().find((group) => group.id === req.params.id);
    if (!req.queueGroup) return res.status(404).json({ error: 'This queue is finished or was deleted.' });
    return next();
  };
  const queueLabel = ({ source, sentBy, waiting }) => `${source || 'Message'} by ${sentBy || 'unknown'}, ${waiting} waiting`;

  app.get('/api/queue/:id/messages', requireApiKey, findQueue, (req, res) => {
    const jobs = queue.listGroupJobs(req.params.id)
      .sort((a, b) => QUEUE_MESSAGE_ORDER.indexOf(a.status) - QUEUE_MESSAGE_ORDER.indexOf(b.status));
    res.json({
      total: jobs.length,
      messages: jobs.slice(0, MAX_QUEUE_MESSAGES_SHOWN).map((job) => ({
        id: job.id,
        to: job.phone,
        name: gateway.getChatName?.(job.jid) || job.metadata?.label || '',
        message: job.message,
        media: job.media,
        status: job.status,
        error: job.error,
      })),
    });
  });

  app.post('/api/queue/:id/pause', requireApiKey, findQueue, async (req, res, next) => {
    try {
      res.locals.audit = { action: 'One queue paused', detail: queueLabel(req.queueGroup) };
      if (req.queueGroup.status !== 'paused') {
        await queue.pauseGroup(req.params.id, { by: req.actor || null });
      }
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/queue/:id/resume', requireApiKey, findQueue, async (req, res, next) => {
    try {
      res.locals.audit = { action: 'One queue resumed', detail: queueLabel(req.queueGroup) };
      await queue.resumeGroup(req.params.id);
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/queue/:id/first', requireApiKey, findQueue, async (req, res, next) => {
    try {
      res.locals.audit = { action: 'Queue moved first', detail: queueLabel(req.queueGroup) };
      await queue.moveGroupFirst(req.params.id);
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  app.put(['/api/queue/:id', '/api/queue/:id/messages/:jobId'], requireApiKey, findQueue, async (req, res, next) => {
    try {
      const { source, sentBy } = req.queueGroup;
      res.locals.audit = { action: 'Queued messages edited', detail: `${source || 'Message'} by ${sentBy || 'unknown'}` };
      if (typeof req.body?.message !== 'string') {
        return res.status(400).json({ error: 'Field "message" must be text.' });
      }
      const edited = await queue.editQueued({
        groupId: req.params.id,
        jobId: req.params.jobId || null,
        message: req.body.message.trim(),
        sign: (text, media) => signText(req.user, text, media),
      });
      if (edited === 0) return res.status(409).json({ error: 'Too late to edit: already sent or being sent.' });
      res.locals.audit.detail = `${edited} message${edited === 1 ? '' : 's'} (${res.locals.audit.detail})`;
      return res.json({ ok: true, edited });
    } catch (err) {
      return next(err);
    }
  });

  app.delete(['/api/queue/:id', '/api/queue/:id/messages/:jobId'], requireApiKey, findQueue, async (req, res, next) => {
    try {
      const deleted = await queue.clearQueued({ groupId: req.params.id, jobId: req.params.jobId || null });
      res.locals.audit = {
        action: 'Queued messages deleted',
        detail: `${deleted} of ${req.queueGroup.waiting} (${req.queueGroup.source || 'Message'} by ${req.queueGroup.sentBy || 'unknown'})`,
      };
      return res.json({ ok: true, deleted });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/queue/pause', requireApiKey, (_req, res) => {
    const stats = typeof queue.pause === 'function' ? queue.pause() : queue.getStats();
    return res.json({ ok: true, stats });
  });

  app.post('/api/queue/resume', requireApiKey, (_req, res) => {
    const stats = typeof queue.resume === 'function' ? queue.resume() : queue.getStats();
    return res.json({ ok: true, stats });
  });

  app.post('/api/check-number', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      const { phone } = req.body || {};
      let normalized;
      try {
        normalized = normalizePhoneToJid(phone, config.defaultCountryCode);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const result = await gateway.checkNumber(normalized.jid);
      return res.json({
        phone: normalized.phone,
        jid: result?.jid || normalized.jid,
        exists: Boolean(result?.exists),
      });
    } catch (err) {
      return next(err);
    }
  });

  async function buildGroupsPayload() {
    const groups = await gateway.listGroups();
    const waLists = typeof gateway.getLists === 'function' ? gateway.getLists() : [];
    const autoGroups = buildAutoGroups(groups, waLists);
    return { groups, count: groups.length, autoGroups, waLists };
  }

  function normalizeChatTargetJid(rawJid) {
    const value = decodeURIComponent(String(rawJid || '')).trim();
    if (!value) throw new Error('Chat JID is required.');
    if (value.endsWith('@g.us')) {
      return normalizeGroupJid(value).jid;
    }
    return normalizePhoneToJid(value, config.defaultCountryCode).jid;
  }

  app.get('/api/chats', requireApiKey, async (req, res, next) => {
    try {
      const rawLimit = Number.parseInt(String(req.query.limit || '500'), 10);
      const limit = Number.isNaN(rawLimit) ? 500 : Math.min(500, Math.max(1, rawLimit));
      let groups = [];
      const waLists = typeof gateway.getLists === 'function' ? gateway.getLists() : [];
      if (gateway.isConnected()) {
        try {
          groups = await gateway.listGroups();
        } catch (err) {
          if (typeof gateway.getCachedGroups === 'function') {
            groups = gateway.getCachedGroups();
          }
          if (!groups || groups.length === 0) throw err;
        }
      } else if (typeof gateway.getCachedGroups === 'function') {
        groups = gateway.getCachedGroups();
      }
      const autoGroups = buildAutoGroups(groups, waLists);
      let chats;
      if (typeof gateway.listChats === 'function') {
        chats = gateway.listChats({ groups, limit });
      } else {
        const listMap = new Map();
        for (const list of waLists) {
          for (const chatId of Array.isArray(list.chatIds) ? list.chatIds : []) {
            if (!listMap.has(chatId)) listMap.set(chatId, []);
            listMap.get(chatId).push(list.id);
          }
        }
        const byJid = new Map();
        for (const grp of groups) {
          byJid.set(grp.id, {
            jid: grp.id,
            id: grp.id,
            name: grp.subject,
            isGroup: true,
            size: grp.size ?? null,
            isAdmin: Boolean(grp.isAdmin),
            canAddMembers: Boolean(grp.canAddMembers),
            announce: Boolean(grp.announce),
            restrict: Boolean(grp.restrict),
            isCommunity: Boolean(grp.isCommunity),
            isCommunityAnnounce: Boolean(grp.isCommunityAnnounce),
            unreadCount: 0,
            lastMessage: '',
            lastMessageSender: null,
            lastMessageFromMe: false,
            lastMessageMediaType: 'text',
            lastMessageAt: 0,
            listIds: listMap.get(grp.id) || [],
          });
        }
        const inbox = typeof gateway.getInbox === 'function' ? gateway.getInbox(100) : [];
        for (const msg of inbox) {
          if (!msg?.from) continue;
          const existing = byJid.get(msg.from);
          const ts = msg.timestamp ? (Number(msg.timestamp) < 1e12 ? Number(msg.timestamp) * 1000 : Number(msg.timestamp)) : Date.now();
          if (existing) {
            if (!existing.lastMessageAt || ts >= existing.lastMessageAt) {
              existing.lastMessage = msg.text || '';
              existing.lastMessageSender = msg.pushName || msg.fromPhone || null;
              existing.lastMessageAt = ts;
            }
          } else {
            byJid.set(msg.from, {
              jid: msg.from,
              id: msg.from,
              name: msg.pushName || msg.fromPhone || msg.from,
              isGroup: Boolean(msg.isGroup || msg.from.endsWith('@g.us')),
              size: null,
              isAdmin: false,
              canAddMembers: false,
              unreadCount: 1,
              lastMessage: msg.text || '',
              lastMessageSender: msg.pushName || msg.fromPhone || null,
              lastMessageFromMe: false,
              lastMessageMediaType: msg.mediaType || 'text',
              lastMessageAt: ts,
              listIds: listMap.get(msg.from) || [],
            });
          }
        }
        chats = Array.from(byJid.values()).slice(0, limit);
      }

      const totalUnread = chats.reduce((sum, item) => sum + Math.max(0, Number(item.unreadCount) || 0), 0);
      const contacts = typeof gateway.listContacts === 'function'
        ? gateway.listContacts({ limit: 2000 })
        : [];
      const chatSummary = typeof gateway.getChatSummary === 'function'
        ? gateway.getChatSummary()
        : { version: chats.length, chatCount: chats.length, totalUnread, lastChatJid: null };

      return res.json({
        ok: true,
        chats,
        contacts,
        totalUnread,
        groups,
        autoGroups,
        waLists,
        chatSummary,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/sync', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected() && typeof gateway.waitForConnected === 'function') {
        await gateway.waitForConnected(8000);
      }
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is reconnecting or not connected yet.' });
      }
      const sync = typeof gateway.syncAllData === 'function'
        ? await gateway.syncAllData()
        : { groupsCount: 0, listsCount: 0, resolvedLids: 0, historyRequested: 0 };
      const groups = await gateway.listGroups({ force: false });
      const waLists = typeof gateway.getLists === 'function' ? gateway.getLists() : [];
      const autoGroups = buildAutoGroups(groups, waLists);
      const chats = typeof gateway.listChats === 'function'
        ? gateway.listChats({ groups, limit: 500 })
        : [];
      const contacts = typeof gateway.listContacts === 'function'
        ? gateway.listContacts({ limit: 2000 })
        : [];
      const totalUnread = chats.reduce((sum, item) => sum + Math.max(0, Number(item.unreadCount) || 0), 0);
      const chatSummary = typeof gateway.getChatSummary === 'function'
        ? gateway.getChatSummary()
        : { version: chats.length, chatCount: chats.length, totalUnread, lastChatJid: null };
      return res.json({
        ok: true,
        sync,
        chats,
        contacts,
        totalUnread,
        groups,
        autoGroups,
        waLists,
        chatSummary,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/:jid/sync', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const count = Math.min(200, Math.max(10, Number(req.body?.count) || 50));
      const viewLimit = Math.min(1500, Math.max(100, Number(req.body?.viewLimit) || 300));
      const targetMessageId = typeof req.body?.targetMessageId === 'string' && req.body.targetMessageId.trim()
        ? req.body.targetMessageId.trim()
        : null;
      const result = typeof gateway.syncChatHistory === 'function'
        ? await gateway.syncChatHistory(jid, count, { targetMessageId, force: Boolean(req.body?.force) })
        : { requested: false, jid, unsupported: true };
      const messages = typeof gateway.getChatMessages === 'function'
        ? gateway.getChatMessages(result.jid || jid, { limit: viewLimit })
        : [];
      return res.json({
        ok: true,
        ...result,
        messages,
        chatSummary: typeof gateway.getChatSummary === 'function' ? gateway.getChatSummary() : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/chats/:jid/messages', requireApiKey, (req, res, next) => {
    try {
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const rawLimit = Number.parseInt(String(req.query.limit || '120'), 10);
      const limit = Number.isNaN(rawLimit) ? 120 : Math.min(1500, Math.max(1, rawLimit));
      const shouldMarkRead = !['0', 'false', 'no'].includes(String(req.query.markRead || '').toLowerCase());
      if (shouldMarkRead && typeof gateway.markChatRead === 'function') {
        gateway.markChatRead(jid);
      }

      let messages = [];
      if (typeof gateway.getChatMessages === 'function') {
        messages = gateway.getChatMessages(jid, { limit });
      } else if (typeof gateway.getInbox === 'function') {
        messages = gateway.getInbox(100)
          .filter((m) => m?.from === jid)
          .reverse()
          .map((m, idx) => ({
            id: m.id || `inbox-${idx}`,
            fromMe: false,
            senderJid: m.from,
            senderPhone: m.fromPhone || '',
            senderName: m.pushName || m.fromPhone || 'Contact',
            text: m.text || '',
            mediaType: m.mediaType || 'text',
            timestamp: m.timestamp ? (Number(m.timestamp) < 1e12 ? Number(m.timestamp) * 1000 : Number(m.timestamp)) : Date.now(),
            status: 'received',
          }));
      }

      return res.json({
        ok: true,
        jid,
        messages,
        chatSummary: typeof gateway.getChatSummary === 'function' ? gateway.getChatSummary() : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/:jid/messages/:id/download', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const messageId = decodeURIComponent(String(req.params.id || '')).trim();
      if (!messageId) {
        return res.status(400).json({ error: 'Message ID is required.' });
      }
      if (typeof gateway.downloadChatMedia !== 'function') {
        return res.status(501).json({ error: 'On-demand media download is unavailable.' });
      }
      const result = await gateway.downloadChatMedia(jid, messageId);
      return res.json({
        ok: true,
        ...result,
        chatSummary: typeof gateway.getChatSummary === 'function' ? gateway.getChatSummary() : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/:jid/read', requireApiKey, (req, res, next) => {
    try {
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      if (typeof gateway.markChatRead === 'function') {
        gateway.markChatRead(jid);
      }
      return res.json({
        ok: true,
        jid,
        chatSummary: typeof gateway.getChatSummary === 'function' ? gateway.getChatSummary() : null,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/me/avatar', requireSseApiKey, async (_req, res, next) => {
    try {
      if (!gateway.isConnected() || typeof gateway.getMyProfilePicture !== 'function') {
        return res.status(204).end();
      }
      const pic = await gateway.getMyProfilePicture();
      if (!pic || !pic.buffer) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.status(204).end();
      }
      res.setHeader('Content-Type', pic.contentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=1800');
      return res.send(pic.buffer);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/chats/:jid/avatar', requireSseApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected() || typeof gateway.getProfilePicture !== 'function') {
        return res.status(204).end();
      }
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch {
        return res.status(204).end();
      }
      const pic = await gateway.getProfilePicture(jid);
      if (!pic || !pic.buffer) {
        res.setHeader('Cache-Control', 'private, max-age=300');
        return res.status(204).end();
      }
      res.setHeader('Content-Type', pic.contentType || 'image/jpeg');
      res.setHeader('Cache-Control', 'private, max-age=1800');
      return res.send(pic.buffer);
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/chats/media/:id', requireSseApiKey, async (req, res, next) => {
    try {
      const mediaId = String(req.params.id || '').trim();
      if (!/^[a-f0-9-]{36}$/i.test(mediaId)) {
        return res.status(400).json({ error: 'Invalid media ID.' });
      }
      if (typeof gateway.getChatMedia !== 'function') {
        return res.status(404).json({ error: 'Media cache is unavailable.' });
      }
      const media = await gateway.getChatMedia(mediaId);
      if (!media || !media.buffer) {
        return res.status(404).json({ error: 'Media file not found or expired.' });
      }
      const isDownload = req.query.download === '1' || req.query.download === 'true';
      const safeName = String(media.fileName || 'file').replace(/[\r\n"\\/]+/g, '_');
      const total = media.buffer.length;
      res.setHeader('Content-Type', media.mimetype || 'application/octet-stream');
      res.setHeader('Content-Disposition', `${isDownload ? 'attachment' : 'inline'}; filename="${safeName}"`);
      res.setHeader('Accept-Ranges', 'bytes');
      res.setHeader('Cache-Control', 'private, max-age=3600');

      const rangeHeader = req.headers.range;
      if (typeof rangeHeader === 'string' && rangeHeader.startsWith('bytes=') && !isDownload) {
        const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader.trim());
        if (!match || (!match[1] && !match[2])) {
          res.setHeader('Content-Range', `bytes */${total}`);
          return res.status(416).end();
        }
        const start = match[1] ? Number.parseInt(match[1], 10) : Math.max(0, total - Number.parseInt(match[2], 10));
        let end = match[2] && match[1] ? Number.parseInt(match[2], 10) : (total - 1);
        if (Number.isNaN(start) || Number.isNaN(end) || start < 0 || start >= total || end < start) {
          res.setHeader('Content-Range', `bytes */${total}`);
          return res.status(416).end();
        }
        end = Math.min(end, total - 1);
        const chunk = media.buffer.subarray(start, end + 1);
        res.status(206);
        res.setHeader('Content-Range', `bytes ${start}-${end}/${total}`);
        res.setHeader('Content-Length', String(chunk.length));
        return res.send(chunk);
      }

      res.setHeader('Content-Length', String(total));
      return res.send(media.buffer);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/forward', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      const { fromJid, messageId, toJids } = req.body || {};
      if (typeof fromJid !== 'string' || !fromJid.trim() || typeof messageId !== 'string' || !messageId.trim()) {
        return res.status(400).json({ error: 'Fields "fromJid" and "messageId" are required.' });
      }
      if (!Array.isArray(toJids) || toJids.length === 0 || toJids.length > 20) {
        return res.status(400).json({ error: 'Field "toJids" must contain 1 to 20 destination chats.' });
      }
      let normalizedFrom;
      let normalizedTargets;
      try {
        normalizedFrom = normalizeChatTargetJid(fromJid);
        normalizedTargets = Array.from(new Set(toJids.map((t) => normalizeChatTargetJid(t))));
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      if (typeof gateway.forwardChatMessage !== 'function') {
        return res.status(501).json({ error: 'Forwarding is not supported by this gateway instance.' });
      }
      const original = gateway.getChatMessage?.(normalizedFrom, messageId.trim());
      const media = original?.mediaId ? { kind: original.mediaType, fileName: original.fileName } : null;
      const results = [];
      for (const jid of normalizedTargets) {
        results.push(...await sendNow(req, 'Forward', { jid, text: original?.text, media }, () =>
          gateway.forwardChatMessage({ fromJid: normalizedFrom, messageId: messageId.trim(), toJids: [jid] })));
      }
      return res.json({ ok: true, count: results.length, results });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/:jid/react', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const { messageId, emoji = '' } = req.body || {};
      if (typeof messageId !== 'string' || !messageId.trim()) {
        return res.status(400).json({ error: 'Field "messageId" is required.' });
      }
      if (typeof gateway.sendReaction !== 'function') {
        return res.status(501).json({ error: 'Reactions are not supported by this gateway instance.' });
      }
      const updated = await gateway.sendReaction(jid, messageId.trim(), String(emoji || '').trim());
      return res.json({ ok: true, jid, messageId: messageId.trim(), emoji: String(emoji || '').trim(), message: updated });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/chats/:jid/send', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      let jid;
      try {
        jid = normalizeChatTargetJid(req.params.jid);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const { message, replyToMessageId = null } = req.body || {};
      const cleanReplyId = typeof replyToMessageId === 'string' && replyToMessageId.trim() ? replyToMessageId.trim() : null;
      let parsedMedia = [];
      try {
        parsedMedia = parseMediaList(req.body || {});
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const cleanMessage = signText(req.user, typeof message === 'string' ? message.trim() : '', parsedMedia[0]);
      if (!cleanMessage && parsedMedia.length === 0) {
        return res.status(400).json({ error: 'Provide a non-empty "message" or at least one media attachment.' });
      }

      const sendOpts = cleanReplyId ? { replyToMessageId: cleanReplyId } : {};
      const messageIds = [];
      if (parsedMedia.length === 0) {
        const sent = await sendNow(req, 'Chat', { jid, text: cleanMessage }, () => gateway.sendText(jid, cleanMessage, sendOpts));
        if (sent?.messageId) messageIds.push(sent.messageId);
      } else {
        for (let i = 0; i < parsedMedia.length; i += 1) {
          const caption = i === 0 ? cleanMessage : '';
          const content = toBaileysMessageContent(parsedMedia[i], caption);
          const sent = await sendNow(req, 'Chat', { jid, text: caption, media: parsedMedia[i] }, () =>
            gateway.sendContent(jid, content, i === 0 ? sendOpts : {}));
          if (sent?.messageId) messageIds.push(sent.messageId);
        }
      }

      const messages = typeof gateway.getChatMessages === 'function'
        ? gateway.getChatMessages(jid, { limit: 60 })
        : [];
      return res.json({
        ok: true,
        jid,
        count: Math.max(1, parsedMedia.length),
        messageIds,
        messages,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/groups', requireApiKey, async (_req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      return res.json(await buildGroupsPayload());
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/groups/sync-lists', requireApiKey, async (_req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      if (typeof gateway.syncLists === 'function') {
        await gateway.syncLists({ forceSnapshot: true });
      }
      return res.json({ ok: true, ...(await buildGroupsPayload()) });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/group-notes', requireApiKey, async (_req, res, next) => {
    try {
      const notes = await notesStore.list();
      return res.json({ notes });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/group-notes', requireApiKey, async (req, res, next) => {
    try {
      let note;
      try {
        note = await notesStore.create(req.body || {});
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      return res.status(201).json({ ok: true, note });
    } catch (err) {
      return next(err);
    }
  });

  app.put('/api/group-notes/:id', requireApiKey, async (req, res, next) => {
    try {
      let updated;
      try {
        updated = await notesStore.update(req.params.id, req.body || {});
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      if (!updated) {
        return res.status(404).json({ error: 'Note not found.' });
      }
      return res.json({ ok: true, note: updated });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/group-notes/:id', requireApiKey, async (req, res, next) => {
    try {
      const deleted = await notesStore.remove(req.params.id);
      if (!deleted) {
        return res.status(404).json({ error: 'Note not found.' });
      }
      return res.json({ ok: true });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/inbox', requireApiKey, (req, res) => {
    const rawLimit = Number.parseInt(String(req.query.limit || '30'), 10);
    const limit = Number.isNaN(rawLimit) ? 30 : Math.min(100, Math.max(1, rawLimit));
    const messages = typeof gateway.getInbox === 'function' ? gateway.getInbox(limit) : [];
    res.json({ messages });
  });

  app.post('/api/send-groups', requireApiKey, (req, res) => {
    const { groupIds, groups, message = '', metadata = null } = req.body || {};
    const rawIds = Array.isArray(groupIds) ? groupIds : groups;
    if (!Array.isArray(rawIds) || rawIds.length === 0) {
      return res.status(400).json({ error: 'Field "groupIds" must be a non-empty array.' });
    }
    if (rawIds.length > 2000) {
      return res.status(400).json({ error: 'Maximum 2000 groups per broadcast request.' });
    }

    let mediaItems;
    try {
      mediaItems = parseMediaList(req.body || {});
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const cleanMessage = signText(req.user, typeof message === 'string' ? message.trim() : '', mediaItems[0]);
    if (mediaItems.length === 0 && !cleanMessage) {
      return res.status(400).json({ error: 'Provide either a non-empty "message" or at least one "media" attachment.' });
    }

    let delayOverrides;
    try {
      delayOverrides = parseOptionalDelayOverrides(req.body || {});
    } catch (err) {
      return res.status(400).json({ error: err.message });
    }

    const normalizedItems = [];
    const seen = new Set();
    let uniqueGroupCount = 0;
    for (let i = 0; i < rawIds.length; i += 1) {
      try {
        const normalized = normalizeGroupJid(rawIds[i]);
        if (seen.has(normalized.jid)) continue;
        seen.add(normalized.jid);
        uniqueGroupCount += 1;
        const baseMeta = {
          ...(metadata && typeof metadata === 'object' ? metadata : {}),
          type: 'group_message',
        };
        if (mediaItems.length === 0) {
          normalizedItems.push({
            phone: normalized.groupId,
            jid: normalized.jid,
            message: cleanMessage,
            mediaPayload: null,
            ...(delayOverrides || {}),
            metadata: baseMeta,
          });
        } else {
          for (let mIdx = 0; mIdx < mediaItems.length; mIdx += 1) {
            normalizedItems.push({
              phone: normalized.groupId,
              jid: normalized.jid,
              message: mIdx === 0 ? cleanMessage : '',
              mediaPayload: mediaItems[mIdx],
              ...(delayOverrides || {}),
              metadata: baseMeta,
            });
          }
        }
      } catch (err) {
        return res.status(400).json({ error: `Group at index ${i}: ${err.message}` });
      }
    }

    const result = queue.enqueueBatch(normalizedItems, origin(req, 'Broadcast'));
    return res.status(202).json({
      ok: true,
      batchId: result.batchId,
      groupCount: uniqueGroupCount,
      count: result.count,
      jobs: result.jobs,
    });
  });

  app.post('/api/groups/add-members', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      const parsed = parseAddMembersPayload(req.body, config);
      if (req.body?.async === true || req.body?.queued === true) {
        const batch = await memberAddQueue.startBatch({
          groups: parsed.targetGroups,
          participants: parsed.participantJids,
          minDelayMs: parsed.delayOverrides?.minDelayMs,
          maxDelayMs: parsed.delayOverrides?.maxDelayMs,
          cooldownEvery: parsed.cooldownEvery,
          cooldownMs: parsed.cooldownMs,
          sendInviteOn403: parsed.sendInviteOn403,
        });
        return res.status(202).json({ ok: true, batch });
      }

      const results = await memberAddQueue.runSyncBatch({
        groups: parsed.targetGroups,
        participants: parsed.participantJids,
        minDelayMs: parsed.delayOverrides?.minDelayMs,
        maxDelayMs: parsed.delayOverrides?.maxDelayMs,
        cooldownEvery: parsed.cooldownEvery,
        cooldownMs: parsed.cooldownMs,
        sendInviteOn403: parsed.sendInviteOn403,
      });

      return res.json({
        ok: true,
        groupCount: results.length,
        results,
      });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/groups/add-members/resume', requireApiKey, async (_req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      const batch = await memberAddQueue.resumeLastBatch();
      return res.status(202).json({ ok: true, batch });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/groups/add-members/start', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      const parsed = parseAddMembersPayload(req.body, config);
      const batch = await memberAddQueue.startBatch({
        groups: parsed.targetGroups,
        participants: parsed.participantJids,
        minDelayMs: parsed.delayOverrides?.minDelayMs,
        maxDelayMs: parsed.delayOverrides?.maxDelayMs,
        cooldownEvery: parsed.cooldownEvery,
        cooldownMs: parsed.cooldownMs,
        sendInviteOn403: parsed.sendInviteOn403,
      });
      return res.status(202).json({ ok: true, batch });
    } catch (err) {
      return next(err);
    }
  });

  const handleUpdateMemberAddSettings = async (req, res, next) => {
    try {
      const body = req.body || {};
      let delayUpdates = null;
      try {
        delayUpdates = parseOptionalDelayOverrides(body);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      let dailyLimit;
      if (body.dailyLimit !== undefined || body.dailyAddLimit !== undefined) {
        const parsed = Number(body.dailyLimit ?? body.dailyAddLimit);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 10000) {
          return res.status(400).json({ error: 'Field "dailyLimit" must be between 0 and 10000.' });
        }
        dailyLimit = Math.round(parsed);
      }

      let cooldownEvery;
      if (body.cooldownEvery !== undefined) {
        const parsed = Number(body.cooldownEvery);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 100) {
          return res.status(400).json({ error: 'Field "cooldownEvery" must be between 0 and 100.' });
        }
        cooldownEvery = Math.round(parsed);
      }

      let cooldownMs;
      if (body.cooldownSeconds !== undefined) {
        const parsed = Number(body.cooldownSeconds);
        if (!Number.isFinite(parsed) || parsed < 0 || parsed > 600) {
          return res.status(400).json({ error: 'Field "cooldownSeconds" must be between 0 and 600 seconds.' });
        }
        cooldownMs = Math.round(parsed * 1000);
      }

      if (!delayUpdates && dailyLimit === undefined && cooldownEvery === undefined && cooldownMs === undefined) {
        return res.status(400).json({ error: 'Provide member-add settings to update.' });
      }

      const updated = memberAddQueue.updateSettings({
        ...(delayUpdates || {}),
        ...(dailyLimit !== undefined ? { dailyLimit } : {}),
        ...(cooldownEvery !== undefined ? { cooldownEvery } : {}),
        ...(cooldownMs !== undefined ? { cooldownMs } : {}),
      });

      config.memberAddMinDelayMs = updated.minDelayMs;
      config.memberAddMaxDelayMs = updated.maxDelayMs;
      config.memberAddDailyLimit = updated.dailyLimit;
      config.memberAddCooldownEvery = updated.cooldownEvery;
      config.memberAddCooldownMs = updated.cooldownMs;

      await saveRuntimeSettings(config.settingsFile, {
        memberAddMinDelayMs: updated.minDelayMs,
        memberAddMaxDelayMs: updated.maxDelayMs,
        memberAddDailyLimit: updated.dailyLimit,
        memberAddCooldownEvery: updated.cooldownEvery,
        memberAddCooldownMs: updated.cooldownMs,
      });

      return res.json({ ok: true, settings: updated });
    } catch (err) {
      return next(err);
    }
  };

  app.post('/api/groups/add-members/settings', requireApiKey, handleUpdateMemberAddSettings);
  app.put('/api/groups/add-members/settings', requireApiKey, handleUpdateMemberAddSettings);

  app.get('/api/groups/add-members/status', requireApiKey, async (_req, res, next) => {
    try {
      const status = await memberAddQueue.getStatus();
      return res.json(status);
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/groups/add-members/stop', requireApiKey, (_req, res) => {
    const stopped = memberAddQueue.stopCurrentBatch();
    return res.json({ ok: true, stopped });
  });

  app.get('/api/groups/:id/invite', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      let normalized;
      try {
        normalized = normalizeGroupJid(req.params.id);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      const invite = await gateway.getGroupInviteLink(normalized.jid);
      return res.json({ ok: true, ...invite });
    } catch (err) {
      return next(err);
    }
  });

  app.get('/api/schedules', requireApiKey, async (_req, res, next) => {
    try {
      const schedules = await scheduler.list();
      return res.json({ schedules });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/schedules', requireApiKey, async (req, res, next) => {
    try {
      const {
        targetType,
        groupIds,
        groupId,
        phone,
        targetLabel,
        targetLabels,
        message,
        scheduledAt,
        repeat = 'once',
      } = req.body || {};

      let resolvedTargetType = '';
      if (targetType === 'groups' || (!targetType && (Array.isArray(groupIds) || (typeof groupId === 'string' && groupId.trim())))) {
        resolvedTargetType = 'groups';
      } else if (targetType === 'single' || (!targetType && phone !== undefined)) {
        resolvedTargetType = 'single';
      } else {
        return res.status(400).json({ error: 'Provide "targetType" ("groups" or "single") along with "groupIds" or "phone".' });
      }

      if (typeof scheduledAt !== 'string' || !scheduledAt.trim() || Number.isNaN(Date.parse(scheduledAt))) {
        return res.status(400).json({ error: 'Field "scheduledAt" must be a valid date/time string.' });
      }

      const cleanRepeat = typeof repeat === 'string' ? repeat.trim() : 'once';
      if (!['once', 'daily', 'weekly', 'monthly'].includes(cleanRepeat)) {
        return res.status(400).json({ error: 'Field "repeat" must be once, daily, weekly, or monthly.' });
      }

      let parsedMedia = [];
      try {
        parsedMedia = parseMediaList(req.body || {});
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      const cleanMessage = signText(req.user, typeof message === 'string' ? message.trim() : '', parsedMedia[0]);
      if (parsedMedia.length === 0 && !cleanMessage) {
        return res.status(400).json({ error: 'Provide either a non-empty "message" or at least one "media" attachment.' });
      }

      let delayOverrides = null;
      try {
        delayOverrides = parseOptionalDelayOverrides(req.body || {});
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }

      const targets = [];
      if (resolvedTargetType === 'groups') {
        const rawIds = Array.isArray(groupIds)
          ? groupIds
          : typeof groupId === 'string' && groupId.trim()
            ? [groupId.trim()]
            : [];
        if (rawIds.length === 0) {
          return res.status(400).json({ error: 'Field "groupIds" must be a non-empty array.' });
        }
        if (rawIds.length > 2000) {
          return res.status(400).json({ error: 'Maximum 2000 groups per scheduled broadcast.' });
        }
        const seen = new Set();
        const labelMap = targetLabels && typeof targetLabels === 'object' ? targetLabels : {};
        for (let i = 0; i < rawIds.length; i += 1) {
          try {
            const normalized = normalizeGroupJid(rawIds[i]);
            if (seen.has(normalized.jid)) continue;
            seen.add(normalized.jid);
            const resolvedLabel = labelMap[rawIds[i]]
              || labelMap[normalized.jid]
              || labelMap[normalized.groupId]
              || (typeof targetLabel === 'string' ? targetLabel.trim() : '')
              || normalized.groupId;
            targets.push({
              phone: normalized.groupId,
              jid: normalized.jid,
              label: String(resolvedLabel),
            });
          } catch (err) {
            return res.status(400).json({ error: `Group at index ${i}: ${err.message}` });
          }
        }
      } else {
        let normalized;
        try {
          normalized = normalizePhoneToJid(phone, config.defaultCountryCode);
        } catch (err) {
          return res.status(400).json({ error: err.message });
        }
        if (normalized.isGroup) {
          return res.status(400).json({ error: 'Use "targetType": "groups" when scheduling a group message.' });
        }
        targets.push({
          phone: normalized.phone,
          jid: normalized.jid,
          label: (typeof targetLabel === 'string' && targetLabel.trim()) ? targetLabel.trim() : normalized.phone,
        });
      }

      const rawMedia = parsedMedia.map((m) => ({
        type: m.kind,
        fileName: m.fileName,
        mimetype: m.mimetype,
        ...(m.buffer ? { base64: m.buffer.toString('base64') } : { url: m.url }),
        ptt: Boolean(m.ptt),
        gifPlayback: Boolean(m.gifPlayback),
      }));
      const mediaSummary = parsedMedia.map((m) => ({
        kind: m.kind,
        fileName: m.fileName,
        mimetype: m.mimetype,
        ...(typeof m.sizeBytes === 'number' ? { sizeBytes: m.sizeBytes } : {}),
        ...(m.url ? { url: m.url } : {}),
      }));

      const schedule = await scheduler.create({
        targetType: resolvedTargetType,
        targets,
        message: cleanMessage,
        rawMedia,
        mediaSummary,
        scheduledAt,
        repeat: cleanRepeat,
        createdBy: req.actor || null,
        ...(delayOverrides || {}),
      });
      return res.status(201).json({ ok: true, schedule });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/schedules/:id/run', requireApiKey, async (req, res, next) => {
    try {
      if (!gateway.isConnected()) {
        return res.status(503).json({ error: 'WhatsApp is not connected yet.' });
      }
      const result = await scheduler.triggerNow(req.params.id);
      if (!result) {
        return res.status(404).json({ error: 'Schedule not found.' });
      }
      return res.status(202).json({ ok: true, ...result });
    } catch (err) {
      return next(err);
    }
  });

  app.put('/api/schedules/:id', requireApiKey, async (req, res, next) => {
    try {
      const { message, scheduledAt, repeat } = req.body || {};
      if ([message, scheduledAt, repeat].some((value) => value !== undefined && typeof value !== 'string')) {
        return res.status(400).json({ error: 'Fields "message", "scheduledAt" and "repeat" must be text.' });
      }
      const schedule = await scheduler.update(req.params.id, {
        message: message?.trim(),
        scheduledAt,
        repeat,
        sign: (text, media) => signText(req.user, text, media),
      });
      if (!schedule) {
        return res.status(404).json({ error: 'Schedule not found.' });
      }
      return res.json({ ok: true, schedule });
    } catch (err) {
      return next(err);
    }
  });

  app.delete('/api/schedules/:id', requireApiKey, async (req, res, next) => {
    try {
      const removed = await scheduler.remove(req.params.id);
      if (!removed) {
        return res.status(404).json({ error: 'Schedule not found.' });
      }
      return res.json({ ok: true, id: req.params.id });
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/pair-code', requireApiKey, blockOperators, async (req, res, next) => {
    try {
      if (!pairCodeLimiter.consume(req.ip)) {
        return res.status(429).json({ error: 'Too many pairing code requests. Please wait 1 minute.' });
      }
      if (gateway.isConnected()) {
        return res.status(409).json({ error: 'WhatsApp is already connected.' });
      }
      const { phone } = req.body || {};
      let normalized;
      try {
        normalized = normalizePhoneToJid(phone, config.defaultCountryCode);
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
      if (normalized.isGroup) {
        return res.status(400).json({ error: 'Pairing code requires a personal phone number, not a group ID.' });
      }
      if (typeof gateway.requestPairingCode !== 'function') {
        return res.status(501).json({ error: 'Pairing code is not supported by this gateway instance.' });
      }
      try {
        const result = await gateway.requestPairingCode(normalized.phone);
        return res.json({
          ok: true,
          phone: normalized.phone,
          code: result.code,
          formattedCode: result.formattedCode,
        });
      } catch (err) {
        return res.status(400).json({ error: err.message });
      }
    } catch (err) {
      return next(err);
    }
  });

  app.post('/api/logout', requireApiKey, blockOperators, async (_req, res, next) => {
    try {
      await gateway.logout();
      await Promise.all([queue.clearAll(), notesStore.clear()]);
      return res.json({ ok: true, message: 'WhatsApp session cleared. Restart or reconnect to scan a new QR.' });
    } catch (err) {
      return next(err);
    }
  });
}
