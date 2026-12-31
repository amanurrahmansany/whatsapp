import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AuthService } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { MessageLog } from '../src/message-log.js';
import { MessageQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';
import { totpCode } from '../src/totp.js';

const DAY = 24 * 60 * 60 * 1000;
const tempDir = () => fs.mkdtemp(path.join(os.tmpdir(), 'wa-msglog-'));

test('message log counts per user and per day, filters, and survives a restart', async () => {
  const dir = await tempDir();
  const file = path.join(dir, 'sent.jsonl');
  const noon = new Date(2026, 5, 20, 12).getTime();
  let now = noon - 40 * DAY;
  const log = new MessageLog({ file, now: () => now });
  log.record({ user: 'rahim', source: 'Direct', to: '8801@s.whatsapp.net', text: 'too old' });
  now = noon - 3 * DAY;
  log.record({ user: 'rahim', source: 'Direct', to: '8801@s.whatsapp.net', text: 'Hello' });
  now = noon;
  log.record({ user: 'rahim', source: 'Broadcast', to: '1203@g.us', name: 'Zone A', text: 'Notice' });
  log.record({ user: 'karim', source: 'Chat', to: '8801@s.whatsapp.net', text: 'Oops', ok: false, error: 'No route' });
  await log.flush();

  const reloaded = new MessageLog({ file, now: () => now });
  await reloaded.load();
  for (const instance of [log, reloaded]) {
    const week = instance.overview({ days: 7, usernames: ['admin'] });
    assert.deepEqual(week.totals, { sent: 2, failed: 1, recipients: 2 });
    assert.equal(week.buckets.length, 7);
    assert.deepEqual(week.buckets.map((b) => b.sent), [0, 0, 0, 1, 0, 0, 1]);
    assert.deepEqual(week.users.map((u) => [u.user, u.sent, u.failed]), [['rahim', 2, 0], ['admin', 0, 0], ['karim', 0, 1]]);
    assert.deepEqual(week.users[0].bySource, { Direct: 1, Broadcast: 1 });
    const today = instance.overview({ days: 1 });
    assert.equal(today.buckets.length, 24);
    assert.equal(today.buckets[12].sent, 1);
    assert.equal(instance.list({ days: 30 }).total, 3);
    assert.equal(instance.list({ user: 'rahim', query: 'zone' }).entries[0].text, 'Notice');
    assert.equal(instance.list({ result: 'failed' }).entries[0].error, 'No route');
  }
  assert.equal((await fs.readFile(file, 'utf8')).trim().split('\n').length, 4, 'the file keeps old entries');
  await fs.rm(dir, { recursive: true, force: true });
});

test('sends are recorded under the signed-in user, and operators are kept out of admin data', async () => {
  const dir = await tempDir();
  const config = loadConfig({
    SETTINGS_FILE: path.join(dir, 'settings.json'),
    NOTES_FILE: path.join(dir, 'notes.json'),
    SCHEDULES_FILE: path.join(dir, 'schedules.json'),
    MEMBER_ADD_LOG_FILE: path.join(dir, 'member-adds.json'),
    USERS_FILE: path.join(dir, 'users.json'),
  });
  const auth = new AuthService({ usersFile: config.usersFile });
  const messageLog = new MessageLog({ file: path.join(dir, 'sent.jsonl') });
  const gateway = {
    isConnected: () => true,
    getStatus: () => ({ status: 'connected' }),
    getQr: () => ({ status: 'qr', qr: 'secret-qr', qrDataUrl: 'data:secret' }),
    sendText: async (_jid, text) => {
      if (text === 'fail') throw new Error('Send failed');
      return { messageId: 'm1' };
    },
  };
  const queue = new MessageQueue({
    sendFn: (job) => gateway.sendText(job.jid, job.message),
    minDelayMs: 0,
    maxDelayMs: 0,
    onFinished: (job) => messageLog.recordJob(job),
  });
  const app = createApp({ gateway, queue, config, auth, messageLog });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));

  const signIn = async (ticketResult) => {
    const done = await auth.verify({ ticket: ticketResult.ticket, code: totpCode(ticketResult.secret), ip: 'test' });
    return async (method, url, body) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', Cookie: `rabopnik_session=${done.token}` },
        body: body && JSON.stringify(body),
      });
      return { status: res.status, json: await res.json() };
    };
  };
  const admin = await signIn(await auth.setup({ username: 'admin', password: 'admin-password' }));
  await auth.createUser({ username: 'rahim', password: 'rahim-password', role: 'operator' });
  const rahim = await signIn(await auth.login({ username: 'rahim', password: 'rahim-password', ip: 'test' }));

  try {
    // A client cannot choose whose name goes on the message.
    const direct = await rahim('POST', '/api/send', { phone: '01711000001', message: 'Bill ready', sentBy: 'admin', metadata: { sentBy: 'admin' } });
    assert.equal(direct.status, 202);
    assert.equal((await rahim('POST', '/api/chats/8801711000002@s.whatsapp.net/send', { message: 'fail' })).status, 500);
    const adminJob = await admin('POST', '/api/send-groups', { groupIds: ['120363012345678901@g.us'], message: 'Notice' });
    const later = new Date(Date.now() + DAY).toISOString();
    const own = await rahim('POST', '/api/schedules', { phone: '01711000001', message: 'Later', scheduledAt: later });
    const other = await admin('POST', '/api/schedules', { phone: '01711000001', message: 'Admin later', scheduledAt: later });
    while (queue.getStats().pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));

    const log = (await admin('GET', '/api/sent-messages')).json;
    assert.deepEqual(
      log.entries.map((e) => [e.user, e.source, e.text, e.ok]).sort(),
      [['admin', 'Broadcast', 'Notice', true], ['rahim', 'Chat', 'fail', false], ['rahim', 'Direct', 'Bill ready', true]],
    );
    const overview = (await admin('GET', '/api/overview?days=1')).json;
    assert.deepEqual(overview.totals, { sent: 2, failed: 1, recipients: 2 });

    for (const [method, url] of [
      ['GET', '/api/overview'], ['GET', '/api/sent-messages'], ['POST', '/api/settings'], ['PUT', '/api/settings'],
      ['POST', '/api/logout'], ['POST', '/api/pair-code'], ['POST', '/api/queue/pause'], ['POST', '/api/queue/resume'],
      ['POST', '/api/update/check'], ['POST', '/api/update/apply'], ['GET', '/api/qr.png'],
    ]) {
      assert.equal((await rahim(method, url)).status, 403, `${method} ${url}`);
    }
    assert.equal((await rahim('GET', '/api/qr')).json.qr, null);
    assert.equal((await admin('GET', '/api/qr')).json.qr, 'secret-qr');

    // Operators see their own jobs and schedules; admins see everything.
    assert.deepEqual((await rahim('GET', '/api/jobs')).json.jobs.map((j) => j.message), ['Bill ready']);
    assert.equal((await admin('GET', '/api/jobs')).json.jobs.length, 2);
    assert.equal((await rahim('GET', `/api/jobs/${adminJob.json.jobs[0].id}`)).status, 404);
    assert.deepEqual((await rahim('GET', '/api/schedules')).json.schedules.map((s) => s.message), ['Later']);
    assert.equal((await rahim('DELETE', `/api/schedules/${other.json.schedule.id}`)).status, 404);
    assert.equal((await rahim('POST', `/api/schedules/${other.json.schedule.id}/run`)).status, 404);
    assert.equal((await admin('GET', '/api/schedules')).json.schedules.length, 2);

    // A schedule counts for the person who made it, whoever runs it.
    assert.equal((await admin('POST', `/api/schedules/${own.json.schedule.id}/run`)).status, 202);
    while (queue.getStats().pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const scheduled = messageLog.list({ source: 'Schedule' }).entries;
    assert.deepEqual(scheduled.map((e) => [e.user, e.text]), [['rahim', 'Later']]);
  } finally {
    app.closeStreams();
    queue.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    await messageLog.flush();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
