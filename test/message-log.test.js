import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AppDb } from '../src/app-db.js';
import { AuditLog } from '../src/audit.js';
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
  const file = path.join(dir, 'gateway.db');
  let db = new AppDb(file);
  const noon = new Date(2026, 5, 20, 12).getTime();
  let now = noon - 40 * DAY;
  const log = new MessageLog({ db, now: () => now });
  log.record({ user: 'rahim', source: 'Direct', to: '8801@s.whatsapp.net', text: 'too old' });
  now = noon - 3 * DAY;
  log.record({ user: 'rahim', source: 'Direct', to: '8801@s.whatsapp.net', text: 'Hello' });
  now = noon;
  log.record({ user: 'rahim', source: 'Broadcast', to: '1203@g.us', name: 'Zone A', text: 'Notice' });
  log.record({ user: 'karim', source: 'Chat', to: '8801@s.whatsapp.net', text: 'Oops', ok: false, error: 'No route' });
  db.close();
  db = new AppDb(file);

  const reloaded = new MessageLog({ db, now: () => now });
  await reloaded.load();
  for (const instance of [reloaded]) {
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
  assert.equal(reloaded.list({ days: null }).total, 4, 'old entries are kept');
  assert.equal(reloaded.list({ query: '%' }).total, 0, 'a search has no wildcards');
  assert.deepEqual(reloaded.list({ days: 30, limit: 1, offset: 1 }).entries.map((e) => e.text), ['Notice']);
  db.close();
  await fs.rm(dir, { recursive: true, force: true });
});

test('sends are recorded under the signed-in user, and only admins see reports, limits and updates', async () => {
  const dir = await tempDir();
  const config = loadConfig({
    SETTINGS_FILE: path.join(dir, 'settings.json'),
    NOTES_FILE: path.join(dir, 'notes.json'),
    SCHEDULES_FILE: path.join(dir, 'schedules.json'),
    MEMBER_ADD_LOG_FILE: path.join(dir, 'member-adds.json'),
    USERS_FILE: path.join(dir, 'users.json'),
  });
  const db = new AppDb();
  const auth = new AuthService({ db });
  const messageLog = new MessageLog({ db });
  const gateway = {
    isConnected: () => true,
    getStatus: () => ({ status: 'connected' }),
    getQr: () => ({ status: 'qr', qr: 'secret-qr', qrDataUrl: 'data:secret' }),
    sendText: async (_jid, text) => {
      if (text.startsWith('fail')) throw new Error('Send failed');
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
  await auth.createUser({ username: 'rahim', password: 'rahim-password', role: 'operator', adminId: auth.listUsers()[0].id });
  const rahim = await signIn(await auth.login({ username: 'rahim', password: 'rahim-password', ip: 'test' }));

  try {
    // A client cannot choose whose name goes on the message.
    const direct = await rahim('POST', '/api/send', { phone: '01711000001', message: 'Bill ready', sentBy: 'admin', metadata: { sentBy: 'admin' } });
    assert.equal(direct.status, 202);
    assert.equal((await rahim('POST', '/api/chats/8801711000002@s.whatsapp.net/send', { message: 'fail' })).status, 500);
    await admin('POST', '/api/send-groups', { groupIds: ['120363012345678901@g.us'], message: 'Notice' });
    const later = new Date(Date.now() + DAY).toISOString();
    const own = await rahim('POST', '/api/schedules', { phone: '01711000001', message: 'Later', scheduledAt: later });
    while (queue.getStats().pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));

    const log = (await admin('GET', '/api/sent-messages')).json;
    assert.deepEqual(
      log.entries.map((e) => [e.user, e.source, e.text, e.ok]).sort(),
      [['admin', 'Broadcast', 'Notice', true]],
      'the master does not see chats',
    );
    const overview = (await admin('GET', '/api/overview?days=1')).json;
    assert.deepEqual(overview.totals, { sent: 1, failed: 0, recipients: 1 });
    assert.deepEqual(
      messageLog.list().entries.map((e) => [e.user, e.source, e.text, e.ok]).sort(),
      [['admin', 'Broadcast', 'Notice', true], ['rahim', 'Chat', 'fail\n--BR_rahim', false], ['rahim', 'Direct', 'Bill ready\n--BR_rahim', true]],
    );

    for (const [method, url] of [
      ['GET', '/api/overview'], ['GET', '/api/sent-messages'], ['POST', '/api/settings'], ['PUT', '/api/settings'],
      ['POST', '/api/update/check'], ['POST', '/api/update/apply'],
    ]) {
      assert.equal((await rahim(method, url)).status, 403, `${method} ${url}`);
    }
    const scheduleUrl = `/api/schedules/${own.json.schedule.id}`;
    assert.equal((await rahim('PUT', scheduleUrl, { message: 5 })).status, 400);
    assert.equal((await rahim('PUT', scheduleUrl, { message: ' Later ' })).json.schedule.message, 'Later\n--BR_rahim');
    assert.equal((await rahim('PUT', '/api/schedules/nope', { message: 'x' })).status, 404);

    // Waiting messages can be paused, edited and deleted, one queue at a time.
    queue.pause();
    const id = (await rahim('POST', '/api/send', { phone: '01711000003', message: 'Waiting' })).json.job.id;
    await rahim('POST', '/api/send', { phone: '01711000003', message: 'Waiting' });
    assert.equal((await rahim('GET', '/api/queue')).json.queues.length, 2);
    for (const action of ['pause', 'resume', 'first']) {
      assert.equal((await rahim('POST', `/api/queue/${id}/${action}`)).status, 200, action);
      assert.equal((await rahim('POST', `/api/queue/nope/${action}`)).status, 404, action);
    }
    assert.equal((await rahim('PUT', `/api/queue/${id}`, { message: '  ' })).status, 400);
    assert.equal((await rahim('PUT', `/api/queue/${id}`, {})).status, 400);
    assert.equal((await rahim('PUT', `/api/queue/${id}`, { message: 'Waiting, fixed' })).json.edited, 1);
    assert.equal((await rahim('GET', `/api/queue/${id}/messages`)).json.messages[0].message, 'Waiting, fixed\n--BR_rahim');
    assert.equal((await rahim('PUT', `/api/queue/${id}/messages/nope`, { message: 'x' })).status, 409);
    assert.equal((await rahim('DELETE', `/api/queue/${id}/messages/${id}`)).json.deleted, 1);
    assert.equal((await rahim('DELETE', '/api/queue')).json.deleted, 1);
    queue.resume();
    assert.equal(messageLog.list({ query: 'Waiting' }).total, 0);

    // A schedule counts for the person who made it, whoever runs it.
    assert.equal((await admin('POST', `/api/schedules/${own.json.schedule.id}/run`)).status, 202);
    while (queue.getStats().pending > 0) await new Promise((resolve) => setTimeout(resolve, 5));
    const scheduled = messageLog.list({ source: 'Schedule' }).entries;
    assert.deepEqual(scheduled.map((e) => [e.user, e.text]), [['rahim', 'Later\n--BR_rahim']]);
  } finally {
    app.closeStreams();
    queue.stop();
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    db.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('the log files of earlier versions move into the database once', async () => {
  const dir = await tempDir();
  const at = new Date().toISOString();
  const sent = { at, account: 'a1', user: 'rahim', source: 'Broadcast', to: '1203', name: 'Zone A', text: 'Notice', media: { kind: 'image', fileName: 'a.png' }, ok: true, error: '' };
  const { account: _account, ...older } = sent;
  const audit = { at, actor: 'rahim', action: 'Signed in', detail: '', ip: '10.0.0.1', ok: true };
  const [sentFile, auditFile] = ['sent.jsonl', 'audit.jsonl'].map((name) => path.join(dir, name));
  await fs.writeFile(sentFile, `${JSON.stringify(older)}\n${JSON.stringify(sent)}\n{"at": "cut`);
  await fs.writeFile(auditFile, `${JSON.stringify(audit)}\n`);
  const db = new AppDb(path.join(dir, 'gateway.db'));
  try {
    for (let start = 0; start < 2; start += 1) {
      const messageLog = new MessageLog({ db, file: sentFile });
      const auditLog = new AuditLog({ db, file: auditFile });
      await Promise.all([messageLog.load(), auditLog.load()]);
      assert.deepEqual(messageLog.list().entries, [sent, { ...sent, account: null }]);
      assert.deepEqual(messageLog.list({ account: 'a1' }).entries, [sent]);
      assert.equal(messageLog.list({ query: 'A.PNG' }).total, 2);
      assert.deepEqual(auditLog.list().entries, [audit]);
    }
  } finally {
    db.close();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});
