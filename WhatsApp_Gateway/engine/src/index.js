import { AccountManager } from './accounts.js';
import { AppDb } from './app-db.js';
import { AuditLog } from './audit.js';
import { AuthService } from './auth.js';
import { createAutoUpdater, spawnWindowsUpdater } from './auto-updater.js';
import { listenWithPortFallback, openInBrowser, resolveDashboardUrl } from './browser.js';
import { loadConfig } from './config.js';
import { MessageLog } from './message-log.js';
import { createApp } from './server.js';
import { loadRuntimeSettings } from './settings.js';
import { TemplateStore } from './templates.js';
import { installLibsignalLogFilter } from './whatsapp.js';

async function main() {
  const baseConfig = loadConfig();
  const savedSettings = await loadRuntimeSettings(baseConfig.settingsFile);
  const config = {
    ...baseConfig,
    ...savedSettings,
  };
  if (config.maxDelayMs < config.minDelayMs) {
    config.maxDelayMs = config.minDelayMs;
  }
  if (config.memberAddMaxDelayMs < config.memberAddMinDelayMs) {
    config.memberAddMaxDelayMs = config.memberAddMinDelayMs;
  }
  installLibsignalLogFilter({ level: config.waLogLevel });
  const shouldOpenBrowser =
    process.argv.includes('--open') ||
    ['1', 'true', 'yes'].includes((process.env.OPEN_BROWSER || '').toLowerCase());

  const url = resolveDashboardUrl(config);
  const response = await fetch(url + '/assets/gateway.css', { signal: AbortSignal.timeout(1200), redirect: 'error' }).catch(() => null);
  if (response?.ok && response.headers.get('content-type')?.includes('text/css')) {
    console.log('[Gateway] Already running at ' + url);
    if (shouldOpenBrowser) openInBrowser(url);
    return;
  }

  const db = new AppDb(config.databaseFile);
  const messageLog = new MessageLog({ db, file: config.messageLogFile });
  await messageLog.load();

  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && config.host !== '::1') {
    console.warn(`[Security Warning] Server is bound to ${config.host} over plain HTTP. Use HTTPS or an SSH tunnel so passwords are not sent in clear text.`);
  }

  const auth = new AuthService({
    db,
    usersFile: config.usersFile,
    sessionTtlMs: config.sessionHours * 60 * 60 * 1000,
  });
  const audit = new AuditLog({ db, file: config.auditLogFile });
  await Promise.all([auth.load(), audit.load()]);
  const accounts = new AccountManager({ config, auth, messageLog });
  const autoUpdater = createAutoUpdater({
    config,
    queue: accounts,
    memberAddQueue: accounts,
    applyUpdateFn: spawnWindowsUpdater,
  });
  const app = createApp({ auth, audit, messageLog, templates: new TemplateStore({ db }), accounts, config, autoUpdater });

  const { server, port: boundPort } = await listenWithPortFallback(app, {
    port: config.port,
    maxAttempts: 1,
    host: config.host,
  });
  const dashboardUrl = resolveDashboardUrl({ host: config.host, port: boundPort });
  if (boundPort !== config.port) {
    console.warn(`[Gateway] Port ${config.port} is busy, automatically switched to ${dashboardUrl}`);
  }
  console.log(`[Gateway] Running at ${dashboardUrl}`);
  if (shouldOpenBrowser) {
    openInBrowser(dashboardUrl);
  }

  const shutdown = async (signal) => {
    console.log(`\n[Gateway] Received ${signal}, shutting down cleanly...`);
    autoUpdater.stop();
    await accounts.stop();
    app.closeStreams?.();
    server.closeAllConnections?.();
    server.close(() => {
      db.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  autoUpdater.start();
  await accounts.start();
}

main().catch((err) => {
  console.error('[Gateway] Fatal startup error:', err);
  process.exit(1);
});
