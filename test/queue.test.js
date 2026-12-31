import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { MessageQueue } from '../src/queue.js';

async function waitFor(predicate, timeoutMs = 2000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await new Promise((r) => setTimeout(r, 10));
  }
  throw new Error('Timed out waiting for condition');
}

test('MessageQueue processes jobs sequentially with anti-ban delay and logs results', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-queue-test-'));
  const logFile = path.join(tmpDir, 'messages.jsonl');

  const sentPhones = [];
  const sleeps = [];

  const queue = new MessageQueue({
    sendFn: async (job) => {
      sentPhones.push(job.phone);
      return { messageId: `msg-${sentPhones.length}` };
    },
    minDelayMs: 1000,
    maxDelayMs: 2000,
    dailyLimit: 10,
    logFile,
    randomFn: () => 0.5,
    sleepFn: async (ms) => {
      sleeps.push(ms);
    },
  });

  const batch = queue.enqueueBatch([
    { phone: '8801711000001', jid: '8801711000001@s.whatsapp.net', message: 'Hi 1' },
    { phone: '8801711000002', jid: '8801711000002@s.whatsapp.net', message: 'Hi 2' },
    { phone: '8801711000003', jid: '8801711000003@s.whatsapp.net', message: 'Hi 3' },
  ]);

  await waitFor(() => queue.getStats().sent === 3);

  assert.deepEqual(sentPhones, ['8801711000001', '8801711000002', '8801711000003']);
  assert.deepEqual(sleeps, [1500, 1500]);
  assert.equal(queue.getStats().dailySent, 3);
  assert.equal(queue.getStats().dailyRemaining, 7);

  const jobs = queue.listJobs({ batchId: batch.batchId });
  assert.equal(jobs.length, 3);
  assert.ok(jobs.every((j) => j.status === 'sent' && j.messageId));

  const logRaw = await fs.readFile(logFile, 'utf8');
  const lines = logRaw.trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(lines.length, 3);
  assert.equal(lines[0].status, 'sent');

  queue.stop();
  await fs.rm(tmpDir, { recursive: true, force: true });
});

test('MessageQueue enforces dailyLimit and isolates failed sends', async () => {
  let calls = 0;
  let now = new Date('2026-11-25T10:00:00Z').getTime();

  const queue = new MessageQueue({
    sendFn: async (job) => {
      calls += 1;
      if (job.phone === '8801700000002') {
        throw new Error('Recipient unavailable');
      }
      return { messageId: `ok-${calls}` };
    },
    minDelayMs: 0,
    maxDelayMs: 0,
    dailyLimit: 2,
    sleepFn: async () => {},
    nowFn: () => now,
  });

  const j1 = queue.enqueue({ phone: '8801700000001', jid: '8801700000001@s.whatsapp.net', message: '1' });
  const j2 = queue.enqueue({ phone: '8801700000002', jid: '8801700000002@s.whatsapp.net', message: '2' });
  const j3 = queue.enqueue({ phone: '8801700000003', jid: '8801700000003@s.whatsapp.net', message: '3' });
  const j4 = queue.enqueue({ phone: '8801700000004', jid: '8801700000004@s.whatsapp.net', message: '4' });

  await waitFor(() => queue.getStats().queued === 0 && queue.getStats().sending === 0);

  assert.equal(queue.getJob(j1.id).status, 'sent');
  assert.equal(queue.getJob(j2.id).status, 'failed');
  assert.match(queue.getJob(j2.id).error, /Recipient unavailable/);
  assert.equal(queue.getJob(j3.id).status, 'sent');
  assert.equal(queue.getJob(j4.id).status, 'failed');
  assert.match(queue.getJob(j4.id).error, /Daily limit/);
  assert.equal(queue.getStats().dailySent, 2);

  // Advance clock to next calendar day -> daily counter resets
  now += 24 * 60 * 60 * 1000;
  const j5 = queue.enqueue({ phone: '8801700000005', jid: '8801700000005@s.whatsapp.net', message: '5' });
  await waitFor(() => queue.getJob(j5.id).status === 'sent');
  assert.equal(queue.getStats().dailySent, 1);

  queue.stop();
});

test('MessageQueue supports runtime delay updates and reports countdown during waits', async () => {
  let releaseSleep;
  let now = 10_000;
  const recordedDelays = [];

  const queue = new MessageQueue({
    sendFn: async () => ({ messageId: 'ok' }),
    minDelayMs: 2000,
    maxDelayMs: 4000,
    dailyLimit: 50,
    randomFn: () => 0.5,
    nowFn: () => now,
    sleepFn: (ms) => {
      recordedDelays.push(ms);
      return new Promise((resolve) => {
        releaseSleep = resolve;
      });
    },
  });

  const updated = queue.updateSettings({ minDelayMs: 6000, maxDelayMs: 8000, dailyLimit: 100 });
  assert.equal(updated.minDelaySeconds, 6);
  assert.equal(updated.maxDelaySeconds, 8);
  assert.equal(updated.dailyLimit, 100);

  queue.enqueue({ phone: '1', jid: '1@g.us', message: 'A' });
  queue.enqueue({ phone: '2', jid: '2@g.us', message: 'B' });

  await waitFor(() => typeof releaseSleep === 'function');
  assert.deepEqual(recordedDelays, [7000]);
  const midStats = queue.getStats();
  assert.equal(midStats.lastDelayMs, 7000);
  assert.equal(midStats.nextSendInSeconds, 7);

  now += 2500;
  assert.equal(queue.getStats().nextSendInSeconds, 4.5);

  releaseSleep();
  await waitFor(() => queue.getStats().sent === 2);
  assert.equal(queue.getStats().nextSendInSeconds, 0);

  queue.stop();
});

test('MessageQueue stores lightweight media summary and clears heavy buffer after sending', async () => {
  let seenBuffer = false;
  const payload = {
    kind: 'document',
    fileName: 'bill.pdf',
    mimetype: 'application/pdf',
    sizeBytes: 9,
    buffer: Buffer.from('%PDF-test'),
  };

  const queue = new MessageQueue({
    sendFn: async (job) => {
      seenBuffer = Buffer.isBuffer(job._mediaPayload?.buffer);
      return { messageId: 'media-1' };
    },
    minDelayMs: 0,
    maxDelayMs: 0,
    sleepFn: async () => {},
  });

  const job = queue.enqueue({
    phone: '8801712345678',
    jid: '8801712345678@s.whatsapp.net',
    message: 'Your bill',
    mediaPayload: payload,
  });

  await waitFor(() => queue.getJob(job.id).status === 'sent');
  assert.equal(seenBuffer, true);
  const doneJob = queue.getJob(job.id);
  assert.deepEqual(doneJob.media, {
    kind: 'document',
    fileName: 'bill.pdf',
    mimetype: 'application/pdf',
    sizeBytes: 9,
  });
  assert.equal('_mediaPayload' in doneJob && Boolean(doneJob._mediaPayload), false);
  queue.stop();
});

test('MessageQueue persists pending jobs + daily count, pauses on disconnect, and recovers on 429', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-q-persist-'));
  const stateFile = path.join(tmpDir, 'message-queue.json');
  const logFile = path.join(tmpDir, 'messages.jsonl');

  try {
    // 1. Seed a disconnected queue so jobs persist safely to disk instead of sending or failing
    let ready = false;
    const q1 = new MessageQueue({
      sendFn: async () => ({ messageId: 'should-not-run' }),
      stateFile,
      logFile,
      isReadyFn: () => ready,
      reconnectWaitMs: 5000,
      minDelayMs: 0,
      maxDelayMs: 0,
      dailyLimit: 10,
    });
    await q1.init();
    q1.enqueue({
      phone: '8801711111111',
      jid: '8801711111111@s.whatsapp.net',
      message: 'Persisted msg',
      mediaPayload: {
        kind: 'document',
        fileName: 'persisted.pdf',
        mimetype: 'application/pdf',
        sizeBytes: 4,
        buffer: Buffer.from('%PDF'),
      },
    });
    await waitFor(() => Boolean(q1.getStats().pausedReason));
    assert.equal(q1.getStats().queued, 1);
    assert.equal(q1.getStats().failed, 0);
    await q1.drain();

    // 2. Restart queue from disk when connected -> reloads pending job + media and hits 429 once before succeeding
    ready = true;
    let attempt = 0;
    const delivered = [];
    const q2 = new MessageQueue({
      sendFn: async (job) => {
        attempt += 1;
        if (attempt === 1) {
          throw Object.assign(new Error('rate-overlimit'), { output: { statusCode: 429 } });
        }
        delivered.push({ jid: job.jid, hasBuf: Buffer.isBuffer(job._mediaPayload?.buffer) });
        return { messageId: `ok-${attempt}` };
      },
      stateFile,
      logFile,
      isReadyFn: () => ready,
      minDelayMs: 0,
      maxDelayMs: 0,
      rateLimitCooldownMs: 25,
      dailyLimit: 10,
    });
    await q2.init();
    await waitFor(() => delivered.length === 1);
    assert.equal(delivered[0].hasBuf, true);
    assert.equal(q2.getStats().dailySent, 1);
    await q2.drain();

    // 3. Third instance restores dailySent and tail delivery log history
    const q3 = new MessageQueue({
      sendFn: async () => ({ messageId: 'ok' }),
      stateFile,
      logFile,
      minDelayMs: 0,
      maxDelayMs: 0,
      dailyLimit: 10,
    });
    await q3.init();
    assert.equal(q3.getStats().dailySent, 1);
    assert.equal(q3.listJobs({ limit: 10 }).length, 1);
    await q3.drain();
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('clearQueued keeps the message being sent, and deleted ones stay gone after a restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-queue-clear-'));
  const stateFile = path.join(dir, 'queue.json');
  const sent = [];
  let finishSend;
  const queue = new MessageQueue({
    sendFn: (job) => new Promise((resolve) => {
      finishSend = () => {
        sent.push(job.message);
        resolve({ messageId: 'x' });
      };
    }),
    minDelayMs: 0,
    maxDelayMs: 0,
    stateFile,
  });
  const mediaPayload = { kind: 'document', fileName: 'a.pdf', mimetype: 'application/pdf', buffer: Buffer.from('x') };
  queue.enqueueBatch(['one', 'two', 'three'].map((message) => ({ phone: '1', jid: '1@s.whatsapp.net', message, mediaPayload })));
  while (!finishSend) await new Promise((resolve) => setTimeout(resolve, 5));

  assert.equal(await queue.clearQueued(), 2);
  assert.equal(await queue.clearQueued(), 0);
  assert.equal((await fs.readdir(path.join(dir, 'queue-media'))).length, 1, 'the message being sent still needs its file');
  const saved = JSON.parse(await fs.readFile(stateFile, 'utf8'));
  assert.deepEqual(saved.pendingJobs.map((job) => job.message), ['one']);
  finishSend();
  while (queue.getStats().pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));
  await queue.drain();
  assert.deepEqual(sent, ['one']);
  assert.deepEqual(await fs.readdir(path.join(dir, 'queue-media')), []);
  await fs.rm(dir, { recursive: true, force: true });
});

test('one queue can be paused, moved first and resumed while others send, and pauses survive a restart', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-queue-groups-'));
  const stateFile = path.join(dir, 'queue.json');
  const sent = [];
  const makeQueue = () => new MessageQueue({
    sendFn: async (job) => {
      sent.push(job.message);
      return { messageId: 'x' };
    },
    minDelayMs: 0,
    maxDelayMs: 0,
    reconnectWaitMs: 50,
    stateFile,
  });
  const batch = (queue, text) => queue.enqueueBatch(
    [1, 2].map((n) => ({ phone: '1', jid: '1@s.whatsapp.net', message: text + n })),
    { sentBy: 'rahim', source: 'Broadcast' },
  ).batchId;

  const q1 = makeQueue();
  q1.pause();
  const [a, b, c] = ['a', 'b', 'c'].map((text) => batch(q1, text));
  await q1.pauseGroup(b, { by: 'admin' });
  await q1.moveGroupFirst(c);
  q1.wake();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(sent, [], 'a reconnect does not lift a manual pause');
  await q1.drain();

  const q2 = makeQueue();
  await q2.init();
  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.deepEqual(sent, [], 'a restart does not lift a manual pause');
  assert.equal(q2.getStats().manualPaused, true);
  assert.deepEqual(q2.listGroups().map((g) => [g.id, g.status, g.waiting]), [[c, 'waiting', 2], [a, 'waiting', 2], [b, 'paused', 2]]);

  q2.resume();
  await waitFor(() => sent.length === 4);
  assert.deepEqual(sent, ['c1', 'c2', 'a1', 'a2']);
  assert.deepEqual(q2.listGroups().map((g) => [g.id, g.pausedBy]), [[b, 'admin']]);
  batch(q2, 'd');
  await waitFor(() => sent.length === 6);
  assert.deepEqual(sent.slice(4), ['d1', 'd2'], 'new messages pass a paused queue');

  await q2.resumeGroup(b);
  await waitFor(() => sent.length === 8);
  assert.equal(q2.getStats().pending, 0);
  assert.deepEqual(q2.listGroups(), []);
  await q2.drain();
  await fs.rm(dir, { recursive: true, force: true });
});

test('waiting messages can be edited, for a whole queue or one by one, and the new text is what gets sent', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-queue-edit-'));
  const stateFile = path.join(dir, 'queue.json');
  const sent = [];
  let release;
  const makeQueue = () => new MessageQueue({
    sendFn: async (job) => {
      if (sent.length === 0) await new Promise((resolve) => { release = resolve; });
      sent.push(`${job.jid}:${job.message}`);
      return { messageId: 'x' };
    },
    minDelayMs: 0,
    maxDelayMs: 0,
    reconnectWaitMs: 50,
    stateFile,
  });
  const text = (jid, message) => ({ phone: jid, jid, message });
  const file = (jid, message, fileName) => ({
    ...text(jid, message),
    mediaPayload: { kind: 'document', fileName, mimetype: 'application/pdf', buffer: Buffer.from('x') },
  });

  const q1 = makeQueue();
  const groupId = q1.enqueueBatch([text('1', 'old'), text('2', 'old'), text('3', 'old')]).batchId;
  await waitFor(() => Boolean(release));
  assert.equal(await q1.editQueued({ groupId, message: 'new' }), 2, 'the one being sent keeps its text');
  assert.equal(q1.listGroups()[0].message, 'new');
  const third = q1.listGroupJobs(groupId)[2].id;
  assert.equal(await q1.editQueued({ groupId, jobId: third, message: 'special' }), 1);
  assert.equal(q1.listGroups()[0].mixed, true);
  await assert.rejects(q1.editQueued({ groupId, message: 'all' }), /differ/);
  await assert.rejects(q1.editQueued({ groupId, jobId: third, message: '' }), /Enter a message/);

  // Two files each: the caption stays on the first file, also after removing it and adding it again.
  const files = q1.enqueueBatch(['4', '5'].flatMap((jid) => [file(jid, 'caption', 'a.pdf'), file(jid, '', 'b.pdf')])).batchId;
  assert.equal(await q1.editQueued({ groupId: files, message: '' }), 2);
  assert.equal(await q1.editQueued({ groupId: files, message: 'caption 2' }), 2);
  assert.deepEqual(q1.listGroupJobs(files).map((job) => job.message), ['caption 2', '', 'caption 2', '']);

  q1.pause();
  release();
  await waitFor(() => sent.length === 1);
  await q1.drain();
  const q2 = makeQueue();
  await q2.init();
  q2.resume();
  await waitFor(() => sent.length === 7);
  assert.deepEqual(sent, ['1:old', '2:new', '3:special', '4:caption 2', '4:', '5:caption 2', '5:']);
  await q2.drain();
  await fs.rm(dir, { recursive: true, force: true });
});
