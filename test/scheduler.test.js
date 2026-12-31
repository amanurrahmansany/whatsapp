import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MessageQueue } from '../src/queue.js';
import { computeNextOccurrence, MessageScheduler } from '../src/scheduler.js';

function createTestQueue(sentLog) {
  return new MessageQueue({
    sendFn: async (job) => {
      sentLog.push({
        jid: job.jid,
        message: job.message,
        hasMedia: Boolean(job._mediaPayload),
        mediaKind: job._mediaPayload?.kind || null,
        metadata: job.metadata,
      });
      return { messageId: `mock-${sentLog.length}` };
    },
    minDelayMs: 0,
    maxDelayMs: 0,
    dailyLimit: 100,
    sleepFn: async () => {},
  });
}

test('computeNextOccurrence advances daily, weekly, and monthly strictly past nowMs', () => {
  const base = '2026-12-01T10:00:00.000Z';
  const justAfterBase = Date.parse('2026-12-01T10:05:00.000Z');

  assert.equal(
    computeNextOccurrence(base, 'daily', justAfterBase),
    '2026-12-02T10:00:00.000Z',
  );
  assert.equal(
    computeNextOccurrence(base, 'weekly', justAfterBase),
    '2026-12-08T10:00:00.000Z',
  );
  assert.equal(
    computeNextOccurrence(base, 'monthly', justAfterBase),
    '2027-01-01T10:00:00.000Z',
  );

  // Skips multi-day downtime without firing catch-up bursts
  const afterDowntime = Date.parse('2026-12-05T12:00:00.000Z');
  assert.equal(
    computeNextOccurrence(base, 'daily', afterDowntime),
    '2026-12-06T10:00:00.000Z',
  );

  // Preserves 31st anchor day across short February without drifting permanently to 3rd
  const jan31Local = new Date(2026, 0, 31, 10, 0, 0, 0);
  const febIso = computeNextOccurrence(jan31Local.toISOString(), 'monthly', jan31Local.getTime() + 1000, 31);
  assert.equal(new Date(febIso).getMonth(), 1);
  assert.equal(new Date(febIso).getDate(), 28);
  const marIso = computeNextOccurrence(febIso, 'monthly', Date.parse(febIso) + 1000, 31);
  assert.equal(new Date(marIso).getMonth(), 2);
  assert.equal(new Date(marIso).getDate(), 31);
});

test('MessageScheduler persists, waits when disconnected, runs due once+media schedules, and cleans up', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sched-test-'));
  const schedulesFile = path.join(tmpDir, 'schedules.json');
  const sentLog = [];
  const queue = createTestQueue(sentLog);

  let nowMs = Date.parse('2026-12-01T09:00:00.000Z');
  let ready = false;

  try {
    const scheduler = new MessageScheduler({
      schedulesFile,
      queue,
      isReadyFn: () => ready,
      nowFn: () => nowMs,
      tickIntervalMs: 60_000,
    });

    const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';
    const created = await scheduler.create({
      targetType: 'groups',
      targets: [
        { phone: '120363012345678901', jid: '120363012345678901@g.us', label: 'OneSky Zone A' },
        { phone: '120363012345678902', jid: '120363012345678902@g.us', label: 'OneSky Zone B' },
      ],
      message: 'Kal notice',
      rawMedia: [
        { type: 'image', fileName: 'notice.png', mimetype: 'image/png', base64: tinyPngBase64 },
      ],
      mediaSummary: [
        { kind: 'image', fileName: 'notice.png', mimetype: 'image/png', sizeBytes: 68 },
      ],
      scheduledAt: '2026-12-01T10:00:00.000Z',
      repeat: 'once',
    });

    // Reload from a fresh scheduler instance to verify persistence
    const schedulerReloaded = new MessageScheduler({
      schedulesFile,
      queue,
      isReadyFn: () => ready,
      nowFn: () => nowMs,
    });
    const listBefore = await schedulerReloaded.list();
    assert.equal(listBefore.length, 1);
    assert.equal(listBefore[0].id, created.id);
    assert.equal(listBefore[0].status, 'pending');
    assert.equal(listBefore[0].mediaSummary[0].fileName, 'notice.png');

    // Verify media file exists on disk separately from schedules.json
    const mediaPath = path.join(tmpDir, 'schedule-media', `${created.id}.json`);
    const mediaStat = await fs.stat(mediaPath);
    assert.ok(mediaStat.isFile());

    // Advance past due time while disconnected -> stays pending with waiting message
    nowMs = Date.parse('2026-12-01T10:01:00.000Z');
    await schedulerReloaded.tick();
    assert.equal(sentLog.length, 0);
    const waitingList = await schedulerReloaded.list();
    assert.equal(waitingList[0].status, 'pending');
    assert.match(waitingList[0].lastError, /Waiting for WhatsApp connection/);

    // Reconnect and tick -> executes batch and cleans up once schedule media file
    ready = true;
    await schedulerReloaded.tick();
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(sentLog.length, 2);
    assert.equal(sentLog[0].jid, '120363012345678901@g.us');
    assert.equal(sentLog[0].hasMedia, true);
    assert.equal(sentLog[0].mediaKind, 'image');
    assert.equal(sentLog[1].jid, '120363012345678902@g.us');

    const afterList = await schedulerReloaded.list();
    assert.equal(afterList[0].status, 'completed');
    assert.equal(afterList[0].runCount, 1);
    assert.equal(afterList[0].lastError, null);
    await assert.rejects(() => fs.stat(mediaPath));
  } finally {
    queue.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MessageScheduler recurring schedules reschedule forward, triggerNow executes early, and remove cleans up', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sched-rec-'));
  const schedulesFile = path.join(tmpDir, 'schedules.json');
  const sentLog = [];
  const queue = createTestQueue(sentLog);
  const nowMs = Date.parse('2026-12-01T10:05:00.000Z');
  let ready = true;

  try {
    const scheduler = new MessageScheduler({
      schedulesFile,
      queue,
      isReadyFn: () => ready,
      nowFn: () => nowMs,
    });

    const daily = await scheduler.create({
      targetType: 'single',
      targets: [{ phone: '8801712345678', jid: '8801712345678@s.whatsapp.net', label: '8801712345678' }],
      message: 'Daily billing reminder',
      scheduledAt: '2026-12-01T10:00:00.000Z',
      repeat: 'daily',
    });

    await scheduler.tick();
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(sentLog.length, 1);

    let list = await scheduler.list();
    assert.equal(list[0].status, 'pending');
    assert.equal(list[0].runCount, 1);
    assert.equal(list[0].scheduledAt, '2026-12-02T10:00:00.000Z');

    // Trigger manually before next day
    const triggered = await scheduler.triggerNow(daily.id);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(triggered.count, 1);
    assert.equal(sentLog.length, 2);

    list = await scheduler.list();
    assert.equal(list[0].runCount, 2);
    assert.equal(list[0].scheduledAt, '2026-12-03T10:00:00.000Z');

    // Disconnected triggerNow fails cleanly
    ready = false;
    await assert.rejects(() => scheduler.triggerNow(daily.id), /not connected/);

    const removed = await scheduler.remove(daily.id);
    assert.equal(removed, true);
    assert.equal(await scheduler.remove(daily.id), false);
    assert.equal((await scheduler.list()).length, 0);

    // Transient failure in a recurring schedule keeps it pending and advances to next occurrence
    const failingQueue = {
      enqueueBatch() {
        throw new Error('Simulated transient queue error');
      },
    };
    const recurringRecoveryScheduler = new MessageScheduler({
      schedulesFile,
      queue: failingQueue,
      isReadyFn: () => true,
      nowFn: () => nowMs,
    });
    const weekly = await recurringRecoveryScheduler.create({
      targetType: 'single',
      targets: [{ phone: '8801712345678', jid: '8801712345678@s.whatsapp.net', label: '8801712345678' }],
      message: 'Weekly health ping',
      scheduledAt: '2026-12-01T10:00:00.000Z',
      repeat: 'weekly',
    });
    await recurringRecoveryScheduler.tick();
    const afterFailure = (await recurringRecoveryScheduler.list()).find((item) => item.id === weekly.id);
    assert.equal(afterFailure?.status, 'pending');
    assert.match(afterFailure?.lastError || '', /Simulated transient queue error/);
    assert.equal(afterFailure?.scheduledAt, '2026-12-08T10:00:00.000Z');
  } finally {
    queue.stop();
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('MessageScheduler edits unfinished schedules and leaves finished ones alone', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-sched-edit-'));
  let nowMs = new Date(2027, 0, 1, 10).getTime();
  let fail = false;
  const sent = [];
  const scheduler = new MessageScheduler({
    schedulesFile: path.join(tmpDir, 'schedules.json'),
    queue: {
      enqueueBatch: (items) => {
        if (fail) throw new Error('broken');
        sent.push(items[0].message);
        return { batchId: 'b', count: items.length };
      },
    },
    isReadyFn: () => true,
    nowFn: () => nowMs,
  });
  const at = (month, day, hour = 10) => new Date(2027, month, day, hour).toISOString();
  const create = (scheduledAt, repeat) => scheduler.create({
    targetType: 'single', targets: [{ phone: '1', jid: '1' }], message: 'old', scheduledAt, repeat,
  });
  try {
    const once = await create(at(0, 5), 'once');
    await assert.rejects(scheduler.update(once.id, { message: '' }), /Enter a message/);
    await assert.rejects(scheduler.update(once.id, { scheduledAt: at(0, 1, 9) }), /future/);
    await assert.rejects(scheduler.update(once.id, { scheduledAt: 'nope' }), /valid date/);
    await assert.rejects(scheduler.update(once.id, { repeat: 'hourly' }), /repeat/);
    assert.equal(await scheduler.update('missing', { message: 'x' }), null);
    await scheduler.update(once.id, { message: 'new', scheduledAt: at(0, 7) });

    nowMs = new Date(2027, 0, 6).getTime();
    await scheduler.tick();
    assert.deepEqual(sent, [], 'the old time no longer counts');
    fail = true;
    nowMs = new Date(2027, 0, 8).getTime();
    await scheduler.tick();
    assert.equal((await scheduler.list())[0].status, 'failed');
    await assert.rejects(scheduler.update(once.id, { message: 'x' }), /future/, 'a failed one needs a new time');
    fail = false;
    const retried = await scheduler.update(once.id, { scheduledAt: at(0, 9) });
    assert.deepEqual([retried.status, retried.lastError], ['pending', null]);
    nowMs = new Date(2027, 0, 10).getTime();
    await scheduler.tick();
    assert.deepEqual(sent, ['new']);
    await assert.rejects(scheduler.update(once.id, { message: 'x' }), /already been sent/);
    await assert.rejects(scheduler.triggerNow(once.id), /already been sent/);

    // The 31st survives a text edit made while the next run is on 28 February.
    const monthly = await create(at(0, 31), 'monthly');
    nowMs = new Date(2027, 1, 1).getTime();
    await scheduler.tick();
    const edited = await scheduler.update(monthly.id, { message: 'rent' });
    assert.deepEqual([edited.scheduledAt, edited.anchorDay], [at(1, 28), 31]);
    assert.equal((await scheduler.update(monthly.id, { scheduledAt: at(1, 15) })).anchorDay, 15);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
