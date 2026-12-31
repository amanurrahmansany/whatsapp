import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson } from './atomic-fs.js';
import { toBaileysMessageContent } from './media.js';
import { MemberAddQueue } from './member-add-queue.js';
import { GroupNotesStore } from './notes.js';
import { MessageQueue } from './queue.js';
import { MessageScheduler } from './scheduler.js';
import { loadRuntimeSettings, saveRuntimeSettings } from './settings.js';
import { WhatsAppGateway } from './whatsapp.js';

const IDLE_UNLINKED_MS = 10 * 60 * 1000;
const IDLE_CHECK_MS = 60 * 1000;

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

async function readJsonOrNull(file) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * One WhatsApp account per admin: its own session, chats, queue, schedules, notes and member adds.
 * Operators work with the account of their admin. The master has an account like any admin.
 *
 * The master keeps the files named in the configuration, so an installation from before accounts were
 * separate goes on working. Everyone else has a folder of their own in `data/accounts/<user id>`.
 */
export class AccountManager {
  /**
   * @param {object} options
   * @param {object} options.config Sending limits in here are changed by `applyLimits`
   * @param {import('./auth.js').AuthService} options.auth
   * @param {import('./message-log.js').MessageLog} [options.messageLog]
   * @param {(options: object) => object} [options.gatewayFactory]
   */
  constructor({ config, auth, messageLog = null, gatewayFactory = (options) => new WhatsAppGateway(options), now = Date.now }) {
    this.config = config;
    this.auth = auth;
    this.messageLog = messageLog;
    this.gatewayFactory = gatewayFactory;
    this.now = now;
    this.accountsDir = path.join(path.dirname(config.usersFile), 'accounts');
    this.primaryFile = path.join(path.dirname(config.usersFile), 'primary-account.json');
    this.primary = null;
    /** Promises, so two requests at the same time open an account only once. */
    this.opening = new Map();
    this.ready = new Map();
    this.closing = new Map();
    this.idleTimer = null;
    this.shuttingDown = false;
  }

  /** Bring back the accounts that are linked. The others start when somebody opens their dashboard. */
  async start() {
    this.idleTimer = setInterval(() => {
      this.pauseIdle().catch(() => {});
    }, IDLE_CHECK_MS);
    this.idleTimer.unref?.();
    await Promise.all(this.auth.listUsers().map((user) => this.startLinked(user.id)));
  }

  async startLinked(userId) {
    if (!this.#isActive(userId)) return;
    try {
      const { authDir } = await this.#pathsFor(userId);
      if (await this.#isLinked(authDir)) await this.get(userId);
    } catch (err) {
      // One broken account must not keep the others from starting.
      console.error(`[Accounts] Could not start an account: ${err.message}`);
    }
  }

  /** The account that a signed-in user works with. */
  async getForUser(user) {
    if (user.role !== 'operator') return this.get(user.id);
    if (!user.adminId) throw httpError(403, 'You are not assigned to an admin yet.');
    return this.get(user.adminId);
  }

  /** The account of an admin, connected to WhatsApp or trying to. */
  async get(userId) {
    const account = await this.view(userId);
    account.lastUsedAt = this.now();
    if (account.paused) {
      account.paused = false;
      this.#startGateway(account);
    }
    return account;
  }

  /** The queue and schedules of an admin, without connecting to WhatsApp for it. */
  async view(userId) {
    if (this.shuttingDown || !this.#isActive(userId)) throw httpError(403, 'This account is not available.');
    if (!this.opening.has(userId)) {
      const opened = this.#open(userId);
      this.opening.set(userId, opened);
      opened.catch(() => {
        if (this.opening.get(userId) === opened) this.opening.delete(userId);
      });
    }
    return this.opening.get(userId);
  }

  /** Scripts with the API key use the master's account. */
  async getForApiKey() {
    const master = this.#master();
    if (!master) throw httpError(503, 'Create the master account before using the API.');
    return this.get(master.id);
  }

  /**
   * Stop an account. With `erase`, also unlink it from WhatsApp and delete its data.
   */
  close(userId, { erase = false } = {}) {
    const opened = this.opening.get(userId);
    this.opening.delete(userId);
    this.ready.delete(userId);
    const previous = this.closing.get(userId);
    const work = (async () => {
      await previous?.catch(() => {});
      const account = await opened?.catch(() => null);
      if (account) {
        this.ready.delete(userId);
        await account.scheduler.drain();
        await account.memberAddQueue.stop();
        await account.queue.drain();
        await account.lifecycle;
        if (erase) {
          await account.gateway.logout({ restart: false });
          await account.queue.clearAll();
        }
        await account.gateway.stop();
      }
      if (erase) await this.#deleteFiles(userId);
    })();
    this.closing.set(userId, work);
    const forget = () => {
      if (this.closing.get(userId) === work) this.closing.delete(userId);
    };
    work.then(forget, forget);
    return work;
  }

  async stop() {
    this.shuttingDown = true;
    clearInterval(this.idleTimer);
    await Promise.allSettled([...this.opening.keys()].map((userId) => this.close(userId)));
  }

  /** Without a linked phone, a gateway only keeps asking for new QR codes. Stop that when nobody is looking. */
  async pauseIdle() {
    for (const account of this.ready.values()) {
      const isIdle = () => !account.paused
        && !account.gateway.isConnected()
        && this.now() - account.lastUsedAt > IDLE_UNLINKED_MS;
      if (!isIdle() || await this.#isLinked(account.config.authDir) || !isIdle()) continue;
      account.paused = true;
      account.lifecycle = account.lifecycle.then(() => account.gateway.stop()).catch(() => {});
    }
  }

  /** Sending limits are set by the master and hold for each account. */
  async applyLimits({ minDelayMs, maxDelayMs, dailyLimit }) {
    Object.assign(this.config, { minDelayMs, maxDelayMs, dailyLimit });
    for (const { queue } of this.ready.values()) queue.updateSettings({ minDelayMs, maxDelayMs, dailyLimit });
    await saveRuntimeSettings(this.config.settingsFile, { minDelayMs, maxDelayMs, dailyLimit });
  }

  /** For the user list: whether the user's WhatsApp is connected, and with which number. */
  describe(userId) {
    const account = this.ready.get(userId);
    const status = account?.gateway.getStatus();
    return {
      connected: Boolean(account?.gateway.isConnected()),
      number: status?.user?.id ? String(status.user.id).split(/[:@]/)[0] : null,
    };
  }

  /** Numbers of all accounts together. */
  getStats() {
    const stats = { pending: 0, dailySent: 0, dailyLimit: this.config.dailyLimit };
    for (const { queue } of this.ready.values()) {
      const { pending, dailySent } = queue.getStats();
      stats.pending += pending;
      stats.dailySent += dailySent;
    }
    return stats;
  }

  /** `running` while any account is adding group members. */
  async getStatus() {
    const all = await Promise.all([...this.ready.values()].map(({ memberAddQueue }) => memberAddQueue.getStatus()));
    return { running: all.some((status) => status.running) };
  }

  isAnyConnected() {
    return [...this.ready.values()].some(({ gateway }) => gateway.isConnected());
  }

  #isActive(userId) {
    const user = this.auth.listUsers().find((u) => u.id === userId);
    return Boolean(user && !user.disabled && user.role !== 'operator');
  }

  #master() {
    return this.auth.listUsers().find((user) => user.role === 'master');
  }

  /** Decided once and written down: these files must never pass to another person. */
  #primaryId() {
    this.primary ??= (async () => {
      const saved = await readJsonOrNull(this.primaryFile);
      if (saved?.userId) return saved.userId;
      const userId = this.#master()?.id;
      if (!userId) {
        this.primary = null;
        return null;
      }
      await atomicWriteJson(this.primaryFile, { userId });
      return userId;
    })();
    this.primary.catch(() => {
      this.primary = null;
    });
    return this.primary;
  }

  async #pathsFor(userId) {
    if (userId === await this.#primaryId()) {
      const { authDir, settingsFile, notesFile, listsFile, chatHistoryFile, schedulesFile, queueStateFile, memberAddLogFile } = this.config;
      return { authDir, settingsFile, notesFile, listsFile, chatHistoryFile, schedulesFile, queueStateFile, memberAddLogFile };
    }
    const dir = path.join(this.accountsDir, userId);
    return {
      authDir: path.join(dir, 'auth_info'),
      settingsFile: path.join(dir, 'settings.json'),
      notesFile: path.join(dir, 'group-notes.json'),
      listsFile: path.join(dir, 'wa-lists.json'),
      chatHistoryFile: path.join(dir, 'chat-history.json'),
      schedulesFile: path.join(dir, 'schedules.json'),
      queueStateFile: path.join(dir, 'message-queue.json'),
      memberAddLogFile: path.join(dir, 'member-adds.json'),
    };
  }

  async #isLinked(authDir) {
    const creds = await readJsonOrNull(path.join(authDir, 'creds.json')).catch(() => null);
    return Boolean(creds?.registered || creds?.account);
  }

  async #open(userId) {
    await this.closing.get(userId)?.catch(() => {});
    const paths = await this.#pathsFor(userId);
    const isPrimary = userId === await this.#primaryId();
    const saved = isPrimary ? {} : await loadRuntimeSettings(paths.settingsFile);
    const config = { ...this.config, ...saved, ...paths };

    const gateway = this.gatewayFactory({
      authDir: paths.authDir,
      waLogLevel: config.waLogLevel,
      // The webhook belongs to the master. Other people's incoming messages do not go there.
      webhookUrl: userId === this.#master()?.id ? config.webhookUrl : '',
      listsFile: paths.listsFile,
      chatHistoryFile: paths.chatHistoryFile,
    });
    const queue = new MessageQueue({
      onFinished: (job) => this.messageLog?.recordJob(job, gateway.getChatName?.(job.jid), userId),
      sendFn: (job) => (job._mediaPayload
        ? gateway.sendContent(job.jid, toBaileysMessageContent(job._mediaPayload, job.message))
        : gateway.sendText(job.jid, job.message)),
      minDelayMs: this.config.minDelayMs,
      maxDelayMs: this.config.maxDelayMs,
      dailyLimit: this.config.dailyLimit,
      logFile: config.logFile,
      stateFile: paths.queueStateFile,
      isReadyFn: () => gateway.isConnected(),
    });
    await Promise.all([gateway.chatStore?.load(), gateway.listsStore?.load(), queue.init()]);
    gateway.subscribe?.((eventType) => {
      if (eventType === 'connected') queue.wake();
      // Unlinked, here or from the phone: waiting messages must not go out from the next number.
      if (eventType === 'account_removed') queue.clearAll().catch(() => {});
    });

    const account = {
      userId,
      config,
      gateway,
      queue,
      notesStore: new GroupNotesStore(paths.notesFile),
      scheduler: new MessageScheduler({ schedulesFile: paths.schedulesFile, queue, isReadyFn: () => gateway.isConnected() }),
      memberAddQueue: new MemberAddQueue({
        gateway,
        logFile: paths.memberAddLogFile,
        minDelayMs: config.memberAddMinDelayMs,
        maxDelayMs: config.memberAddMaxDelayMs,
        dailyLimit: config.memberAddDailyLimit,
        cooldownEvery: config.memberAddCooldownEvery,
        cooldownMs: config.memberAddCooldownMs,
      }),
      /** Not connecting to WhatsApp until somebody uses the account. */
      paused: true,
      lastUsedAt: this.now(),
      /** Gateway starts and stops, one after the other. */
      lifecycle: Promise.resolve(),
    };
    // Limits may have changed while the files were being read.
    const { minDelayMs, maxDelayMs, dailyLimit } = this.config;
    queue.updateSettings({ minDelayMs, maxDelayMs, dailyLimit });
    this.ready.set(userId, account);
    account.scheduler.start();
    return account;
  }

  #startGateway(account) {
    account.lifecycle = account.lifecycle.then(() => account.gateway.start()).catch((err) => {
      console.error(`[WhatsApp] Could not start: ${err.message}`);
      account.gateway.retryStart?.(err);
    });
  }

  async #deleteFiles(userId) {
    const paths = await this.#pathsFor(userId);
    const isPrimary = userId === await this.#primaryId();
    const targets = isPrimary
      ? [
          paths.authDir, paths.notesFile, paths.listsFile, paths.chatHistoryFile, paths.schedulesFile,
          paths.queueStateFile, paths.memberAddLogFile,
          ...['.db', '.db-wal', '.db-shm'].map((ext) => paths.chatHistoryFile.replace(/\.json$/i, '') + ext),
          path.join(path.dirname(paths.chatHistoryFile), 'chat-media'),
          path.join(path.dirname(paths.chatHistoryFile), 'chat-media-refs.json'),
          path.join(path.dirname(paths.schedulesFile), 'schedule-media'),
          path.join(path.dirname(paths.queueStateFile), 'queue-media'),
        ]
      : [path.join(this.accountsDir, userId)];
    await Promise.all(targets.map((target) => fs.rm(target, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })));
  }
}
