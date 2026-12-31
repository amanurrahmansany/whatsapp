import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson } from './atomic-fs.js';

const MAX_RETAINED_JOBS = 5000;
const DEFAULT_RECONNECT_WAIT_MS = 2000;
const DEFAULT_RATE_LIMIT_COOLDOWN_MS = 60_000;
const MANUAL_PAUSE_REASON = 'Queue paused manually by user';

function defaultAbortableSleep(ms, signal) {
  return new Promise((resolve) => {
    if (ms <= 0 || signal?.aborted) {
      resolve();
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    timer.unref?.();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** Messages sent in one request share a batch. A single message is a queue of its own. */
function groupIdOf(job) {
  return job.batchId || job.id;
}

function badRequest(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function getLocalDateKey(nowFn) {
  const d = new Date(nowFn());
  const yyyy = d.getFullYear();
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

function isRateLimitError(err) {
  const code = String(err?.output?.statusCode || err?.data?.attrs?.code || '');
  const msg = err instanceof Error ? err.message : String(err || '');
  return code === '429' || /rate[- ]?limit|overlimit|too many/i.test(msg);
}

/**
 * Persistent, disconnect-resilient, rate-limited message queue with randomized
 * human-like jitter, daily quota tracking, rate-limit circuit breaker, and
 * real-time subscriber updates.
 */
export class MessageQueue {
  /**
   * @param {object} options
   * @param {(job: object) => Promise<{ messageId?: string | null }>} options.sendFn
   * @param {number} [options.minDelayMs=3500]
   * @param {number} [options.maxDelayMs=7500]
   * @param {number} [options.dailyLimit=500]
   * @param {string | null} [options.logFile=null]
   * @param {(job: object) => void} [options.onFinished] Called once for each job that was sent or failed for good
   * @param {string | null} [options.stateFile=null]
   * @param {() => boolean} [options.isReadyFn]
   * @param {number} [options.reconnectWaitMs=2000]
   * @param {number} [options.rateLimitCooldownMs=60000]
   * @param {() => number} [options.randomFn=Math.random]
   * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.sleepFn]
   * @param {() => number} [options.nowFn=Date.now]
   */
  constructor({
    sendFn,
    minDelayMs = 3500,
    maxDelayMs = 7500,
    dailyLimit = 500,
    logFile = null,
    onFinished = null,
    stateFile = null,
    isReadyFn = null,
    reconnectWaitMs = DEFAULT_RECONNECT_WAIT_MS,
    rateLimitCooldownMs = DEFAULT_RATE_LIMIT_COOLDOWN_MS,
    randomFn = Math.random,
    sleepFn = defaultAbortableSleep,
    nowFn = Date.now,
  }) {
    if (typeof sendFn !== 'function') {
      throw new Error('MessageQueue requires a sendFn function.');
    }
    this.sendFn = sendFn;
    this.minDelayMs = Math.max(0, minDelayMs);
    this.maxDelayMs = Math.max(this.minDelayMs, maxDelayMs);
    this.dailyLimit = Math.max(0, dailyLimit);
    this.logFile = logFile;
    this.onFinished = onFinished;
    this.stateFile = stateFile;
    this.mediaDir = stateFile ? path.join(path.dirname(stateFile), 'queue-media') : null;
    this.isReadyFn = typeof isReadyFn === 'function' ? isReadyFn : null;
    this.reconnectWaitMs = Math.max(50, reconnectWaitMs);
    this.rateLimitCooldownMs = Math.max(100, rateLimitCooldownMs);
    this.randomFn = randomFn;
    this.sleepFn = sleepFn;
    this.nowFn = nowFn;

    this.jobs = new Map();
    this.pendingIds = [];
    this.processing = false;
    this.stopped = false;
    this.logDirReady = false;
    this.manualPaused = false;
    this.pausedGroups = new Map();
    this.pausedReason = null;
    this.circuitOpenUntil = null;

    this.dailyDate = getLocalDateKey(this.nowFn);
    this.dailySent = 0;
    this.lastDelayMs = null;
    this.nextSendAt = null;

    this._mediaRefMap = new WeakMap();
    this._mediaPersistPromises = new Map();
    this._persistQueue = Promise.resolve();
    this._runningPromise = null;
    this._stopController = new AbortController();
    this._waitController = null;
    this._listeners = new Set();
    this._initialized = false;
  }

  /**
   * Subscribe to queue state/job updates (used by SSE live stream).
   * @param {(stats: object) => void} listener
   * @returns {() => void}
   */
  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  _emitUpdate() {
    if (this._listeners.size === 0) return;
    const stats = this.getStats();
    for (const listener of this._listeners) {
      try {
        listener(stats);
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  /**
   * Load persisted daily counter, pending queued jobs, and tail log history from disk.
   */
  async init() {
    if (this._initialized) return;
    this._initialized = true;

    const today = getLocalDateKey(this.nowFn);
    if (this.stateFile) {
      try {
        const raw = await fs.readFile(this.stateFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.dailyDate === today && typeof parsed.dailySent === 'number') {
          this.dailyDate = today;
          this.dailySent = Math.max(0, parsed.dailySent);
        }
        if (parsed?.manualPaused === true) {
          this.manualPaused = true;
          this.pausedReason = MANUAL_PAUSE_REASON;
        }
        for (const pause of Array.isArray(parsed?.pausedGroups) ? parsed.pausedGroups : []) {
          this.pausedGroups.set(pause.id, { by: pause.by ?? null });
        }
        const pendingRows = Array.isArray(parsed?.pendingJobs) ? parsed.pendingJobs : [];
        for (const row of pendingRows) {
          if (!row?.id || this.jobs.has(row.id)) continue;
          const restored = {
            ...row,
            status: 'queued',
            retryCount: Number(row.retryCount || 0),
          };
          this.jobs.set(restored.id, restored);
          this.pendingIds.push(restored.id);
        }
      } catch {
        // Missing or unreadable state file starts cleanly.
      }
    }

    if (this.logFile) {
      try {
        const rawLog = await fs.readFile(this.logFile, 'utf8');
        const lines = rawLog.trim().split(/\r?\n/).filter(Boolean).slice(-150);
        for (const line of lines) {
          try {
            const entry = JSON.parse(line);
            if (!entry?.id || this.jobs.has(entry.id)) continue;
            this.jobs.set(entry.id, {
              id: entry.id,
              batchId: entry.batchId ?? null,
              phone: entry.phone,
              jid: entry.jid,
              message: entry.message || '',
              media: entry.media ?? null,
              metadata: entry.metadata ?? null,
              sentBy: entry.sentBy ?? null,
              source: entry.source ?? null,
              status: entry.status === 'failed' ? 'failed' : 'sent',
              messageId: entry.messageId ?? null,
              error: entry.error ?? null,
              createdAt: entry.createdAt || entry.completedAt,
              sentAt: entry.status === 'sent' ? (entry.completedAt || null) : null,
              failedAt: entry.status === 'failed' ? (entry.completedAt || null) : null,
            });
          } catch {
            // Skip malformed log line.
          }
        }
      } catch {
        // Missing log file is normal on fresh startup.
      }
    }

    this._pruneOldJobsIfNeeded();
    if (this.pendingIds.length > 0 && !this.stopped) {
      this._triggerWorker();
    }
  }

  _persistState() {
    if (!this.stateFile) return Promise.resolve();
    const pendingJobs = [];
    for (const id of this.pendingIds) {
      const job = this.jobs.get(id);
      if (!job || (job.status !== 'queued' && job.status !== 'sending')) continue;
      pendingJobs.push({
        id: job.id,
        batchId: job.batchId,
        phone: job.phone,
        jid: job.jid,
        message: job.message,
        media: job.media ?? null,
        mediaKey: job.mediaKey ?? null,
        metadata: job.metadata ?? null,
        sentBy: job.sentBy ?? null,
        source: job.source ?? null,
        ...(typeof job.minDelayMs === 'number' ? { minDelayMs: job.minDelayMs } : {}),
        ...(typeof job.maxDelayMs === 'number' ? { maxDelayMs: job.maxDelayMs } : {}),
        retryCount: job.retryCount || 0,
        createdAt: job.createdAt,
      });
    }

    const payload = {
      dailyDate: this.dailyDate,
      dailySent: this.dailySent,
      manualPaused: this.manualPaused,
      pausedGroups: [...this.pausedGroups].map(([id, pause]) => ({ id, ...pause })),
      pendingJobs,
      updatedAt: new Date(this.nowFn()).toISOString(),
    };
    const next = this._persistQueue.then(async () => {
      await atomicWriteJson(this.stateFile, payload, 2);
    });
    this._persistQueue = next.catch(() => {});
    return next;
  }

  _ensureMediaPersisted(mediaPayload) {
    if (!this.mediaDir || !mediaPayload) return null;
    let mediaKey = this._mediaRefMap.get(mediaPayload);
    if (!mediaKey) {
      mediaKey = crypto.randomUUID();
      this._mediaRefMap.set(mediaPayload, mediaKey);
      const serialized = {
        kind: mediaPayload.kind,
        fileName: mediaPayload.fileName,
        mimetype: mediaPayload.mimetype,
        sizeBytes: mediaPayload.sizeBytes ?? null,
        ptt: Boolean(mediaPayload.ptt),
        gifPlayback: Boolean(mediaPayload.gifPlayback),
        url: mediaPayload.url || null,
        base64: Buffer.isBuffer(mediaPayload.buffer) ? mediaPayload.buffer.toString('base64') : null,
      };
      const filePath = path.join(this.mediaDir, `${mediaKey}.json`);
      const p = atomicWriteJson(filePath, serialized, 0).catch(() => {});
      this._mediaPersistPromises.set(mediaKey, p);
      p.finally(() => {
        if (this._mediaPersistPromises.get(mediaKey) === p) {
          this._mediaPersistPromises.delete(mediaKey);
        }
      });
    }
    return mediaKey;
  }

  async _hydrateJobMedia(job) {
    if (job._mediaPayload) return job._mediaPayload;
    if (!job.mediaKey || !this.mediaDir) return null;
    const inflight = this._mediaPersistPromises.get(job.mediaKey);
    if (inflight) await inflight;
    const filePath = path.join(this.mediaDir, `${job.mediaKey}.json`);
    const raw = await fs.readFile(filePath, 'utf8');
    const saved = JSON.parse(raw);
    const hydrated = {
      kind: saved.kind,
      fileName: saved.fileName,
      mimetype: saved.mimetype,
      sizeBytes: saved.sizeBytes ?? null,
      ptt: Boolean(saved.ptt),
      gifPlayback: Boolean(saved.gifPlayback),
      url: saved.url || null,
      buffer: saved.base64 ? Buffer.from(saved.base64, 'base64') : null,
    };
    return hydrated;
  }

  async _cleanupMediaFileIfUnused(mediaKey) {
    if (!mediaKey || !this.mediaDir) return;
    const stillInUse = this.pendingIds.some((id) => {
      const pending = this.jobs.get(id);
      return pending && pending.mediaKey === mediaKey && (pending.status === 'queued' || pending.status === 'sending');
    });
    if (stillInUse) return;
    const inflight = this._mediaPersistPromises.get(mediaKey);
    if (inflight) await inflight;
    const filePath = path.join(this.mediaDir, `${mediaKey}.json`);
    await fs.rm(filePath, { force: true }).catch(() => {});
  }

  /**
   * Pause everything until someone resumes it. Survives a reconnect and a restart.
   */
  pause(reason = MANUAL_PAUSE_REASON) {
    this.manualPaused = true;
    this.pausedReason = reason;
    this.nextSendAt = null;
    this._waitController?.abort();
    void this._persistState();
    this._emitUpdate();
    return this.getStats();
  }

  /** Lift a manual pause. */
  resume() {
    this.manualPaused = false;
    this.pausedReason = null;
    void this._persistState();
    return this.wake();
  }

  /** Continue at once when WhatsApp reconnects. A manual pause stays in place. */
  wake() {
    this._waitController?.abort();
    if (!this.stopped && this.pendingIds.length > 0 && !this.processing) {
      this._triggerWorker();
    } else {
      this._emitUpdate();
    }
    return this.getStats();
  }

  /**
   * Delete messages that are still waiting. The one being sent right now is left alone.
   * @param {{ sentBy?: string | null, groupId?: string | null, jobId?: string | null }} [options] Limits what is deleted
   * @returns {Promise<number>} How many were deleted
   */
  async clearQueued({ sentBy = null, groupId = null, jobId = null } = {}) {
    const removed = this.pendingIds
      .map((id) => this.jobs.get(id))
      .filter((job) => job?.status === 'queued'
        && (!sentBy || job.sentBy === sentBy)
        && (!groupId || groupIdOf(job) === groupId)
        && (!jobId || job.id === jobId));
    if (removed.length === 0) return 0;
    const removedIds = new Set(removed.map((job) => job.id));
    this.pendingIds = this.pendingIds.filter((id) => !removedIds.has(id));
    for (const id of removedIds) this.jobs.delete(id);
    this._forgetFinishedPauses();
    this._emitUpdate();
    await this._persistState();
    for (const mediaKey of new Set(removed.map((job) => job.mediaKey))) {
      await this._cleanupMediaFileIfUnused(mediaKey);
    }
    return removed.length;
  }

  /** Forget waiting and finished messages, for example when the WhatsApp account is unlinked. */
  async clearAll() {
    await this.clearQueued();
    for (const [id, job] of this.jobs) {
      if (job.status === 'sent' || job.status === 'failed') this.jobs.delete(id);
    }
    this._emitUpdate();
    await this._persistState();
  }

  _pendingJobs() {
    return this.pendingIds.map((id) => this.jobs.get(id)).filter(Boolean);
  }

  /** The first waiting job whose group is not paused. */
  _nextJob() {
    return this._pendingJobs().find((job) => job.status === 'queued' && !this.pausedGroups.has(groupIdOf(job))) || null;
  }

  _removePending(id) {
    this.pendingIds = this.pendingIds.filter((pendingId) => pendingId !== id);
    this._forgetFinishedPauses();
  }

  _forgetFinishedPauses() {
    if (this.pausedGroups.size === 0) return;
    const active = new Set(this._pendingJobs().map(groupIdOf));
    for (const id of [...this.pausedGroups.keys()]) {
      if (!active.has(id)) this.pausedGroups.delete(id);
    }
  }

  /**
   * Queues with something left to send, in sending order. A queue is one broadcast, bulk request,
   * schedule run or single message.
   * @param {{ sentBy?: string | null }} [options] With `sentBy`, only that user's queues
   */
  listGroups({ sentBy = null } = {}) {
    const groups = new Map();
    const next = this.manualPaused ? null : this._nextJob();
    for (const job of this._pendingJobs()) {
      const id = groupIdOf(job);
      if (sentBy && job.sentBy !== sentBy) continue;
      if (groups.has(id)) {
        const group = groups.get(id);
        if (job.status === 'queued' && job.message) {
          group.message ||= job.message;
          if (job.message !== group.message) group.mixed = true;
        }
        continue;
      }
      const pause = this.pausedGroups.get(id);
      groups.set(id, {
        id,
        sentBy: job.sentBy ?? null,
        source: job.source ?? null,
        createdAt: job.createdAt,
        // The text still to be sent. `mixed` means the waiting messages do not share one text.
        message: job.status === 'queued' ? job.message || '' : '',
        mixed: false,
        media: null,
        total: 0,
        sent: 0,
        failed: 0,
        waiting: 0,
        status: pause ? 'paused' : 'waiting',
        pausedBy: pause?.by ?? null,
      });
    }
    if (groups.size === 0) return [];
    for (const job of this.jobs.values()) {
      const group = groups.get(groupIdOf(job));
      if (!group) continue;
      group.total += 1;
      group.message ||= job.message || '';
      group.media ||= job.media ?? null;
      if (job.status === 'sent') group.sent += 1;
      else if (job.status === 'failed') group.failed += 1;
      else group.waiting += 1;
      if (job.status === 'sending' || job === next) group.status = 'sending';
    }
    return [...groups.values()];
  }

  /** Every tracked message of one queue. */
  listGroupJobs(groupId) {
    return [...this.jobs.values()].filter((job) => groupIdOf(job) === groupId).map((job) => ({ ...job }));
  }

  /**
   * Change the text of messages that are still waiting: one message, or every waiting message of a queue.
   * With several files per recipient only the first one carries the text. A changed text passes through `sign(text, media)`.
   * @param {{ groupId: string, jobId?: string | null, message: string, sign?: Function }} options
   * @returns {Promise<number>} How many messages now have the new text
   */
  async editQueued({ groupId, jobId = null, message, sign = (text) => text }) {
    const waiting = this._pendingJobs().filter((job) => job.status === 'queued' && groupIdOf(job) === groupId);
    let targets;
    if (jobId) {
      targets = waiting.filter((job) => job.id === jobId);
    } else {
      const texts = new Set(waiting.map((job) => job.message).filter(Boolean));
      if (texts.size > 1) throw badRequest('The messages in this queue differ. Edit them one by one.');
      if (texts.size === 1) {
        targets = waiting.filter((job) => job.message);
      } else {
        const seen = new Set();
        targets = waiting.filter((job) => !seen.has(job.jid) && seen.add(job.jid));
      }
    }
    const texts = targets.map((job) => (message === job.message ? message : sign(message, job.media)));
    if (targets.some((job, i) => !texts[i] && !job.media)) throw badRequest('Enter a message.');
    targets.forEach((job, i) => {
      job.message = texts[i];
    });
    if (targets.length > 0) {
      this._emitUpdate();
      await this._persistState();
    }
    return targets.length;
  }

  /**
   * Hold one queue while the others keep sending.
   * @param {string} groupId
   * @param {{ by?: string | null }} [options]
   */
  pauseGroup(groupId, { by = null } = {}) {
    this.pausedGroups.set(groupId, { by });
    this._emitUpdate();
    return this._persistState();
  }

  resumeGroup(groupId) {
    this.pausedGroups.delete(groupId);
    this._triggerWorker();
    this._emitUpdate();
    return this._persistState();
  }

  /** Send one queue before all others. */
  moveGroupFirst(groupId) {
    const isInGroup = (id) => groupIdOf(this.jobs.get(id)) === groupId;
    this.pendingIds = [
      ...this.pendingIds.filter(isInGroup),
      ...this.pendingIds.filter((id) => !isInGroup(id)),
    ];
    this._emitUpdate();
    return this._persistState();
  }

  /**
   * Update queue delay and daily limit at runtime.
   * @param {{ minDelayMs?: number, maxDelayMs?: number, dailyLimit?: number }} updates
   */
  updateSettings({ minDelayMs, maxDelayMs, dailyLimit } = {}) {
    if (minDelayMs !== undefined) {
      this.minDelayMs = Math.max(0, Math.round(minDelayMs));
    }
    if (maxDelayMs !== undefined) {
      this.maxDelayMs = Math.max(this.minDelayMs, Math.round(maxDelayMs));
    } else if (this.maxDelayMs < this.minDelayMs) {
      this.maxDelayMs = this.minDelayMs;
    }
    if (dailyLimit !== undefined) {
      this.dailyLimit = Math.max(0, Math.round(dailyLimit));
    }
    this._emitUpdate();
    return {
      minDelayMs: this.minDelayMs,
      maxDelayMs: this.maxDelayMs,
      minDelaySeconds: Number((this.minDelayMs / 1000).toFixed(2)),
      maxDelaySeconds: Number((this.maxDelayMs / 1000).toFixed(2)),
      dailyLimit: this.dailyLimit,
    };
  }

  _rolloverDailyCounter() {
    const today = getLocalDateKey(this.nowFn);
    if (today !== this.dailyDate) {
      this.dailyDate = today;
      this.dailySent = 0;
    }
  }

  _nextDelayMs(job) {
    const min =
      typeof job?.minDelayMs === 'number' && job.minDelayMs >= 0
        ? job.minDelayMs
        : this.minDelayMs;
    const rawMax =
      typeof job?.maxDelayMs === 'number' && job.maxDelayMs >= 0
        ? job.maxDelayMs
        : typeof job?.minDelayMs === 'number' && job.minDelayMs >= 0
          ? job.minDelayMs
          : this.maxDelayMs;
    const max = Math.max(min, rawMax);

    if (max <= 0) return 0;
    if (max === min) return min;
    return Math.round(min + this.randomFn() * (max - min));
  }

  _pruneOldJobsIfNeeded() {
    while (this.jobs.size > MAX_RETAINED_JOBS) {
      const oldestKey = this.jobs.keys().next().value;
      const oldestJob = this.jobs.get(oldestKey);
      if (oldestJob && (oldestJob.status === 'queued' || oldestJob.status === 'sending')) {
        break;
      }
      this.jobs.delete(oldestKey);
    }
  }

  async _recordFinished(job) {
    try {
      this.onFinished?.({ ...job });
    } catch (err) {
      console.error('[Queue] Finished-job handler failed:', err.message);
    }
    await this._appendLog(job);
  }

  async _appendLog(job) {
    if (!this.logFile) return;
    try {
      if (!this.logDirReady) {
        await fs.mkdir(path.dirname(this.logFile), { recursive: true });
        this.logDirReady = true;
      }
      const line = JSON.stringify({
        id: job.id,
        batchId: job.batchId,
        phone: job.phone,
        jid: job.jid,
        message: (job.message || '').slice(0, 200),
        status: job.status,
        messageId: job.messageId ?? null,
        media: job.media ?? null,
        error: job.error ?? null,
        metadata: job.metadata ?? null,
        sentBy: job.sentBy ?? null,
        source: job.source ?? null,
        createdAt: job.createdAt,
        completedAt: job.sentAt ?? job.failedAt ?? new Date(this.nowFn()).toISOString(),
      });
      await fs.appendFile(this.logFile, `${line}\n`, 'utf8');
    } catch {
      // Never crash the send queue if log writing fails.
    }
  }

  /**
   * Add a single message (text and/or media) to the queue.
   * @param {{ phone: string, jid: string, message: string, batchId?: string | null, metadata?: Record<string, unknown> | null, minDelayMs?: number, maxDelayMs?: number, mediaPayload?: object | null, sentBy?: string | null, source?: string | null }} payload
   */
  enqueue({ phone, jid, message, batchId = null, metadata = null, minDelayMs, maxDelayMs, mediaPayload = null, sentBy = null, source = null }) {
    if (this.stopped) {
      throw new Error('Queue is stopped and cannot accept new messages.');
    }
    const mediaSummary = mediaPayload
      ? {
          kind: mediaPayload.kind,
          fileName: mediaPayload.fileName,
          mimetype: mediaPayload.mimetype,
          sizeBytes: mediaPayload.sizeBytes ?? null,
        }
      : null;

    const mediaKey = mediaPayload ? this._ensureMediaPersisted(mediaPayload) : null;

    const job = {
      id: crypto.randomUUID(),
      batchId,
      phone,
      jid,
      message,
      media: mediaSummary,
      ...(mediaKey ? { mediaKey } : {}),
      metadata,
      sentBy,
      source,
      ...(typeof minDelayMs === 'number' ? { minDelayMs: Math.max(0, Math.round(minDelayMs)) } : {}),
      ...(typeof maxDelayMs === 'number' ? { maxDelayMs: Math.max(0, Math.round(maxDelayMs)) } : {}),
      status: 'queued',
      messageId: null,
      error: null,
      createdAt: new Date(this.nowFn()).toISOString(),
      sentAt: null,
      failedAt: null,
    };
    if (mediaPayload) {
      Object.defineProperty(job, '_mediaPayload', {
        value: mediaPayload,
        writable: true,
        enumerable: false,
        configurable: true,
      });
    }
    this.jobs.set(job.id, job);
    this.pendingIds.push(job.id);
    this._pruneOldJobsIfNeeded();
    void this._persistState();
    this._emitUpdate();
    this._triggerWorker();
    return { ...job };
  }

  /**
   * Add a batch of messages to the queue under a shared batchId.
   * @param {Array<{ phone: string, jid: string, message: string, metadata?: Record<string, unknown> | null, minDelayMs?: number, maxDelayMs?: number, mediaPayload?: object | null }>} items
   * @param {{ sentBy?: string | null, source?: string | null }} [origin] Who queued the batch, and from where
   */
  enqueueBatch(items, { sentBy = null, source = null } = {}) {
    const batchId = crypto.randomUUID();
    const queued = items.map((item) =>
      this.enqueue({
        phone: item.phone,
        jid: item.jid,
        message: item.message,
        batchId,
        metadata: item.metadata ?? null,
        minDelayMs: item.minDelayMs,
        maxDelayMs: item.maxDelayMs,
        mediaPayload: item.mediaPayload ?? null,
        sentBy,
        source,
      })
    );
    return { batchId, count: queued.length, jobs: queued };
  }

  getJob(id) {
    const job = this.jobs.get(id);
    return job ? { ...job } : null;
  }

  listJobs({ status = null, batchId = null, sentBy = null, limit = 50 } = {}) {
    const result = [];
    const values = Array.from(this.jobs.values()).reverse();
    for (const job of values) {
      if (status && job.status !== status) continue;
      if (batchId && job.batchId !== batchId) continue;
      if (sentBy && job.sentBy !== sentBy) continue;
      result.push({ ...job });
      if (result.length >= limit) break;
    }
    return result;
  }

  getStats() {
    this._rolloverDailyCounter();
    const counts = { queued: 0, sending: 0, sent: 0, failed: 0 };
    for (const job of this.jobs.values()) {
      if (counts[job.status] !== undefined) {
        counts[job.status] += 1;
      }
    }
    const now = this.nowFn();
    return {
      ...counts,
      pending: counts.queued + counts.sending,
      totalTracked: this.jobs.size,
      dailyDate: this.dailyDate,
      dailySent: this.dailySent,
      dailyLimit: this.dailyLimit,
      dailyRemaining:
        this.dailyLimit > 0 ? Math.max(0, this.dailyLimit - this.dailySent) : null,
      minDelayMs: this.minDelayMs,
      maxDelayMs: this.maxDelayMs,
      minDelaySeconds: Number((this.minDelayMs / 1000).toFixed(2)),
      maxDelaySeconds: Number((this.maxDelayMs / 1000).toFixed(2)),
      lastDelayMs: this.lastDelayMs,
      manualPaused: Boolean(this.manualPaused),
      pausedReason: this.pausedReason,
      nextSendAt: this.nextSendAt ? new Date(this.nextSendAt).toISOString() : null,
      nextSendInSeconds: this.nextSendAt
        ? Math.max(0, Number(((this.nextSendAt - now) / 1000).toFixed(1)))
        : 0,
    };
  }

  _triggerWorker() {
    if (this.processing || this.stopped) return;
    this.processing = true;
    queueMicrotask(() => {
      const run = this._processLoop().catch(() => {
        this.processing = false;
      });
      this._runningPromise = run;
    });
  }

  async _waitInterruptibly(ms) {
    this._waitController = new AbortController();
    const onStop = () => this._waitController?.abort();
    this._stopController.signal.addEventListener('abort', onStop, { once: true });
    try {
      await this.sleepFn(ms, this._waitController.signal);
    } finally {
      this._stopController.signal.removeEventListener('abort', onStop);
      this._waitController = null;
    }
  }

  async _processLoop() {
    try {
      while (!this.stopped && this._nextJob()) {
        if (this.manualPaused) {
          this.pausedReason = this.pausedReason || MANUAL_PAUSE_REASON;
          this._emitUpdate();
          while (!this.stopped && this.manualPaused) {
            await this._waitInterruptibly(this.reconnectWaitMs);
          }
          if (this.stopped) break;
          this.pausedReason = null;
          this._emitUpdate();
          continue;
        }

        if (this.isReadyFn && !this.isReadyFn()) {
          this.pausedReason = 'WhatsApp disconnected — paused safely until reconnected';
          this._emitUpdate();
          while (!this.stopped && !this.isReadyFn()) {
            await this._waitInterruptibly(this.reconnectWaitMs);
          }
          if (this.stopped) break;
          this.pausedReason = null;
          this._emitUpdate();
          continue;
        }

        const job = this._nextJob();
        if (!job) break;

        this._rolloverDailyCounter();
        if (this.dailyLimit > 0 && this.dailySent >= this.dailyLimit) {
          this._removePending(job.id);
          job.status = 'failed';
          job.error = `Daily limit of ${this.dailyLimit} messages reached.`;
          job.failedAt = new Date(this.nowFn()).toISOString();
          await this._recordFinished(job);
          await this._cleanupMediaFileIfUnused(job.mediaKey);
          void this._persistState();
          this._emitUpdate();
          continue;
        }

        job.status = 'sending';
        this._emitUpdate();

        let requeuedForRetry = false;
        try {
          const mediaPayload = await this._hydrateJobMedia(job);
          const sendTarget = mediaPayload && !job._mediaPayload
            ? { ...job, _mediaPayload: mediaPayload }
            : job;
          const result = await this.sendFn(sendTarget);
          this._removePending(job.id);
          this._rolloverDailyCounter();
          this.dailySent += 1;
          job.status = 'sent';
          job.messageId = result?.messageId ?? null;
          job.sentAt = new Date(this.nowFn()).toISOString();
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const disconnectedDuringSend =
            (this.isReadyFn && !this.isReadyFn())
            || /WhatsApp is not connected/i.test(msg);

          if (disconnectedDuringSend && !this.stopped) {
            // Leave the job in the queue so it sends safely once WhatsApp reconnects.
            job.status = 'queued';
            job.error = 'Waiting for WhatsApp reconnection...';
            this.pausedReason = 'WhatsApp disconnected — paused safely until reconnected';
            this._emitUpdate();
            continue;
          }

          if (isRateLimitError(err) && !this.stopped && (job.retryCount || 0) < 1) {
            job.retryCount = (job.retryCount || 0) + 1;
            job.status = 'queued';
            job.error = 'Rate limit (429) detected — cooling down before retry...';
            this.pausedReason = 'WhatsApp rate limit cooldown — pausing before retry';
            this.circuitOpenUntil = this.nowFn() + this.rateLimitCooldownMs;
            this.nextSendAt = this.circuitOpenUntil;
            requeuedForRetry = true;
            void this._persistState();
            this._emitUpdate();
            try {
              await this._waitInterruptibly(this.rateLimitCooldownMs);
            } finally {
              this.nextSendAt = null;
              this.circuitOpenUntil = null;
              this.pausedReason = null;
            }
            this._emitUpdate();
            continue;
          }

          this._removePending(job.id);
          job.status = 'failed';
          job.error = msg;
          job.failedAt = new Date(this.nowFn()).toISOString();
        } finally {
          if (!requeuedForRetry && job.status !== 'queued') {
            if (job._mediaPayload) {
              job._mediaPayload = null;
            }
          }
        }

        await this._recordFinished(job);
        await this._cleanupMediaFileIfUnused(job.mediaKey);
        await this._persistState();
        this._emitUpdate();

        const nextJob = this._nextJob();
        if (!this.stopped && nextJob) {
          const delayMs = this._nextDelayMs(nextJob);
          if (delayMs > 0) {
            this.lastDelayMs = delayMs;
            this.nextSendAt = this.nowFn() + delayMs;
            this._emitUpdate();
            try {
              await this._waitInterruptibly(delayMs);
            } finally {
              this.nextSendAt = null;
            }
          }
        }
      }
    } finally {
      this.nextSendAt = null;
      this.pausedReason = null;
      this.processing = false;
      this._emitUpdate();
    }
  }

  stop() {
    this.stopped = true;
    this.nextSendAt = null;
    this.pausedReason = null;
    this._stopController.abort();
    this._waitController?.abort();
  }

  async drain() {
    this.stop();
    if (this._runningPromise) {
      await this._runningPromise.catch(() => {});
    }
    await this._persistQueue.catch(() => {});
  }
}
