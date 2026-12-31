import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

dotenv.config({ path: fileURLToPath(new URL('../../.env', import.meta.url)), quiet: true });

/**
 * Parse an integer environment value with fallback and bounds checking.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {number} min
 * @returns {number}
 */
function parseIntWithMin(raw, fallback, min) {
  if (raw === undefined || raw === '') return fallback;
  const parsed = Number.parseInt(raw, 10);
  if (Number.isNaN(parsed) || parsed < min) return fallback;
  return parsed;
}

/**
 * Load gateway configuration from environment variables.
 * @param {Record<string, string | undefined>} [env]
 */
export function loadConfig(env = process.env) {
  const minDelayMs = parseIntWithMin(env.MIN_DELAY_MS, 3500, 0);
  const rawMaxDelay = parseIntWithMin(env.MAX_DELAY_MS, 7500, 0);
  const maxDelayMs = Math.max(minDelayMs, rawMaxDelay);
  const memberAddMinDelayMs = parseIntWithMin(env.MEMBER_ADD_MIN_DELAY_MS, 15000, 0);
  const memberAddMaxDelayMs = Math.max(
    memberAddMinDelayMs,
    parseIntWithMin(env.MEMBER_ADD_MAX_DELAY_MS, 30000, 0),
  );
  const memberAddCooldownEvery = parseIntWithMin(env.MEMBER_ADD_COOLDOWN_EVERY, 5, 0);
  const memberAddCooldownMs = parseIntWithMin(env.MEMBER_ADD_COOLDOWN_MS, 45000, 0);

  return {
    appName: env.APP_NAME?.trim() || 'WhatsApp Gateway',
    port: parseIntWithMin(env.PORT, 3957, 1),
    host: (env.HOST || '127.0.0.1').trim(),
    apiKey: (env.API_KEY || '').trim(),
    authDir: path.resolve((env.AUTH_DIR || './auth_info').trim()),
    logFile: path.resolve((env.LOG_FILE || './logs/messages.jsonl').trim()),
    settingsFile: path.resolve((env.SETTINGS_FILE || './data/settings.json').trim()),
    notesFile: path.resolve((env.NOTES_FILE || './data/group-notes.json').trim()),
    listsFile: path.resolve((env.LISTS_FILE || './data/wa-lists.json').trim()),
    chatHistoryFile: path.resolve((env.CHAT_HISTORY_FILE || './data/chat-history.json').trim()),
    schedulesFile: path.resolve((env.SCHEDULES_FILE || './data/schedules.json').trim()),
    queueStateFile: path.resolve((env.QUEUE_STATE_FILE || './data/message-queue.json').trim()),
    memberAddLogFile: path.resolve((env.MEMBER_ADD_LOG_FILE || './data/member-adds.json').trim()),
    usersFile: path.resolve((env.USERS_FILE || './data/users.json').trim()),
    databaseFile: path.resolve((env.DATABASE_FILE || path.join(path.dirname((env.USERS_FILE || './data/users.json').trim()), 'gateway.db')).trim()),
    auditLogFile: path.resolve((env.AUDIT_LOG_FILE || './logs/audit.jsonl').trim()),
    messageLogFile: path.resolve((env.MESSAGE_LOG_FILE || './logs/sent-messages.jsonl').trim()),
    sessionHours: parseIntWithMin(env.SESSION_HOURS, 12, 1),
    corsOrigins: (env.CORS_ORIGINS || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    allowPrivateMediaUrls: ['1', 'true', 'yes'].includes((env.ALLOW_PRIVATE_MEDIA_URLS || '').toLowerCase()),
    defaultCountryCode: (env.DEFAULT_COUNTRY_CODE || '880').replace(/\D/g, '') || '880',
    minDelayMs,
    maxDelayMs,
    dailyLimit: parseIntWithMin(env.DAILY_LIMIT, 500, 0),
    memberAddMinDelayMs,
    memberAddMaxDelayMs,
    memberAddDailyLimit: parseIntWithMin(env.MEMBER_ADD_DAILY_LIMIT, 250, 0),
    memberAddCooldownEvery,
    memberAddCooldownMs,
    githubRepo: (env.GITHUB_REPO || '').trim(),
    githubToken: (env.GITHUB_UPDATE_TOKEN || '').trim(),
    updateManifestUrl: (env.UPDATE_MANIFEST_URL || '').trim(),
    autoUpdate: !['0', 'false', 'no'].includes((env.AUTO_UPDATE || '').trim().toLowerCase()),
    autoUpdateIntervalMs: parseIntWithMin(env.AUTO_UPDATE_INTERVAL_MS, 30 * 60 * 1000, 60_000),
    webhookUrl: (env.WEBHOOK_URL || '').trim(),
    waLogLevel: (env.WA_LOG_LEVEL || 'error').trim(),
  };
}
