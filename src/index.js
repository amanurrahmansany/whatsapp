import { AuditLog } from './audit.js';
import { AuthService } from './auth.js';
import { createAutoUpdater, spawnWindowsUpdater } from './auto-updater.js';
import { listenWithPortFallback, openInBrowser, resolveDashboardUrl } from './browser.js';
import { loadConfig } from './config.js';
import { toBaileysMessageContent } from './media.js';
import { MemberAddQueue } from './member-add-queue.js';
import { MessageLog } from './message-log.js';
import { GroupNotesStore } from './notes.js';
import { MessageQueue } from './queue.js';
import { MessageScheduler } from './scheduler.js';
import { createApp } from './server.js';
import { loadRuntimeSettings } from './settings.js';
import { installLibsignalLogFilter, WhatsAppGateway } from './whatsapp.js';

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

  const gateway = new WhatsAppGateway({
    authDir: config.authDir,
    waLogLevel: config.waLogLevel,
    webhookUrl: config.webhookUrl,
    listsFile: config.listsFile,
    chatHistoryFile: config.chatHistoryFile,
  });
  await Promise.all([
    gateway.chatStore.load(),
    gateway.listsStore.load(),
  ]);

  const messageLog = new MessageLog({ file: config.messageLogFile });
  await messageLog.load();

  const queue = new MessageQueue({
    onFinished: (job) => messageLog.recordJob(job, gateway.getChatName(job.jid)),
    sendFn: (job) => {
      if (job._mediaPayload) {
        return gateway.sendContent(job.jid, toBaileysMessageContent(job._mediaPayload, job.message));
      }
      return gateway.sendText(job.jid, job.message);
    },
    minDelayMs: config.minDelayMs,
    maxDelayMs: config.maxDelayMs,
    dailyLimit: config.dailyLimit,
    logFile: config.logFile,
    stateFile: config.queueStateFile,
    isReadyFn: () => gateway.isConnected(),
  });
  await queue.init();

  gateway.subscribe((eventType) => {
    if (eventType === 'connected') {
      queue.resume();
    }
  });

  if (config.host !== '127.0.0.1' && config.host !== 'localhost' && config.host !== '::1') {
    console.warn(`[Security Warning] Server is bound to ${config.host} over plain HTTP. Use HTTPS or an SSH tunnel so passwords are not sent in clear text.`);
  }

  const notesStore = new GroupNotesStore(config.notesFile);
  const memberAddQueue = new MemberAddQueue({
    gateway,
    logFile: config.memberAddLogFile,
    minDelayMs: config.memberAddMinDelayMs,
    maxDelayMs: config.memberAddMaxDelayMs,
    dailyLimit: config.memberAddDailyLimit,
    cooldownEvery: config.memberAddCooldownEvery,
    cooldownMs: config.memberAddCooldownMs,
  });
  const scheduler = new MessageScheduler({
    schedulesFile: config.schedulesFile,
    queue,
    isReadyFn: () => gateway.isConnected(),
  });
  const autoUpdater = createAutoUpdater({
    config,
    queue,
    memberAddQueue,
    applyUpdateFn: spawnWindowsUpdater,
  });
  const auth = new AuthService({
    usersFile: config.usersFile,
    sessionTtlMs: config.sessionHours * 60 * 60 * 1000,
  });
  const audit = new AuditLog({ file: config.auditLogFile });
  await Promise.all([auth.load(), audit.load()]);
  const app = createApp({ auth, audit, messageLog, gateway, queue, config, notesStore, scheduler, memberAddQueue, autoUpdater });

  const { server, port: boundPort } = await listenWithPortFallback(app, {
    port: config.port,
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
    scheduler.stop();
    await memberAddQueue.stop();
    await queue.drain();
    await gateway.stop();
    await Promise.all([audit.flush(), messageLog.flush()]);
    app.closeStreams?.();
    server.closeAllConnections?.();
    server.close(() => {
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };

  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  scheduler.start();
  autoUpdater.start();
  await gateway.start();
}

main().catch((err) => {
  console.error('[Gateway] Fatal startup error:', err);
  process.exit(1);
});
