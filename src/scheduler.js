import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteJson } from './atomic-fs.js';
import { parseMediaListPayload } from './media.js';

const VALID_REPEATS = new Set(['once', 'daily', 'weekly', 'monthly']);

function httpError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode });
}

function advanceOneMonthPreservingAnchor(dt, anchorDay) {
  const hours = dt.getHours();
  const mins = dt.getMinutes();
  const secs = dt.getSeconds();
  const ms = dt.getMilliseconds();
  const targetMonthIndex = dt.getMonth() + 1;
  const targetYear = dt.getFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = targetMonthIndex % 12;
  const daysInTargetMonth = new Date(targetYear, targetMonth + 1, 0).getDate();
  const clampedDay = Math.min(anchorDay, daysInTargetMonth);
  dt.setFullYear(targetYear, targetMonth, clampedDay);
  dt.setHours(hours, mins, secs, ms);
}

/**
 * Advance a scheduled timestamp forward by one repeat interval until it is strictly
 * after `nowMs`, avoiding catch-up bursts after downtime and monthly 31st drift.
 * @param {string} scheduledIso
 * @param {'daily' | 'weekly' | 'monthly'} repeat
 * @param {number} nowMs
 * @param {number | null} [anchorDay=null]
 * @returns {string}
 */
export function computeNextOccurrence(scheduledIso, repeat, nowMs, anchorDay = null) {
  const dt = new Date(scheduledIso);
  if (Number.isNaN(dt.getTime())) {
    throw new Error('Invalid scheduledAt date.');
  }
  const monthAnchor = typeof anchorDay === 'number' && anchorDay >= 1 && anchorDay <= 31
    ? anchorDay
    : dt.getDate();

  const stepOnce = () => {
    if (repeat === 'daily') {
      dt.setDate(dt.getDate() + 1);
    } else if (repeat === 'weekly') {
      dt.setDate(dt.getDate() + 7);
    } else if (repeat === 'monthly') {
      advanceOneMonthPreservingAnchor(dt, monthAnchor);
    }
  };
  stepOnce();
  while (dt.getTime() <= nowMs) {
    stepOnce();
  }
  return dt.toISOString();
}

/**
 * Persistent scheduler that stores upcoming WhatsApp sends (`data/schedules.json`),
 * keeps large media attachments in separate per-schedule files, and enqueues
 * due messages into `MessageQueue` once WhatsApp is connected.
 */
export class MessageScheduler {
  /**
   * @param {object} options
   * @param {string} options.schedulesFile
   * @param {object} options.queue
   * @param {() => boolean} options.isReadyFn
   * @param {() => number} [options.nowFn=Date.now]
   * @param {number} [options.tickIntervalMs=10000]
   */
  constructor({
    schedulesFile,
    queue,
    isReadyFn,
    nowFn = Date.now,
    tickIntervalMs = 10_000,
  }) {
    if (!schedulesFile) {
      throw new Error('MessageScheduler requires a schedulesFile path.');
    }
    this.schedulesFile = schedulesFile;
    this.mediaDir = path.join(path.dirname(schedulesFile), 'schedule-media');
    this.queue = queue;
    this.isReadyFn = isReadyFn;
    this.nowFn = nowFn;
    this.tickIntervalMs = tickIntervalMs;

    this._writeQueue = Promise.resolve();
    this._timer = null;
    this._ticking = false;
    this._cache = null;
    this._listeners = new Set();
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  _emitUpdate() {
    if (this._listeners.size === 0) return;
    for (const listener of this._listeners) {
      try {
        listener();
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  async _readAllRaw() {
    if (Array.isArray(this._cache)) {
      return this._cache.map((item) => ({ ...item }));
    }
    try {
      const raw = await fs.readFile(this.schedulesFile, 'utf8');
      const parsed = JSON.parse(raw);
      const list = Array.isArray(parsed) ? parsed : [];
      this._cache = list;
      return list.map((item) => ({ ...item }));
    } catch {
      this._cache = [];
      return [];
    }
  }

  async _writeAllRaw(schedules) {
    this._cache = schedules.map((item) => ({ ...item }));
    await atomicWriteJson(this.schedulesFile, schedules, 2);
    this._emitUpdate();
  }

  _enqueueIO(fn) {
    const next = this._writeQueue.then(fn, fn);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  async _saveMediaFile(id, rawMediaList) {
    if (!Array.isArray(rawMediaList) || rawMediaList.length === 0) return null;
    const filePath = path.join(this.mediaDir, `${id}.json`);
    await atomicWriteJson(filePath, rawMediaList, 0);
    return filePath;
  }

  async _deleteMediaFile(mediaFile) {
    if (!mediaFile) return;
    await fs.rm(mediaFile, { force: true }).catch(() => {});
  }

  async _loadMediaItems(mediaFile) {
    if (!mediaFile) return [];
    const raw = await fs.readFile(mediaFile, 'utf8');
    const list = JSON.parse(raw);
    return parseMediaListPayload({ attachments: list });
  }

  _sanitizePublic(item) {
    const { mediaFile: _omit, ...rest } = item;
    return rest;
  }

  start() {
    if (this._timer) return;
    this._timer = setInterval(() => {
      this.tick().catch(() => {});
    }, this.tickIntervalMs);
    this._timer.unref?.();
    queueMicrotask(() => {
      this.tick().catch(() => {});
    });
  }

  stop() {
    if (this._timer) {
      clearInterval(this._timer);
      this._timer = null;
    }
  }

  /** Stop, and wait for a run that is under way. */
  async drain() {
    this.stop();
    await this._writeQueue;
  }

  /** With `createdBy`, only that user's schedules. */
  async list({ createdBy = null } = {}) {
    const items = await this._readAllRaw();
    return items
      .filter((item) => !createdBy || item.createdBy === createdBy)
      .map((item) => this._sanitizePublic(item))
      .sort((a, b) => Date.parse(a.scheduledAt) - Date.parse(b.scheduledAt));
  }

  async create({
    targetType,
    targets,
    message = '',
    rawMedia = [],
    mediaSummary = [],
    scheduledAt,
    repeat = 'once',
    minDelayMs,
    maxDelayMs,
    createdBy = null,
  }) {
    if (!VALID_REPEATS.has(repeat)) {
      throw new Error('Field "repeat" must be once, daily, weekly, or monthly.');
    }
    const parsedTime = Date.parse(scheduledAt);
    if (Number.isNaN(parsedTime)) {
      throw new Error('Field "scheduledAt" must be a valid date/time.');
    }
    if (!Array.isArray(targets) || targets.length === 0) {
      throw new Error('At least one target group or phone number is required.');
    }

    const id = crypto.randomUUID();
    const mediaFile = await this._saveMediaFile(id, rawMedia);

    const record = {
      id,
      targetType,
      targets,
      message,
      mediaSummary,
      mediaFile,
      ...(typeof minDelayMs === 'number' ? { minDelayMs } : {}),
      ...(typeof maxDelayMs === 'number' ? { maxDelayMs } : {}),
      repeat,
      scheduledAt: new Date(parsedTime).toISOString(),
      anchorDay: new Date(parsedTime).getDate(),
      status: 'pending',
      runCount: 0,
      lastRunAt: null,
      lastBatchId: null,
      lastError: null,
      createdBy,
      createdAt: new Date(this.nowFn()).toISOString(),
    };

    await this._enqueueIO(async () => {
      const all = await this._readAllRaw();
      all.push(record);
      await this._writeAllRaw(all);
    });

    return this._sanitizePublic(record);
  }

  /**
   * Change the text, time or repeat of a schedule that has not finished. A failed one becomes pending again.
   * A changed text passes through `sign(text, media)` first.
   * @returns {Promise<object | null>} The updated schedule, or null if it does not exist
   */
  async update(id, { message, scheduledAt, repeat, sign = (text) => text }) {
    return this._enqueueIO(async () => {
      const all = await this._readAllRaw();
      const schedule = all.find((x) => x.id === id);
      if (!schedule) return null;
      if (schedule.status === 'completed') throw httpError(409, 'This schedule has already been sent.');

      const nextRepeat = repeat ?? schedule.repeat;
      if (!VALID_REPEATS.has(nextRepeat)) {
        throw httpError(400, 'Field "repeat" must be once, daily, weekly, or monthly.');
      }
      const isNewText = message !== undefined && message !== schedule.message;
      const nextMessage = isNewText ? sign(message, schedule.mediaSummary?.[0]) : schedule.message;
      if (!nextMessage && !schedule.mediaFile) throw httpError(400, 'Enter a message.');

      const previous = new Date(schedule.scheduledAt);
      const next = scheduledAt === undefined ? previous : new Date(scheduledAt);
      if (Number.isNaN(next.getTime())) {
        throw httpError(400, 'Field "scheduledAt" must be a valid date/time.');
      }
      if ((scheduledAt !== undefined || schedule.status === 'failed') && next.getTime() <= this.nowFn()) {
        throw httpError(400, 'Choose a time in the future.');
      }

      // A monthly schedule for the 31st runs on the 28th in February: keep the 31st unless the day was changed.
      const keepsAnchor = schedule.repeat === 'monthly' && nextRepeat === 'monthly' && next.getDate() === previous.getDate();
      if (!keepsAnchor) schedule.anchorDay = next.getDate();
      schedule.message = nextMessage;
      schedule.repeat = nextRepeat;
      schedule.scheduledAt = next.toISOString();
      schedule.status = 'pending';
      schedule.lastError = null;
      await this._writeAllRaw(all);
      return this._sanitizePublic(schedule);
    });
  }

  async remove(id) {
    return this._enqueueIO(async () => {
      const all = await this._readAllRaw();
      const target = all.find((x) => x.id === id);
      if (!target) return false;
      const filtered = all.filter((x) => x.id !== id);
      await this._writeAllRaw(filtered);
      await this._deleteMediaFile(target.mediaFile);
      return true;
    });
  }

  async _executeSchedule(schedule) {
    let mediaItems = [];
    if (schedule.mediaFile) {
      mediaItems = await this._loadMediaItems(schedule.mediaFile);
    }

    const items = [];
    for (const target of schedule.targets) {
      const baseMeta = {
        scheduleId: schedule.id,
        type: schedule.targetType === 'groups' ? 'scheduled_group' : 'scheduled_single',
        label: target.label || target.phone,
      };
      const delayProps = {
        ...(typeof schedule.minDelayMs === 'number' ? { minDelayMs: schedule.minDelayMs } : {}),
        ...(typeof schedule.maxDelayMs === 'number' ? { maxDelayMs: schedule.maxDelayMs } : {}),
      };
      if (mediaItems.length === 0) {
        items.push({
          phone: target.phone,
          jid: target.jid,
          message: schedule.message,
          mediaPayload: null,
          ...delayProps,
          metadata: baseMeta,
        });
      } else {
        for (let i = 0; i < mediaItems.length; i += 1) {
          items.push({
            phone: target.phone,
            jid: target.jid,
            message: i === 0 ? schedule.message : '',
            mediaPayload: mediaItems[i],
            ...delayProps,
            metadata: baseMeta,
          });
        }
      }
    }

    return this.queue.enqueueBatch(items, { sentBy: schedule.createdBy ?? null, source: 'Schedule' });
  }

  async triggerNow(id) {
    if (!this.isReadyFn()) {
      throw new Error('WhatsApp is not connected yet.');
    }
    return this._enqueueIO(async () => {
      const all = await this._readAllRaw();
      const idx = all.findIndex((x) => x.id === id);
      if (idx === -1) return null;

      const schedule = all[idx];
      if (schedule.status === 'completed') throw httpError(409, 'This schedule has already been sent.');
      const batch = await this._executeSchedule(schedule);
      const nowMs = this.nowFn();
      schedule.runCount = (schedule.runCount || 0) + 1;
      schedule.lastRunAt = new Date(nowMs).toISOString();
      schedule.lastBatchId = batch.batchId;
      schedule.lastError = null;
      if (schedule.repeat === 'once') {
        schedule.status = 'completed';
        await this._deleteMediaFile(schedule.mediaFile);
        schedule.mediaFile = null;
      } else {
        schedule.scheduledAt = computeNextOccurrence(
          schedule.scheduledAt,
          schedule.repeat,
          nowMs,
          schedule.anchorDay ?? null,
        );
      }
      await this._writeAllRaw(all);
      return {
        schedule: this._sanitizePublic(schedule),
        batchId: batch.batchId,
        count: batch.count,
      };
    });
  }

  async tick() {
    if (this._ticking) return;
    this._ticking = true;
    try {
      await this._enqueueIO(async () => {
        const all = await this._readAllRaw();
        const nowMs = this.nowFn();
        const dueIndices = [];
        for (let i = 0; i < all.length; i += 1) {
          const item = all[i];
          if (item.status === 'pending' && Date.parse(item.scheduledAt) <= nowMs) {
            dueIndices.push(i);
          }
        }
        if (dueIndices.length === 0) return;

        let changed = false;
        if (!this.isReadyFn()) {
          for (const idx of dueIndices) {
            if (all[idx].lastError !== 'Waiting for WhatsApp connection...') {
              all[idx].lastError = 'Waiting for WhatsApp connection...';
              changed = true;
            }
          }
          if (changed) await this._writeAllRaw(all);
          return;
        }

        for (const idx of dueIndices) {
          const schedule = all[idx];
          try {
            const batch = await this._executeSchedule(schedule);
            schedule.runCount = (schedule.runCount || 0) + 1;
            schedule.lastRunAt = new Date(nowMs).toISOString();
            schedule.lastBatchId = batch.batchId;
            schedule.lastError = null;
            if (schedule.repeat === 'once') {
              schedule.status = 'completed';
              await this._deleteMediaFile(schedule.mediaFile);
              schedule.mediaFile = null;
            } else {
              schedule.scheduledAt = computeNextOccurrence(
                schedule.scheduledAt,
                schedule.repeat,
                nowMs,
                schedule.anchorDay ?? null,
              );
            }
          } catch (err) {
            schedule.lastError = err instanceof Error ? err.message : String(err);
            schedule.lastRunAt = new Date(nowMs).toISOString();
            if (schedule.repeat === 'once') {
              schedule.status = 'failed';
            } else {
              schedule.status = 'pending';
              schedule.scheduledAt = computeNextOccurrence(
                schedule.scheduledAt,
                schedule.repeat,
                nowMs,
                schedule.anchorDay ?? null,
              );
            }
          }
          changed = true;
        }

        if (changed) {
          await this._writeAllRaw(all);
        }
      });
    } finally {
      this._ticking = false;
    }
  }
}
