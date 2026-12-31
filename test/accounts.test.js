import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { AccountManager } from '../src/accounts.js';
import { AppDb } from '../src/app-db.js';
import { AuditLog } from '../src/audit.js';
import { AuthService } from '../src/auth.js';
import { loadConfig } from '../src/config.js';
import { MessageLog } from '../src/message-log.js';
import { TemplateStore } from '../src/templates.js';
import { createApp } from '../src/server.js';
import { totpCode } from '../src/totp.js';

const exists = (file) => fs.access(file).then(() => true, () => false);

/** Stands in for WhatsApp. `link()` is what scanning the QR code does. */
class FakeGateway {
  constructor(options) {
    this.options = options;
    this.sent = [];
    this.starts = 0;
    this.stops = 0;
    this.unlinked = false;
    this.number = null;
    this.listeners = new Set();
  }

  async start() {
    this.starts += 1;
    await fs.mkdir(this.options.authDir, { recursive: true });
    const creds = await fs.readFile(path.join(this.options.authDir, 'creds.json'), 'utf8').then(JSON.parse, () => null);
    if (creds) this.number = creds.account;
  }

  async link(number) {
    await fs.mkdir(this.options.authDir, { recursive: true });
    await fs.writeFile(path.join(this.options.authDir, 'creds.json'), JSON.stringify({ account: number }));
    this.number = number;
    this.emit('connected');
  }

  async stop() {
    this.stops += 1;
    this.number = null;
  }

  async logout({ restart = true } = {}) {
    this.unlinked = true;
    this.number = null;
    this.emit('account_removed');
    await fs.rm(this.options.authDir, { recursive: true, force: true });
    if (restart) await this.start();
  }

  emit(event) {
    for (const listener of this.listeners) listener(event);
  }

  subscribe(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  isConnected() {
    return Boolean(this.number);
  }

  getStatus() {
    return { status: this.number ? 'connected' : 'qr', user: this.number ? { id: `${this.number}:3@s.whatsapp.net` } : null };
  }

  getQr() {
    return { status: 'qr', qr: `qr of ${this.options.authDir}`, qrDataUrl: null };
  }

  async sendText(jid, text) {
    this.sent.push(text);
    return { messageId: 'x' };
  }
}

async function setUp() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-accounts-'));
  const file = (name) => path.join(dir, 'data', name);
  const config = loadConfig({
    API_KEY: 'script-key',
    WEBHOOK_URL: 'https://example.com/hook',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    AUTH_DIR: path.join(dir, 'auth_info'),
    LOG_FILE: path.join(dir, 'messages.jsonl'),
    SETTINGS_FILE: file('settings.json'),
    NOTES_FILE: file('group-notes.json'),
    LISTS_FILE: file('wa-lists.json'),
    CHAT_HISTORY_FILE: file('chat-history.json'),
    SCHEDULES_FILE: file('schedules.json'),
    QUEUE_STATE_FILE: file('message-queue.json'),
    MEMBER_ADD_LOG_FILE: file('member-adds.json'),
    USERS_FILE: file('users.json'),
  });
  const servers = [];
  const clock = { now: Date.now() };
  /** Start the whole gateway, as after a restart. */
  const boot = async () => {
    const db = new AppDb(config.databaseFile);
    const auth = new AuthService({ db, usersFile: config.usersFile });
    await auth.load();
    const messageLog = new MessageLog({ db });
    const gateways = [];
    const accounts = new AccountManager({
      config: { ...config },
      auth,
      messageLog,
      now: () => clock.now,
      gatewayFactory: (options) => {
        const gateway = new FakeGateway(options);
        gateways.push(gateway);
        return gateway;
      },
    });
    await accounts.start();
    const app = createApp({ accounts, config, auth, audit: new AuditLog({ db }), messageLog, templates: new TemplateStore({ db }) });
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const call = async (method, url, body, headers) => {
      const res = await fetch(`http://127.0.0.1:${server.address().port}${url}`, {
        method,
        headers: { 'Content-Type': 'application/json', ...headers },
        body: body && JSON.stringify(body),
      });
      const json = res.headers.get('content-type')?.includes('json') ? await res.json() : null;
      return { status: res.status, json };
    };
    const signIn = async (step) => {
      const { token } = await auth.verify({ ticket: step.ticket, code: totpCode(step.secret), ip: 'test' });
      return (method, url, body) => call(method, url, body, { Cookie: `rabopnik_session=${token}` });
    };
    const stop = async () => {
      app.closeStreams();
      await accounts.stop();
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      db.close();
    };
    const running = { auth, accounts, gateways, messageLog, call, signIn, stop };
    servers.push(running);
    return running;
  };
  const cleanUp = async () => {
    await servers.at(-1).stop();
    await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  };
  return { dir, config, clock, boot, cleanUp };
}

test('each admin works with their own WhatsApp account and never reaches another one', async () => {
  const { dir, config, boot, cleanUp } = await setUp();
  const { auth, accounts, gateways, messageLog, call, signIn } = await boot();
  try {
    const script = (method, url, body) => call(method, url, body, { 'x-api-key': 'script-key' });
    assert.equal((await script('GET', '/api/status')).status, 503, 'no master yet');
    const admin = await signIn(await auth.setup({ username: 'admin', password: 'admin-password' }));
    const { id: rahimId } = await auth.createUser({ username: 'rahim', password: 'rahim-password', role: 'admin' });
    const rahim = await signIn(await auth.login({ username: 'rahim', password: 'rahim-password', ip: 'test' }));
    assert.equal((await call('GET', '/api/status')).status, 401);

    // Two requests at once open one account. The admin keeps the configured files.
    const [first] = await Promise.all([admin('GET', '/api/qr'), admin('GET', '/api/qr')]);
    assert.equal(first.json.qr, `qr of ${config.authDir}`);
    const rahimDir = path.join(dir, 'data', 'accounts', rahimId);
    assert.equal((await rahim('GET', '/api/qr')).json.qr, `qr of ${path.join(rahimDir, 'auth_info')}`);
    assert.equal(gateways.length, 2);
    const [adminWa, rahimWa] = gateways;
    assert.deepEqual(gateways.map((g) => g.options.webhookUrl), ['https://example.com/hook', '']);

    await rahimWa.link('8801700000002');
    assert.equal((await rahim('GET', '/api/status')).json.connection.status, 'connected');
    assert.equal((await admin('GET', '/api/status')).json.connection.status, 'qr');
    assert.deepEqual(
      (await admin('GET', '/api/users')).json.users.map((u) => [u.username, u.whatsapp]),
      [['admin', { connected: false, number: null }], ['rahim', { connected: true, number: '8801700000002' }]],
    );

    // Messages wait in the sender's own queue and leave from the sender's own number.
    const waiting = (await admin('POST', '/api/send', { phone: '01711000001', message: 'from admin' })).json.job.id;
    await rahim('POST', '/api/send', { phone: '01711000001', message: 'from rahim' });
    while (rahimWa.sent.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual([adminWa.sent, rahimWa.sent], [[], ['from rahim']]);
    assert.deepEqual((await rahim('GET', '/api/queue')).json.queues, []);
    assert.equal((await rahim('DELETE', `/api/queue/${waiting}`)).status, 404);
    assert.equal((await rahim('GET', `/api/jobs/${waiting}`)).status, 404);
    assert.equal((await admin('GET', '/api/overview')).json.queue.pending, 1);
    await adminWa.link('8801700000001');
    while (adminWa.sent.length === 0) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.deepEqual(messageLog.list({}).entries.map((e) => [e.user, e.text]).sort(), [['admin', 'from admin'], ['rahim', 'from rahim']]);

    const scheduledAt = new Date(Date.now() + 86_400_000).toISOString();
    const { id } = (await admin('POST', '/api/schedules', { phone: '01711000001', message: 'Later', scheduledAt })).json.schedule;
    await admin('POST', '/api/group-notes', { name: 'Zone', groupNames: ['A'] });
    assert.deepEqual((await rahim('GET', '/api/schedules')).json.schedules, []);
    assert.deepEqual((await rahim('GET', '/api/group-notes')).json.notes, []);
    for (const [method, url] of [['PUT', ''], ['POST', '/run'], ['DELETE', '']]) {
      assert.equal((await rahim(method, `/api/schedules/${id}${url}`, { message: 'x' })).status, 404);
    }
    assert.equal((await script('GET', '/api/schedules')).json.schedules.length, 1, 'the API key uses the master account');

    // The master sets the limits for everyone.
    assert.equal((await rahim('POST', '/api/settings', { dailyLimit: 5 })).status, 403);
    assert.equal((await admin('POST', '/api/settings', { dailyLimit: 5 })).status, 200);
    assert.equal((await rahim('GET', '/api/settings')).json.dailyLimit, 5);

    // Unlinking is for one's own account only.
    assert.equal((await rahim('POST', '/api/logout')).status, 200);
    assert.deepEqual([adminWa.isConnected(), rahimWa.isConnected()], [true, false]);

    // Disabled: stopped, data kept. Deleted: unlinked, data gone.
    await rahimWa.link('8801700000002');
    assert.equal((await admin('PUT', `/api/users/${rahimId}`, { disabled: true })).status, 200);
    assert.equal(rahimWa.stops, 1);
    assert.equal(await exists(path.join(rahimDir, 'auth_info', 'creds.json')), true);
    await admin('PUT', `/api/users/${rahimId}`, { disabled: false });
    const again = gateways[2];
    while (!again.isConnected()) await new Promise((resolve) => setTimeout(resolve, 5));
    assert.equal((await admin('DELETE', `/api/users/${rahimId}`)).status, 200);
    assert.equal(again.unlinked, true);
    assert.equal(await exists(rahimDir), false);
    await assert.rejects(accounts.get(rahimId), /not available/);
    assert.equal(adminWa.isConnected(), true);
  } finally {
    await cleanUp();
  }
});

test('a restart brings back linked accounts only, and nobody else gets the files of the master', async () => {
  const { dir, config, clock, boot, cleanUp } = await setUp();
  let run = await boot();
  try {
    const admin = await run.signIn(await run.auth.setup({ username: 'admin', password: 'admin-password' }));
    const adminId = run.auth.listUsers()[0].id;
    await run.auth.createUser({ username: 'boss', password: 'boss-password', role: 'admin' });
    const boss = await run.signIn(await run.auth.login({ username: 'boss', password: 'boss-password', ip: 'test' }));
    await admin('GET', '/api/status');
    await boss('GET', '/api/status');
    const [adminWa, bossWa] = run.gateways;
    await adminWa.link('8801700000001');

    // Nobody looks at the account without a phone: it stops asking for QR codes until they come back.
    clock.now += 11 * 60 * 1000;
    await run.accounts.pauseIdle();
    await run.accounts.ready.get(adminId).lifecycle;
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual([adminWa.stops, bossWa.stops], [0, 1]);
    await boss('GET', '/api/status');
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(bossWa.starts, 2);
    await run.stop();

    run = await boot();
    assert.deepEqual(run.gateways.map((g) => g.options.authDir), [config.authDir]);

    const bossId = run.auth.listUsers()[1].id;
    assert.equal((await run.accounts.view(bossId)).config.authDir, path.join(dir, 'data', 'accounts', bossId, 'auth_info'));
    assert.equal((await run.accounts.getForApiKey()).config.authDir, config.authDir);
    await run.accounts.close(adminId, { erase: true });
    assert.equal(await exists(config.authDir), false);
    assert.equal(await exists(config.databaseFile), true);
  } finally {
    await cleanUp();
  }
});

test('operators work with the account of their admin; the master sees broadcasts and schedules of all, but no chats', async () => {
  const { boot, cleanUp } = await setUp();
  const { auth, gateways, signIn } = await boot();
  try {
    const master = await signIn(await auth.setup({ username: 'master', password: 'master-password' }));
    const addUser = async (username, role, adminId) => {
      const { json } = await master('POST', '/api/users', { username, password: `${username}-password`, role, adminId });
      return { id: json.user.id, call: await signIn(await auth.login({ username, password: `${username}-password`, ip: 'test' })) };
    };
    const rahim = await addUser('rahim', 'admin');
    const karim = await addUser('karim', 'admin');
    const helper = await addUser('helper', 'operator', rahim.id);

    // The operator shares the queue of the admin, but does not link WhatsApp.
    const later = new Date(Date.now() + 86_400_000).toISOString();
    const broadcast = await helper.call('POST', '/api/send-groups', { groupIds: ['120363000000000001@g.us'], message: 'Offer' });
    const chat = await rahim.call('POST', '/api/send', { phone: '01711000002', message: 'Private' });
    const { schedule } = (await helper.call('POST', '/api/schedules', { phone: '01711000001', message: 'Soon', scheduledAt: later })).json;
    assert.deepEqual((await rahim.call('GET', '/api/queue')).json.queues.map((q) => [q.source, q.sentBy, q.message]), [['Broadcast', 'helper', 'Offer\n--BR_helper'], ['Direct', 'rahim', 'Private']]);
    assert.deepEqual((await rahim.call('GET', '/api/schedules')).json.schedules.map((s) => s.createdBy), ['helper']);
    assert.deepEqual((await karim.call('GET', '/api/queue')).json.queues, []);
    assert.equal(gateways.length, 2);
    assert.equal((await helper.call('GET', '/api/qr')).json.qr, null);
    for (const [method, url] of [['POST', '/api/logout'], ['POST', '/api/pair-code'], ['GET', '/api/qr.png'], ['GET', '/api/overview'], ['GET', '/api/sent-messages']]) {
      assert.equal((await helper.call(method, url)).status, 403, url);
    }
    for (const { call } of [rahim, helper]) {
      for (const [method, url] of [['GET', '/api/users'], ['POST', '/api/users'], ['GET', '/api/audit'], ['POST', '/api/settings'], ['GET', '/api/master/accounts']]) {
        assert.equal((await call(method, url, method === 'GET' ? undefined : {})).status, 403, url);
      }
      assert.equal((await call('DELETE', `/api/master/accounts/${karim.id}/schedules/x`)).status, 403);
    }

    // The master panel, with the same actions the admin has.
    const panel = async () => Object.fromEntries((await master('GET', '/api/master/accounts')).json.accounts.map((a) => [a.username, a]));
    const before = await panel();
    assert.deepEqual(Object.keys(before), ['master', 'rahim', 'karim']);
    assert.deepEqual(before.rahim.operators, ['helper']);
    assert.deepEqual(before.rahim.queues.map((q) => q.message), ['Offer\n--BR_helper']);
    assert.deepEqual(before.rahim.schedules.map((s) => [s.message, s.targetCount]), [['Soon\n--BR_helper', 1]]);
    assert.ok(!JSON.stringify(before).includes('Private'));
    assert.equal(gateways.reduce((n, g) => n + g.starts, 0), 2, 'looking does not connect the master to WhatsApp');

    const base = `/api/master/accounts/${rahim.id}`;
    const queueUrl = `${base}/queue/${broadcast.json.batchId}`;
    assert.equal((await master('GET', `${queueUrl}/messages`)).json.messages[0].message, 'Offer\n--BR_helper');
    assert.equal((await master('POST', `${queueUrl}/pause`)).status, 200);
    assert.equal((await rahim.call('GET', '/api/queue')).json.queues[0].status, 'paused');
    assert.equal((await master('PUT', queueUrl, { message: 'Better offer' })).json.edited, 1);
    assert.equal((await master('PUT', `${base}/schedules/${schedule.id}`, { message: 'Sooner' })).json.schedule.message, 'Sooner');
    assert.equal((await master('POST', `${base}/schedules/${schedule.id}/run`)).status, 503);
    for (const [method, url] of [['GET', '/messages'], ['POST', '/pause'], ['PUT', ''], ['DELETE', '']]) {
      assert.equal((await master(method, `${base}/queue/${chat.json.job.id}${url}`, method === 'PUT' ? { message: 'x' } : undefined)).status, 404, 'chats are out of reach');
    }
    for (const url of ['chats', 'inbox', 'jobs']) assert.equal((await master('GET', `${base}/${url}`)).status, 404, url);

    // Reports: an admin sees their own account, the master every account without chats.
    await gateways[0].link('8801700000002');
    await master('POST', `${queueUrl}/resume`);
    while (gateways[0].sent.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    const texts = async (call) => (await call('GET', '/api/sent-messages')).json.entries.map((e) => e.text).sort();
    assert.deepEqual(await texts(rahim.call), ['Better offer', 'Private']);
    assert.deepEqual(await texts(karim.call), []);
    assert.deepEqual(await texts(master), ['Better offer']);
    assert.deepEqual((await rahim.call('GET', '/api/overview')).json.users.map((u) => u.user).sort(), ['helper', 'rahim']);
    assert.equal((await master('DELETE', `${base}/schedules/${schedule.id}`)).status, 200);

    // Moving the operator ends their view of the old account.
    assert.equal((await master('PUT', `/api/users/${helper.id}`, { adminId: karim.id })).status, 200);
    assert.equal((await helper.call('GET', '/api/status')).status, 401);
    await master('PUT', `/api/users/${karim.id}`, { disabled: true });
    assert.equal((await panel()).karim.disabled, true);
  } finally {
    await cleanUp();
  }
});

test('every message an operator writes ends with their signature', async () => {
  const { boot, cleanUp } = await setUp();
  const { auth, gateways, signIn } = await boot();
  try {
    const master = await signIn(await auth.setup({ username: 'master', password: 'master-password' }));
    const addUser = async (username, role, adminId) => {
      const { json } = await master('POST', '/api/users', { username, password: 'some-password', role, adminId });
      return { id: json.user.id, call: await signIn(await auth.login({ username, password: 'some-password', ip: 'test' })) };
    };
    const rahim = await addUser('rahim', 'admin');
    const helper = await addUser('helper', 'operator', rahim.id);
    const phone = '01711000001';
    const image = { type: 'image', mimetype: 'image/png', fileName: 'a.png', base64: 'iVBORw0KGgo=' };
    const voice = { type: 'audio', mimetype: 'audio/ogg', fileName: 'a.ogg', base64: 'T2dnUw==' };
    const signed = (text) => `${text}\n--BR_helper`;

    // Chat: sent right away.
    await helper.call('GET', '/api/status');
    await gateways[0].link('8801700000002');
    const chat = `/api/chats/${encodeURIComponent('8801711000001@s.whatsapp.net')}/send`;
    for (const message of ['Hello', 'Hello --BR_other', signed('Hello'), 'Two\nlines']) {
      assert.equal((await helper.call('POST', chat, { message })).status, 200);
    }
    assert.equal((await helper.call('POST', chat, { message: '--BR_other' })).status, 400, 'a signature is not a message');
    await rahim.call('POST', chat, { message: 'From the admin' });
    assert.deepEqual(gateways[0].sent, [signed('Hello'), signed('Hello'), signed('Hello'), signed('Two\nlines'), 'From the admin']);

    // Queue: broadcast to groups, bulk and files.
    gateways[0].number = null;
    const queued = async (url, body, call = helper.call) => {
      const { status, json } = await call('POST', url, body);
      assert.equal(status, 202, JSON.stringify(json));
      return json.jobs || [json.job];
    };
    const texts = (jobs) => jobs.map((job) => job.message);
    assert.deepEqual(texts(await queued('/api/send-groups', { groupIds: ['120363000000000001@g.us', '120363000000000002@g.us'], message: 'Notice' })), [signed('Notice'), signed('Notice')]);
    assert.deepEqual(texts(await queued('/api/send-bulk', { messages: [{ phone, message: 'A' }, { phone, message: 'B' }] })), [signed('A'), signed('B')]);
    const [photo, second] = await queued('/api/send', { phone, media: [image, image] });
    assert.deepEqual([photo.message, second.message], ['--BR_helper', '']);
    assert.deepEqual(texts(await queued('/api/send', { phone, media: [voice] })), ['']);

    // Editing keeps one signature. A text the operator did not change is not signed.
    const [job] = await queued('/api/send', { phone, message: 'Bill' }, rahim.call);
    const text = async () => (await rahim.call('GET', `/api/jobs/${job.id}`)).json.job.message;
    const edit = (call, message) => call('PUT', `/api/queue/${job.id}`, { message });
    await edit(helper.call, 'Bill');
    assert.equal(await text(), 'Bill');
    await edit(helper.call, 'New bill');
    assert.equal(await text(), signed('New bill'));
    await edit(helper.call, signed('Newer bill'));
    assert.equal(await text(), signed('Newer bill'));
    assert.equal((await edit(helper.call, '--BR_helper')).status, 400);
    await edit(rahim.call, 'By the admin');
    assert.equal(await text(), 'By the admin');

    const scheduledAt = new Date(Date.now() + 86_400_000).toISOString();
    const { schedule } = (await rahim.call('POST', '/api/schedules', { phone, message: 'Soon', scheduledAt })).json;
    const change = async (body) => (await helper.call('PUT', `/api/schedules/${schedule.id}`, body)).json.schedule.message;
    assert.equal(await change({ message: 'Soon', repeat: 'daily' }), 'Soon');
    assert.equal(await change({ message: 'Later' }), signed('Later'));
    assert.equal(await change({ repeat: 'weekly' }), signed('Later'));
  } finally {
    await cleanUp();
  }
});

test('templates belong to one admin; operators only read them and the master changes any', async () => {
  const { boot, cleanUp } = await setUp();
  const { auth, signIn } = await boot();
  try {
    const master = await signIn(await auth.setup({ username: 'master', password: 'master-password' }));
    const addUser = async (username, role, adminId) => {
      const { json } = await master('POST', '/api/users', { username, password: 'some-password', role, adminId });
      return { id: json.user.id, call: await signIn(await auth.login({ username, password: 'some-password', ip: 'test' })) };
    };
    const rahim = await addUser('rahim', 'admin');
    const karim = await addUser('karim', 'admin');
    const helper = await addUser('helper', 'operator', rahim.id);
    const names = async (call) => (await call('GET', '/api/templates')).json.templates.map((t) => `${t.owner}: ${t.name}`);

    const bill = (await rahim.call('POST', '/api/templates', { name: ' Bill ', text: 'Your bill is ready', account: karim.id })).json.template;
    assert.deepEqual([bill.account, bill.name, bill.updatedBy], [rahim.id, 'Bill', 'rahim'], 'an admin cannot choose another account');
    const down = (await master('POST', '/api/templates', { name: 'Line down', text: 'We are working on it', account: karim.id })).json.template;
    assert.deepEqual(await names(rahim.call), ['rahim: Bill']);
    assert.deepEqual(await names(helper.call), ['rahim: Bill']);
    assert.deepEqual(await names(karim.call), ['karim: Line down']);
    assert.deepEqual(await names(master), ['rahim: Bill', 'karim: Line down']);
    assert.equal((await helper.call('GET', '/api/templates')).json.canEdit, false);
    assert.equal((await rahim.call('GET', '/api/templates')).json.accounts, undefined);

    const input = { name: 'Bill', text: 'Changed' };
    for (const [method, url] of [['POST', '/api/templates'], ['PUT', `/api/templates/${bill.id}`], ['DELETE', `/api/templates/${bill.id}`]]) {
      assert.equal((await helper.call(method, url, input)).status, 403, method);
    }
    for (const method of ['PUT', 'DELETE']) assert.equal((await rahim.call(method, `/api/templates/${down.id}`, input)).status, 404, method);
    for (const bad of [{ name: '', text: 'x' }, { name: 'x', text: ' ' }, { name: 'x'.repeat(81), text: 'x' }, { name: 'x', text: 5 }]) {
      assert.equal((await rahim.call('POST', '/api/templates', bad)).status, 400);
    }
    assert.equal((await master('POST', '/api/templates', { ...input, account: helper.id })).status, 400);
    assert.equal((await master('PUT', `/api/templates/${bill.id}`, input)).json.template.text, 'Changed');
    assert.equal((await master('DELETE', `/api/templates/${down.id}`)).status, 200);
    assert.deepEqual(await names(karim.call), []);

    await master('DELETE', `/api/users/${rahim.id}`);
    assert.deepEqual(await names(master), [], 'templates go with their admin');
  } finally {
    await cleanUp();
  }
});

test('an admin manages only their own operators, and only while the master allows it', async () => {
  const { boot, cleanUp } = await setUp();
  const { auth, call, signIn } = await boot();
  try {
    const master = await signIn(await auth.setup({ username: 'master', password: 'master-password' }));
    const password = 'some-password';
    const enter = async (username) => signIn(await auth.login({ username, password, ip: 'test' }));
    const ids = {};
    for (const username of ['rahim', 'karim']) ids[username] = (await auth.createUser({ username, password, role: 'admin' })).id;
    ids.other = (await auth.createUser({ username: 'other', password, role: 'operator', adminId: ids.karim })).id;
    const rahim = await enter('rahim');
    const newOperator = (username, extra) => ({ username, password, role: 'operator', ...extra });
    const allow = (id, canAddOperators) => master('PUT', `/api/users/${id}`, { canAddOperators });

    // Off to begin with, and only the master can switch it on.
    assert.equal((await rahim('GET', '/api/auth/me')).json.user.canAddOperators, false);
    assert.equal((await rahim('GET', '/api/users')).status, 403);
    assert.equal((await rahim('POST', '/api/users', newOperator('early'))).status, 403);
    assert.equal((await rahim('PUT', `/api/users/${ids.rahim}`, { canAddOperators: true })).status, 403);
    assert.equal((await allow(ids.rahim, 'yes')).status, 400);
    assert.equal((await allow(ids.other, true)).status, 400);
    assert.equal((await allow(ids.rahim, true)).status, 200);

    // The session stays, and the right is there at once.
    const created = await rahim('POST', '/api/users', newOperator('helper'));
    assert.equal(created.status, 201);
    ids.helper = created.json.user.id;
    assert.equal(created.json.user.adminId, ids.rahim);
    assert.deepEqual((await rahim('GET', '/api/users')).json.users.map((u) => u.username), ['helper']);

    assert.equal((await rahim('POST', '/api/users', newOperator('spy', { adminId: ids.karim }))).status, 403);
    assert.equal((await rahim('POST', '/api/users', newOperator('boss', { role: 'admin' }))).status, 403);
    const masterId = auth.listUsers()[0].id;
    for (const id of [ids.other, ids.karim, ids.rahim, masterId]) {
      assert.equal((await rahim('POST', `/api/users/${id}/password`, { password: 'stolen-password' })).status, 404);
      assert.equal((await rahim('DELETE', `/api/users/${id}`)).status, 404);
    }
    assert.equal((await rahim('PUT', `/api/users/${ids.helper}`, { role: 'admin' })).status, 403);
    assert.equal((await rahim('POST', `/api/users/${ids.helper}/reset-2fa`)).status, 403);
    assert.equal((await rahim('GET', '/api/audit')).status, 403);
    assert.equal((await call('GET', '/api/users', undefined, { 'x-api-key': 'script-key' })).status, 403);

    const helper = await enter('helper');
    assert.equal((await helper('GET', '/api/users')).status, 403);
    assert.equal((await rahim('POST', `/api/users/${ids.helper}/password`, { password: 'another-password' })).status, 200);
    assert.equal((await helper('GET', '/api/auth/me')).status, 401, 'a new password signs the operator out');

    // Switched off again: the operator stays, the admin manages nobody.
    assert.equal((await allow(ids.rahim, false)).status, 200);
    assert.equal((await rahim('DELETE', `/api/users/${ids.helper}`)).status, 403);
    assert.ok(auth.listUsers().some((u) => u.id === ids.helper));
    await assert.rejects(auth.deleteUser(ids.helper, { managerId: ids.rahim }), { statusCode: 403 });
    await allow(ids.rahim, true);
    assert.equal((await rahim('DELETE', `/api/users/${ids.helper}`)).status, 200);

    // Somebody who was an operator in between starts without the right.
    await master('PUT', `/api/users/${ids.rahim}`, { role: 'operator', adminId: ids.karim });
    await master('PUT', `/api/users/${ids.rahim}`, { role: 'admin' });
    assert.equal(auth.listUsers().find((u) => u.id === ids.rahim).canAddOperators, false);

    const log = (await master('GET', '/api/audit?limit=200')).json.entries;
    assert.ok(log.some((e) => e.actor === 'rahim' && e.action === 'User created' && e.detail === 'helper (operator for rahim)' && e.ok));
    assert.ok(log.some((e) => e.actor === 'rahim' && e.action === 'User deleted' && e.detail === 'helper' && e.ok));
    assert.ok(log.some((e) => e.actor === 'master' && e.detail === 'rahim (can add operators: yes)'));
  } finally {
    await cleanUp();
  }
});
