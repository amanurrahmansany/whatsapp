import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { atomicWriteJson } from './atomic-fs.js';

function localDateKey(nowMs = Date.now()) {
  const dt = new Date(nowMs);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function randomIntBetween(min, max) {
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min + 1));
}

/**
 * Anti-ban sequential runner for adding WhatsApp group members one at a time
 * with random jitter delays, periodic cooldown pauses, daily quotas, and
 * automatic stop on WhatsApp rate limits (`429`) or non-admin groups (`401`).
 */
export class MemberAddQueue {
  /**
   * @param {object} options
   * @param {object} options.gateway
   * @param {string} [options.logFile]
   * @param {number} [options.minDelayMs=15000]
   * @param {number} [options.maxDelayMs=30000]
   * @param {number} [options.dailyLimit=250]
   * @param {number} [options.cooldownEvery=5]
   * @param {number} [options.cooldownMs=45000]
   * @param {(ms: number, signal?: AbortSignal) => Promise<void>} [options.sleepFn]
   * @param {() => number} [options.nowFn=Date.now]
   */
  constructor({
    gateway,
    logFile = '',
    minDelayMs = 15_000,
    maxDelayMs = 30_000,
    dailyLimit = 250,
    cooldownEvery = 5,
    cooldownMs = 45_000,
    sleepFn,
    nowFn = Date.now,
  }) {
    this.gateway = gateway;
    this.logFile = logFile;
    this.minDelayMs = Math.max(0, minDelayMs);
    this.maxDelayMs = Math.max(this.minDelayMs, maxDelayMs);
    this.dailyLimit = Math.max(0, dailyLimit);
    this.cooldownEvery = Math.max(0, cooldownEvery);
    this.cooldownMs = Math.max(0, cooldownMs);
    this.nowFn = nowFn;
    this.sleepFn = sleepFn || ((ms, signal) => new Promise((resolve) => {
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
    }));

    this.dailyDate = localDateKey(this.nowFn());
    this.dailyCount = 0;
    this._loadedDaily = false;
    this.currentBatch = null;
    this.lastCompletedBatch = null;
    this._savedCheckpoint = null;
    this._abortController = null;
    this._runningPromise = null;
    this._persistQueue = Promise.resolve();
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

  async _ensureDailyLoaded() {
    const today = localDateKey(this.nowFn());
    if (!this._loadedDaily && this.logFile) {
      try {
        const raw = await fs.readFile(this.logFile, 'utf8');
        const parsed = JSON.parse(raw);
        if (parsed && parsed.date === today && typeof parsed.count === 'number') {
          this.dailyDate = today;
          this.dailyCount = Math.max(0, parsed.count);
        }
        if (parsed?.checkpoint && typeof parsed.checkpoint === 'object') {
          this._savedCheckpoint = parsed.checkpoint;
          if (!this.lastCompletedBatch && parsed.checkpoint.summary) {
            this.lastCompletedBatch = {
              ...parsed.checkpoint.summary,
              remainingGroupCount: Array.isArray(parsed.checkpoint.remainingGroups)
                ? parsed.checkpoint.remainingGroups.length
                : 0,
              canResume: Boolean(
                Array.isArray(parsed.checkpoint.remainingGroups)
                && parsed.checkpoint.remainingGroups.length > 0
                && ['stopped', 'daily_limit', 'rate_limited'].includes(parsed.checkpoint.summary.status),
              ),
            };
          }
        }
      } catch {
        // Missing or unreadable counter file starts cleanly at 0.
      }
      this._loadedDaily = true;
    }
    if (this.dailyDate !== today) {
      this.dailyDate = today;
      this.dailyCount = 0;
    }
  }

  _persistDaily(checkpointOverride = undefined) {
    if (checkpointOverride !== undefined) {
      this._savedCheckpoint = checkpointOverride;
    }
    if (!this.logFile) return Promise.resolve();
    const payload = {
      date: this.dailyDate,
      count: this.dailyCount,
      ...(this._savedCheckpoint ? { checkpoint: this._savedCheckpoint } : {}),
      updatedAt: new Date(this.nowFn()).toISOString(),
    };
    const run = async () => {
      await atomicWriteJson(this.logFile, payload, 2);
    };
    this._persistQueue = this._persistQueue.then(run, run);
    return this._persistQueue;
  }

  _buildCheckpointFromBatch(batch, remainingGroups, resumeParams) {
    if (!Array.isArray(remainingGroups) || remainingGroups.length === 0) {
      return null;
    }
    return {
      remainingGroups: remainingGroups.map((g) => ({ jid: g.jid, subject: g.subject || g.jid })),
      participants: resumeParams.participants,
      settings: resumeParams.settings,
      summary: {
        id: batch.id,
        status: batch.status,
        startedAt: batch.startedAt,
        finishedAt: batch.finishedAt || new Date(this.nowFn()).toISOString(),
        totalOperations: batch.totalOperations,
        processedOperations: batch.processedOperations,
        addedCount: batch.addedCount,
        alreadyCount: batch.alreadyCount,
        invitedCount: batch.invitedCount,
        failedCount: batch.failedCount,
        skippedCount: batch.skippedCount,
        lastError: batch.lastError,
        privacy403Phones: batch.privacy403Phones,
      },
    };
  }

  _sanitizeBatch(batch) {
    if (!batch) return null;
    const nowMs = this.nowFn();
    const nextSendInSeconds = batch.nextActionAt && batch.nextActionAt > nowMs
      ? Math.ceil((batch.nextActionAt - nowMs) / 1000)
      : 0;
    const remainingGroupCount = Array.isArray(batch.remainingGroups)
      ? batch.remainingGroups.length
      : (batch.remainingGroupCount || 0);
    const canResume = Boolean(
      remainingGroupCount > 0
      && ['stopped', 'daily_limit', 'rate_limited'].includes(batch.status),
    );
    const { remainingGroups: _omit, ...rest } = batch;
    return {
      ...rest,
      remainingGroupCount,
      canResume,
      nextActionInSeconds: nextSendInSeconds,
    };
  }

  updateSettings({ minDelayMs, maxDelayMs, dailyLimit, cooldownEvery, cooldownMs } = {}) {
    if (typeof minDelayMs === 'number' && Number.isFinite(minDelayMs) && minDelayMs >= 0) {
      this.minDelayMs = Math.round(minDelayMs);
    }
    if (typeof maxDelayMs === 'number' && Number.isFinite(maxDelayMs) && maxDelayMs >= 0) {
      this.maxDelayMs = Math.round(maxDelayMs);
    }
    if (this.maxDelayMs < this.minDelayMs) {
      this.maxDelayMs = this.minDelayMs;
    }
    if (typeof dailyLimit === 'number' && Number.isFinite(dailyLimit) && dailyLimit >= 0) {
      this.dailyLimit = Math.round(dailyLimit);
    }
    if (typeof cooldownEvery === 'number' && Number.isFinite(cooldownEvery) && cooldownEvery >= 0) {
      this.cooldownEvery = Math.round(cooldownEvery);
    }
    if (typeof cooldownMs === 'number' && Number.isFinite(cooldownMs) && cooldownMs >= 0) {
      this.cooldownMs = Math.round(cooldownMs);
    }
    return {
      minDelayMs: this.minDelayMs,
      maxDelayMs: this.maxDelayMs,
      minDelaySeconds: Number((this.minDelayMs / 1000).toFixed(1)),
      maxDelaySeconds: Number((this.maxDelayMs / 1000).toFixed(1)),
      dailyLimit: this.dailyLimit,
      cooldownEvery: this.cooldownEvery,
      cooldownMs: this.cooldownMs,
      cooldownSeconds: Number((this.cooldownMs / 1000).toFixed(1)),
    };
  }

  async getStatus() {
    await this._ensureDailyLoaded();
    const remaining = this.dailyLimit > 0 ? Math.max(0, this.dailyLimit - this.dailyCount) : null;
    return {
      dailyDate: this.dailyDate,
      dailyAddCount: this.dailyCount,
      dailyAddLimit: this.dailyLimit,
      dailyAddRemaining: remaining,
      minDelaySeconds: Number((this.minDelayMs / 1000).toFixed(1)),
      maxDelaySeconds: Number((this.maxDelayMs / 1000).toFixed(1)),
      cooldownEvery: this.cooldownEvery,
      cooldownSeconds: Number((this.cooldownMs / 1000).toFixed(1)),
      running: Boolean(this.currentBatch && this.currentBatch.status === 'running'),
      activeBatch: this._sanitizeBatch(this.currentBatch || this.lastCompletedBatch),
    };
  }

  async startBatch({
    groups,
    participants,
    minDelayMs,
    maxDelayMs,
    cooldownEvery,
    cooldownMs,
    sendInviteOn403 = false,
  }) {
    if (this.currentBatch && this.currentBatch.status === 'running') {
      const err = new Error('A group member-add batch is already running. Wait or stop it first.');
      err.statusCode = 409;
      throw err;
    }

    await this._ensureDailyLoaded();
    if (this.dailyLimit > 0 && this.dailyCount >= this.dailyLimit) {
      const err = new Error(
        `Daily safe group-add limit (${this.dailyLimit}/day) reached. Raise the daily limit in Safe Add settings or try again tomorrow.`,
      );
      err.statusCode = 429;
      throw err;
    }

    const effMin = typeof minDelayMs === 'number' ? Math.max(0, minDelayMs) : this.minDelayMs;
    const effMax = typeof maxDelayMs === 'number' ? Math.max(effMin, maxDelayMs) : Math.max(effMin, this.maxDelayMs);
    const effCooldownEvery = typeof cooldownEvery === 'number' ? Math.max(0, Math.round(cooldownEvery)) : this.cooldownEvery;
    const effCooldownMs = typeof cooldownMs === 'number' ? Math.max(0, Math.round(cooldownMs)) : this.cooldownMs;

    const batch = {
      id: crypto.randomUUID(),
      status: 'running',
      startedAt: new Date(this.nowFn()).toISOString(),
      finishedAt: null,
      stopRequested: false,
      sendInviteOn403: Boolean(sendInviteOn403),
      minDelayMs: effMin,
      maxDelayMs: effMax,
      cooldownEvery: effCooldownEvery,
      cooldownMs: effCooldownMs,
      totalOperations: groups.length * participants.length,
      processedOperations: 0,
      addedCount: 0,
      alreadyCount: 0,
      invitedCount: 0,
      failedCount: 0,
      skippedCount: 0,
      currentGroupName: groups[0]?.subject || groups[0]?.jid || '',
      currentPhone: participants[0]?.split('@')[0] || '',
      nextActionAt: null,
      inCooldown: false,
      lastError: null,
      privacy403Phones: [],
      remainingGroups: groups.map((g) => ({ jid: g.jid, subject: g.subject || g.jid })),
      groups: groups.map((g) => ({
        groupId: g.jid,
        subject: g.subject || g.jid,
        addedCount: 0,
        alreadyInGroupCount: 0,
        invitedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        members: [],
      })),
    };

    const resumeParams = {
      participants: [...participants],
      settings: {
        minDelayMs: effMin,
        maxDelayMs: effMax,
        cooldownEvery: effCooldownEvery,
        cooldownMs: effCooldownMs,
        sendInviteOn403: Boolean(sendInviteOn403),
      },
    };

    this.currentBatch = batch;
    this._abortController = new AbortController();
    this._emitUpdate();
    this._runningPromise = this._executeBatch(batch, groups, participants, this._abortController.signal, resumeParams)
      .catch((err) => {
        batch.status = 'failed';
        batch.lastError = err instanceof Error ? err.message : String(err);
      })
      .finally(async () => {
        batch.finishedAt = batch.finishedAt || new Date(this.nowFn()).toISOString();
        batch.nextActionAt = null;
        batch.inCooldown = false;
        const cp = this._buildCheckpointFromBatch(batch, batch.remainingGroups, resumeParams);
        await this._persistDaily(cp);
        this.lastCompletedBatch = batch;
        this.currentBatch = null;
        this._abortController = null;
        this._emitUpdate();
      });

    return this._sanitizeBatch(batch);
  }

  /**
   * Resume an interrupted, daily-limited, or rate-limited member-add batch
   * starting from its remaining uncompleted groups.
   */
  async resumeLastBatch() {
    await this._ensureDailyLoaded();
    if (this.currentBatch && this.currentBatch.status === 'running') {
      const err = new Error('A group member-add batch is already running.');
      err.statusCode = 409;
      throw err;
    }
    const cp = this._savedCheckpoint;
    if (!cp || !Array.isArray(cp.remainingGroups) || cp.remainingGroups.length === 0) {
      const err = new Error('No interrupted member-add batch with remaining groups to resume.');
      err.statusCode = 400;
      throw err;
    }
    return this.startBatch({
      groups: cp.remainingGroups,
      participants: cp.participants,
      ...(cp.settings || {}),
    });
  }

  /**
   * Execute a member-add batch synchronously through the shared queue quota & cooldown engine.
   */
  async runSyncBatch(options) {
    await this.startBatch(options);
    if (this._runningPromise) {
      await this._runningPromise;
    }
    const batch = this.lastCompletedBatch;
    if (batch?.status === 'daily_limit' && batch.processedOperations === 0) {
      const err = new Error(batch.lastError || 'Daily limit reached.');
      err.statusCode = 429;
      throw err;
    }
    return (batch?.groups || []).map((g) => ({
      ...g,
      rateLimited: batch?.status === 'rate_limited',
    }));
  }

  stopCurrentBatch() {
    if (!this.currentBatch || this.currentBatch.status !== 'running') {
      return false;
    }
    this.currentBatch.stopRequested = true;
    this.currentBatch.lastError = 'Stopped by user safely.';
    this._abortController?.abort();
    return true;
  }

  async stop() {
    this.stopCurrentBatch();
    if (this._runningPromise) {
      await this._runningPromise.catch(() => {});
    }
    await this._persistQueue.catch(() => {});
  }

  async _executeOneTarget(groupJid, groupSubject, participantJid, sendInviteOn403) {
    if (typeof this.gateway.addSingleGroupMember === 'function') {
      return this.gateway.addSingleGroupMember(groupJid, participantJid, {
        groupSubject,
        sendInviteOn403,
      });
    }
    const res = await this.gateway.addGroupMembers(groupJid, [participantJid]);
    const member = Array.isArray(res?.members) && res.members[0]
      ? res.members[0]
      : { jid: participantJid, phone: participantJid.split('@')[0], status: '200', ok: true, message: 'Added' };
    return {
      ...member,
      waActionSent: member.status !== '409' && member.status !== '404' && member.status !== '401',
    };
  }

  _recordMemberResult(batch, groupReport, res) {
    groupReport.members.push(res);
    batch.processedOperations += 1;

    if (res.status === '200') {
      groupReport.addedCount += 1;
      batch.addedCount += 1;
    } else if (res.status === '409') {
      groupReport.alreadyInGroupCount += 1;
      batch.alreadyCount += 1;
      batch.skippedCount += 1;
    } else if (res.status === '403-invited') {
      groupReport.invitedCount += 1;
      batch.invitedCount += 1;
    } else if (res.skipped) {
      groupReport.skippedCount += 1;
      batch.skippedCount += 1;
    } else {
      groupReport.failedCount += 1;
      batch.failedCount += 1;
    }

    if (res.status === '403' && res.phone && !batch.privacy403Phones.includes(res.phone)) {
      batch.privacy403Phones.push(res.phone);
    }
  }

  async _executeBatch(batch, groups, participants, signal, resumeParams) {
    let waActionsSinceCooldown = 0;

    outer:
    for (let gIdx = 0; gIdx < groups.length; gIdx += 1) {
      const grp = groups[gIdx];
      const groupReport = batch.groups[gIdx];

      for (let pIdx = 0; pIdx < participants.length; pIdx += 1) {
        if (batch.stopRequested || signal.aborted) {
          batch.status = 'stopped';
          break outer;
        }

        await this._ensureDailyLoaded();
        if (this.dailyLimit > 0 && this.dailyCount >= this.dailyLimit) {
          batch.status = 'daily_limit';
          batch.lastError = `Daily safe add limit (${this.dailyLimit}/day) reached — stopped to prevent WhatsApp ban.`;
          break outer;
        }

        if (!this.gateway.isConnected()) {
          batch.status = 'stopped';
          batch.lastError = 'WhatsApp disconnected — paused safely.';
          break outer;
        }

        const pJid = participants[pIdx];
        batch.currentGroupName = grp.subject || grp.jid;
        batch.currentPhone = pJid.split('@')[0];
        this._emitUpdate();

        let res;
        try {
          res = await this._executeOneTarget(grp.jid, grp.subject || grp.jid, pJid, batch.sendInviteOn403);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          if (!this.gateway.isConnected()) {
            batch.status = 'stopped';
            batch.lastError = `WhatsApp disconnected (${msg}) — paused safely.`;
            break outer;
          }
          res = {
            jid: pJid,
            phone: pJid.split('@')[0],
            status: '500',
            ok: false,
            waActionSent: true,
            message: msg,
          };
        }

        this._recordMemberResult(batch, groupReport, res);

        if (res.waActionSent) {
          this.dailyCount += 1;
          waActionsSinceCooldown += 1;
        }

        if (res.rateLimited || res.status === '429') {
          batch.status = 'rate_limited';
          batch.lastError = 'WhatsApp rate limit (429) detected — stopped automatically to prevent ban.';
          break outer;
        }

        if (res.groupDenied || res.status === '401') {
          for (let rem = pIdx + 1; rem < participants.length; rem += 1) {
            const skipJid = participants[rem];
            this._recordMemberResult(batch, groupReport, {
              jid: skipJid,
              phone: skipJid.split('@')[0],
              status: '401',
              ok: false,
              skipped: true,
              waActionSent: false,
              message: 'Skipped (not group admin)',
            });
          }
          batch.remainingGroups = groups.slice(gIdx + 1).map((g) => ({ jid: g.jid, subject: g.subject || g.jid }));
          break;
        }

        if (pIdx + 1 === participants.length) {
          batch.remainingGroups = groups.slice(gIdx + 1).map((g) => ({ jid: g.jid, subject: g.subject || g.jid }));
        }

        const hasMore = gIdx + 1 < groups.length || pIdx + 1 < participants.length;
        if (hasMore && res.waActionSent && batch.maxDelayMs > 0 && !batch.stopRequested) {
          let waitMs = randomIntBetween(batch.minDelayMs, batch.maxDelayMs);
          if (batch.cooldownEvery > 0 && waActionsSinceCooldown >= batch.cooldownEvery && batch.cooldownMs > 0) {
            waActionsSinceCooldown = 0;
            waitMs += batch.cooldownMs;
            batch.inCooldown = true;
          } else {
            batch.inCooldown = false;
          }
          if (waitMs > 0) {
            batch.nextActionAt = this.nowFn() + waitMs;
            if (resumeParams) {
              const cp = this._buildCheckpointFromBatch(batch, batch.remainingGroups, resumeParams);
              await this._persistDaily(cp);
            } else {
              await this._persistDaily();
            }
            this._emitUpdate();
            await this.sleepFn(waitMs, signal);
            batch.nextActionAt = null;
            batch.inCooldown = false;
          }
        }
      }

      batch.remainingGroups = groups.slice(gIdx + 1).map((g) => ({ jid: g.jid, subject: g.subject || g.jid }));
      if (batch.maxDelayMs === 0 && (gIdx + 1) % 25 === 0) {
        const cp = resumeParams ? this._buildCheckpointFromBatch(batch, batch.remainingGroups, resumeParams) : undefined;
        await this._persistDaily(cp);
      }
      this._emitUpdate();
    }

    if (batch.status === 'running') {
      batch.status = batch.stopRequested ? 'stopped' : 'completed';
    }
    if (batch.status === 'completed') {
      batch.remainingGroups = [];
    }
    batch.finishedAt = new Date(this.nowFn()).toISOString();
  }
}
