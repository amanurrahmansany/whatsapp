import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { loadConfig } from '../src/config.js';
import { toBaileysMessageContent } from '../src/media.js';
import { MemberAddQueue } from '../src/member-add-queue.js';
import { MessageQueue } from '../src/queue.js';
import { createApp } from '../src/server.js';

function createMockGateway({ connected = true } = {}) {
  let isConn = connected;
  const sent = [];
  let logoutCalls = 0;

  return {
    sent,
    get logoutCalls() {
      return logoutCalls;
    },
    setConnected(val) {
      isConn = val;
    },
    isConnected() {
      return isConn;
    },
    getStatus() {
      return {
        status: isConn ? 'connected' : 'qr',
        connected: isConn,
        user: isConn ? { id: '8801700000000@s.whatsapp.net', name: 'OneSky ISP' } : null,
        hasQr: !isConn,
        lastError: null,
      };
    },
    getQr() {
      return isConn
        ? { status: 'connected', qr: null, qrDataUrl: null, qrBuffer: null }
        : {
            status: 'qr',
            qr: 'mock-qr-payload',
            qrDataUrl: 'data:image/png;base64,ZmFrZQ==',
            qrBuffer: Buffer.from('fake-png'),
          };
    },
    async sendContent(jid, content) {
      if (!isConn) throw new Error('WhatsApp is not connected.');
      sent.push({ jid, content });
      return { messageId: `wa-msg-${sent.length}` };
    },
    async sendText(jid, text) {
      if (!isConn) throw new Error('WhatsApp is not connected.');
      sent.push({ jid, text });
      return { messageId: `wa-msg-${sent.length}` };
    },
    getInbox(limit = 30) {
      return [
        {
          id: 'in-1',
          from: '8801711000001@s.whatsapp.net',
          fromPhone: '8801711000001',
          isGroup: false,
          pushName: 'Rahim',
          text: 'Bill paid',
          mediaType: 'text',
        },
      ].slice(0, limit);
    },
    async checkNumber(jid) {
      return { jid, exists: true };
    },
    async requestPairingCode(phone) {
      if (isConn) throw new Error('WhatsApp is already connected.');
      return { code: `CODE${phone.slice(-4)}`, formattedCode: `CODE-${phone.slice(-4)}` };
    },
    async addGroupMembers(groupJid, participantJids) {
      return {
        groupId: groupJid,
        addedCount: participantJids.length,
        alreadyInGroupCount: 0,
        failedCount: 0,
        members: participantJids.map((j) => ({
          jid: j,
          phone: j.split('@')[0],
          status: '200',
          ok: true,
          message: 'Added',
        })),
      };
    },
    async getGroupInviteLink(groupJid) {
      return { groupId: groupJid, code: 'MOCK123', url: 'https://chat.whatsapp.com/MOCK123' };
    },
    async listGroups() {
      return [
        {
          id: '120363012345678901@g.us',
          subject: 'OneSky Zone A',
          size: 45,
          announce: false,
          restrict: false,
          isCommunity: false,
        },
        {
          id: '120363012345678902@g.us',
          subject: 'OneSky VIP Support',
          size: 18,
          announce: true,
          restrict: true,
          isCommunity: false,
        },
      ];
    },
    getLists() {
      return [
        {
          id: 'corp-1',
          name: 'corporate',
          color: 2,
          predefinedId: null,
          chatIds: ['120363012345678901@g.us', '120363012345678902@g.us'],
        },
      ];
    },
    async syncLists() {
      return this.getLists();
    },
    async logout() {
      logoutCalls += 1;
      isConn = false;
    },
  };
}

async function startTestServer({
  apiKey = '',
  connected = true,
  githubRepo = '',
  checkUpdatesFn,
  applyUpdateFn,
} = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-srv-test-'));
  const settingsFile = path.join(tmpDir, 'settings.json');
  const notesFile = path.join(tmpDir, 'group-notes.json');
  const schedulesFile = path.join(tmpDir, 'schedules.json');
  const memberAddLogFile = path.join(tmpDir, 'member-adds.json');
  const gateway = createMockGateway({ connected });
  const queue = new MessageQueue({
    sendFn: (job) => {
      if (job._mediaPayload) {
        return gateway.sendContent(job.jid, toBaileysMessageContent(job._mediaPayload, job.message));
      }
      return gateway.sendText(job.jid, job.message);
    },
    minDelayMs: 0,
    maxDelayMs: 0,
    dailyLimit: 100,
    sleepFn: async () => {},
  });
  const config = loadConfig({
    API_KEY: apiKey,
    DEFAULT_COUNTRY_CODE: '880',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    DAILY_LIMIT: '100',
    SETTINGS_FILE: settingsFile,
    NOTES_FILE: notesFile,
    SCHEDULES_FILE: schedulesFile,
    MEMBER_ADD_LOG_FILE: memberAddLogFile,
    MEMBER_ADD_MIN_DELAY_MS: '0',
    MEMBER_ADD_MAX_DELAY_MS: '0',
    MEMBER_ADD_DAILY_LIMIT: '100',
    GITHUB_REPO: githubRepo,
  });
  const memberAddQueue = new MemberAddQueue({
    gateway,
    logFile: memberAddLogFile,
    minDelayMs: 0,
    maxDelayMs: 0,
    dailyLimit: 500,
    cooldownEvery: 5,
    cooldownMs: 0,
    sleepFn: async () => {},
  });
  const app = createApp({
    gateway,
    queue,
    config,
    memberAddQueue,
    checkUpdatesFn,
    applyUpdateFn,
  });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    gateway,
    queue,
    settingsFile,
    async close() {
      await memberAddQueue.stop();
      queue.stop();
      app.closeStreams?.();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

test('HTTP API enforces API_KEY when configured and serves QR/status endpoints', async () => {
  const ctx = await startTestServer({ apiKey: 'secret-onesky-key', connected: false });
  try {
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.match(healthJson.version, /^\d+\.\d+\.\d+/);
    assert.ok(healthJson.features.includes('groups'));
    assert.ok(healthJson.features.includes('group-members'));
    assert.ok(healthJson.features.includes('settings'));
    assert.ok(healthJson.features.includes('auto-update'));
    assert.ok(healthJson.features.includes('live-chats'));
    assert.ok(healthJson.features.includes('rich-chat-media'));
    assert.ok(healthJson.features.includes('chat-replies'));
    assert.ok(healthJson.features.includes('chat-forward'));
    assert.ok(healthJson.features.includes('chat-reactions'));
    assert.ok(healthJson.features.includes('group-notes'));
    assert.ok(healthJson.features.includes('media'));
    assert.ok(healthJson.features.includes('multi-media'));
    assert.ok(healthJson.features.includes('inbox'));
    assert.ok(healthJson.features.includes('pair-code'));
    assert.match(healthJson.buildId, /^[0-9a-f]{12}$/);

    const pairRes = await fetch(`${ctx.baseUrl}/api/pair-code`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'secret-onesky-key' },
      body: JSON.stringify({ phone: '01712345678' }),
    });
    assert.equal(pairRes.status, 200);
    const pairJson = await pairRes.json();
    assert.equal(pairJson.phone, '8801712345678');
    assert.equal(pairJson.formattedCode, 'CODE-5678');

    const unauthRes = await fetch(`${ctx.baseUrl}/api/status`);
    assert.equal(unauthRes.status, 401);

    const qrRes = await fetch(`${ctx.baseUrl}/api/qr`, {
      headers: { Authorization: 'Bearer secret-onesky-key' },
    });
    assert.equal(qrRes.status, 200);
    const qrJson = await qrRes.json();
    assert.equal(qrJson.qr, 'mock-qr-payload');
    assert.equal('qrBuffer' in qrJson, false);

    const pngRes = await fetch(`${ctx.baseUrl}/api/qr.png`, {
      headers: { 'x-api-key': 'secret-onesky-key' },
    });
    assert.equal(pngRes.status, 200);
    assert.equal(pngRes.headers.get('content-type'), 'image/png');

    const immRes = await fetch(`${ctx.baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': 'secret-onesky-key' },
      body: JSON.stringify({ phone: '01712345678', message: 'Hi', immediate: true }),
    });
    assert.equal(immRes.status, 503);
  } finally {
    await ctx.close();
  }
});

test('HTTP API queues single & bulk messages, validates atomically, and checks numbers', async () => {
  const ctx = await startTestServer({ connected: true });
  try {
    const htmlRes = await fetch(`${ctx.baseUrl}/`);
    assert.equal(htmlRes.status, 200);
    const html = await htmlRes.text();
    assert.match(html, /WhatsApp Gateway/);
    assert.match(html, /Sending limits/);
    assert.match(html, /id="tab-broadcast"/);
    assert.match(html, /Sending limits/);
    assert.match(html, /Select All/);
    assert.match(html, /Copy group names/);
    assert.match(html, /Edit Note/);
    assert.match(html, /checkSingleNumber/);
    assert.match(html, /id="recentJobsList"/);
    assert.match(html, /type="file" multiple/);
    assert.match(html, /id="startAddMembersBtn"/);

    // Invalid bulk item rejects whole batch before queueing anything
    const badBulk = await fetch(`${ctx.baseUrl}/api/send-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { phone: '01712345678', message: 'Valid' },
          { phone: '123', message: 'Invalid phone' },
        ],
      }),
    });
    assert.equal(badBulk.status, 400);
    assert.equal(ctx.queue.getStats().totalTracked, 0);

    // Valid bulk send
    const bulkRes = await fetch(`${ctx.baseUrl}/api/send-bulk`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { phone: '01712345678', message: 'Bill reminder 1' },
          { phone: '+8801812345678', message: 'Bill reminder 2' },
        ],
      }),
    });
    assert.equal(bulkRes.status, 202);
    const bulkJson = await bulkRes.json();
    assert.equal(bulkJson.count, 2);

    // Wait briefly for queue flush
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(ctx.gateway.sent.length, 2);
    assert.equal(ctx.gateway.sent[0].jid, '8801712345678@s.whatsapp.net');
    assert.equal(ctx.gateway.sent[1].jid, '8801812345678@s.whatsapp.net');

    // Immediate send + job lookup + check-number + logout
    const immRes = await fetch(`${ctx.baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '01912345678', message: 'Immediate alert', immediate: true }),
    });
    assert.equal(immRes.status, 200);
    const immJson = await immRes.json();
    assert.equal(immJson.messageId, 'wa-msg-3');

    const jobRes = await fetch(`${ctx.baseUrl}/api/jobs/${bulkJson.jobs[0].id}`);
    assert.equal(jobRes.status, 200);
    const jobJson = await jobRes.json();
    assert.equal(jobJson.job.status, 'sent');

    const checkRes = await fetch(`${ctx.baseUrl}/api/check-number`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: '01712345678' }),
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.equal(checkJson.exists, true);

    const groupsRes = await fetch(`${ctx.baseUrl}/api/groups`);
    assert.equal(groupsRes.status, 200);
    const groupsJson = await groupsRes.json();
    assert.equal(groupsJson.count, 2);
    assert.equal(groupsJson.groups[0].subject, 'OneSky Zone A');
    assert.ok(Array.isArray(groupsJson.autoGroups));
    assert.ok(groupsJson.autoGroups.some((ag) => ag.source === 'whatsapp_list' && ag.name === 'corporate'));

    const syncRes = await fetch(`${ctx.baseUrl}/api/groups/sync-lists`, { method: 'POST' });
    assert.equal(syncRes.status, 200);
    const syncJson = await syncRes.json();
    assert.equal(syncJson.ok, true);
    assert.ok(syncJson.waLists.some((l) => l.name === 'corporate'));

    // Invalid group ID rejects atomically
    const badGroupRes = await fetch(`${ctx.baseUrl}/api/send-groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: ['120363012345678901@g.us', '8801712345678@s.whatsapp.net'],
        message: 'Notice',
      }),
    });
    assert.equal(badGroupRes.status, 400);

    // Selected groups broadcast deduplicates & queues cleanly
    const sendGroupsRes = await fetch(`${ctx.baseUrl}/api/send-groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: ['120363012345678901@g.us', '120363012345678902', '120363012345678901@g.us'],
        message: 'OneSky maintenance tonight 2 AM',
      }),
    });
    assert.equal(sendGroupsRes.status, 202);
    const sendGroupsJson = await sendGroupsRes.json();
    assert.equal(sendGroupsJson.count, 2);

    await new Promise((r) => setTimeout(r, 50));
    assert.equal(ctx.gateway.sent.length, 5);
    assert.equal(ctx.gateway.sent[3].jid, '120363012345678901@g.us');
    assert.equal(ctx.gateway.sent[4].jid, '120363012345678902@g.us');

    // Update delay settings in seconds and verify persistence
    const setRes = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minDelaySeconds: 5, maxDelaySeconds: 9, dailyLimit: 300 }),
    });
    assert.equal(setRes.status, 200);
    const setJson = await setRes.json();
    assert.equal(setJson.settings.minDelayMs, 5000);
    assert.equal(setJson.settings.maxDelayMs, 9000);
    assert.equal(setJson.settings.dailyLimit, 300);

    const getSetRes = await fetch(`${ctx.baseUrl}/api/settings`);
    assert.equal(getSetRes.status, 200);
    const getSetJson = await getSetRes.json();
    assert.equal(getSetJson.minDelaySeconds, 5);
    assert.equal(getSetJson.maxDelaySeconds, 9);

    const badSetRes = await fetch(`${ctx.baseUrl}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ minDelaySeconds: -2 }),
    });
    assert.equal(badSetRes.status, 400);

    const persistedRaw = await fs.readFile(ctx.settingsFile, 'utf8');
    assert.equal(JSON.parse(persistedRaw).minDelayMs, 5000);

    // Group notes CRUD
    const createNoteRes = await fetch(`${ctx.baseUrl}/api/group-notes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Zone A',
        content: 'OneSky Zone A\nOneSky VIP Support',
        groupIds: ['120363012345678901@g.us'],
      }),
    });
    assert.equal(createNoteRes.status, 201);
    const createdNoteJson = await createNoteRes.json();
    const noteId = createdNoteJson.note.id;

    const listNotesRes = await fetch(`${ctx.baseUrl}/api/group-notes`);
    assert.equal(listNotesRes.status, 200);
    assert.equal((await listNotesRes.json()).notes.length, 1);

    const editNoteRes = await fetch(`${ctx.baseUrl}/api/group-notes/${noteId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Zone A Edited',
        content: 'OneSky Zone A',
        groupIds: ['120363012345678901@g.us'],
      }),
    });
    assert.equal(editNoteRes.status, 200);
    assert.equal((await editNoteRes.json()).note.name, 'Zone A Edited');

    const delNoteRes = await fetch(`${ctx.baseUrl}/api/group-notes/${noteId}`, { method: 'DELETE' });
    assert.equal(delNoteRes.status, 200);
    assert.equal((await (await fetch(`${ctx.baseUrl}/api/group-notes`)).json()).notes.length, 0);

    // Media sending (image to single contact & PDF document to selected groups without caption)
    const imgB64 = Buffer.from('png-bytes').toString('base64');
    const mediaSingleRes = await fetch(`${ctx.baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '01712345678',
        message: 'OneSky Bill QR',
        media: { dataUrl: `data:image/png;base64,${imgB64}`, fileName: 'qr.png' },
      }),
    });
    assert.equal(mediaSingleRes.status, 202);
    const mediaSingleJson = await mediaSingleRes.json();
    assert.equal(mediaSingleJson.job.media.kind, 'image');
    assert.equal(mediaSingleJson.job.media.fileName, 'qr.png');

    const pdfB64 = Buffer.from('%PDF-1.4').toString('base64');
    const mediaGroupsRes = await fetch(`${ctx.baseUrl}/api/send-groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: ['120363012345678901@g.us'],
        media: { base64: pdfB64, fileName: 'notice.pdf' },
      }),
    });
    assert.equal(mediaGroupsRes.status, 202);

    const badMediaRes = await fetch(`${ctx.baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '01712345678',
        media: { url: 'file:///C:/Windows/win.ini' },
      }),
    });
    assert.equal(badMediaRes.status, 400);

    await new Promise((r) => setTimeout(r, 60));
    assert.equal(ctx.gateway.sent.length, 7);
    assert.ok(Buffer.isBuffer(ctx.gateway.sent[5].content.image));
    assert.equal(ctx.gateway.sent[5].content.caption, 'OneSky Bill QR');
    assert.ok(Buffer.isBuffer(ctx.gateway.sent[6].content.document));
    assert.equal(ctx.gateway.sent[6].content.fileName, 'notice.pdf');

    // Multi-file send (image + PDF together) to single contact and multiple groups
    const multiSingleRes = await fetch(`${ctx.baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        phone: '01712345678',
        message: 'Two attachments',
        media: [
          { dataUrl: `data:image/png;base64,${imgB64}`, fileName: 'img1.png' },
          { base64: pdfB64, fileName: 'doc1.pdf' },
        ],
      }),
    });
    assert.equal(multiSingleRes.status, 202);
    const multiSingleJson = await multiSingleRes.json();
    assert.equal(multiSingleJson.count, 2);

    const multiGroupRes = await fetch(`${ctx.baseUrl}/api/send-groups`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: ['120363012345678901@g.us', '120363012345678902@g.us'],
        message: 'Multi files for groups',
        media: [
          { dataUrl: `data:image/png;base64,${imgB64}`, fileName: 'g1.png' },
          { base64: pdfB64, fileName: 'g2.pdf' },
        ],
      }),
    });
    assert.equal(multiGroupRes.status, 202);
    const multiGroupJson = await multiGroupRes.json();
    assert.equal(multiGroupJson.groupCount, 2);
    assert.equal(multiGroupJson.count, 4);

    await new Promise((r) => setTimeout(r, 80));
    assert.equal(ctx.gateway.sent.length, 13);
    assert.equal(ctx.gateway.sent[7].content.caption, 'Two attachments');
    assert.equal(ctx.gateway.sent[8].content.fileName, 'doc1.pdf');
    assert.equal(ctx.gateway.sent[9].content.caption, 'Multi files for groups');
    assert.equal(ctx.gateway.sent[12].content.fileName, 'g2.pdf');

    const inboxRes = await fetch(`${ctx.baseUrl}/api/inbox`);
    assert.equal(inboxRes.status, 200);
    const inboxJson = await inboxRes.json();
    assert.equal(inboxJson.messages[0].text, 'Bill paid');

    // Add members to selected groups + get group invite link
    const addMemRes = await fetch(`${ctx.baseUrl}/api/groups/add-members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: ['120363012345678901@g.us'],
        phones: '01712345678\n+8801812345678, 01712345678',
      }),
    });
    assert.equal(addMemRes.status, 200);
    const addMemJson = await addMemRes.json();
    assert.equal(addMemJson.results[0].addedCount, 2);
    assert.equal(addMemJson.results[0].members[0].phone, '8801712345678');

    const badAddMemRes = await fetch(`${ctx.baseUrl}/api/groups/add-members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ groupIds: ['120363012345678901@g.us'], phones: ['123'] }),
    });
    assert.equal(badAddMemRes.status, 400);

    const inviteRes = await fetch(`${ctx.baseUrl}/api/groups/120363012345678901@g.us/invite`);
    assert.equal(inviteRes.status, 200);
    assert.equal((await inviteRes.json()).url, 'https://chat.whatsapp.com/MOCK123');

    const logoutRes = await fetch(`${ctx.baseUrl}/api/logout`, { method: 'POST' });
    assert.equal(logoutRes.status, 200);
    assert.equal(ctx.gateway.logoutCalls, 1);
    assert.deepEqual((await (await fetch(`${ctx.baseUrl}/api/jobs`)).json()).jobs, []);
    assert.deepEqual((await (await fetch(`${ctx.baseUrl}/api/group-notes`)).json()).notes, []);
  } finally {
    await ctx.close();
  }
});

test('HTTP scheduler CRUD, validation, run-now, delete, and health feature flag', async () => {
  const ctx = await startTestServer();
  try {
    const healthRes = await fetch(`${ctx.baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = await healthRes.json();
    assert.ok(healthJson.features.includes('scheduler'));

    const futureIso = new Date(Date.now() + 3600_000).toISOString();
    const tinyPngBase64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=';

    const createGroupRes = await fetch(`${ctx.baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetType: 'groups',
        groupIds: ['120363012345678901@g.us'],
        targetLabels: { '120363012345678901@g.us': 'OneSky Zone A' },
        message: 'Tomorrow notice',
        media: [{ type: 'image', fileName: 'pic.png', mimetype: 'image/png', base64: tinyPngBase64 }],
        scheduledAt: futureIso,
        repeat: 'once',
      }),
    });
    assert.equal(createGroupRes.status, 201);
    const createGroupJson = await createGroupRes.json();
    assert.equal(createGroupJson.schedule.targets[0].label, 'OneSky Zone A');
    assert.equal(createGroupJson.schedule.mediaSummary.length, 1);

    const createSingleRes = await fetch(`${ctx.baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetType: 'single',
        phone: '01712345678',
        message: 'Single future SMS',
        scheduledAt: futureIso,
        repeat: 'weekly',
      }),
    });
    assert.equal(createSingleRes.status, 201);

    const badRes = await fetch(`${ctx.baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetType: 'groups',
        groupIds: [],
        message: 'Missing group',
        scheduledAt: futureIso,
      }),
    });
    assert.equal(badRes.status, 400);

    const listRes = await fetch(`${ctx.baseUrl}/api/schedules`);
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.schedules.length, 2);

    const runRes = await fetch(`${ctx.baseUrl}/api/schedules/${createGroupJson.schedule.id}/run`, {
      method: 'POST',
    });
    assert.equal(runRes.status, 202);
    const runJson = await runRes.json();
    assert.equal(runJson.count, 1);
    assert.equal(runJson.schedule.status, 'completed');
    const rerun = await fetch(`${ctx.baseUrl}/api/schedules/${createGroupJson.schedule.id}/run`, { method: 'POST' });
    assert.equal(rerun.status, 409, 'a finished schedule is not sent twice');

    await new Promise((resolve) => setTimeout(resolve, 40));
    assert.equal(ctx.gateway.sent.length, 1);
    assert.equal(ctx.gateway.sent[0].jid, '120363012345678901@g.us');
    assert.equal(ctx.gateway.sent[0].content.caption, 'Tomorrow notice');
    assert.ok(Buffer.isBuffer(ctx.gateway.sent[0].content.image));

    const delRes = await fetch(`${ctx.baseUrl}/api/schedules/${createGroupJson.schedule.id}`, {
      method: 'DELETE',
    });
    assert.equal(delRes.status, 200);
    const afterDelList = await (await fetch(`${ctx.baseUrl}/api/schedules`)).json();
    assert.equal(afterDelList.schedules.length, 1);

    // Safe background member-add queue endpoints
    assert.ok(healthJson.features.includes('safe-group-members'));
    const startAddRes = await fetch(`${ctx.baseUrl}/api/groups/add-members/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: ['120363012345678901@g.us', '120363012345678902@g.us'],
        targetLabels: {
          '120363012345678901@g.us': 'OneSky Zone A',
          '120363012345678902@g.us': 'OneSky VIP Support',
        },
        phones: '01712345678\t+8801812345678',
        minDelaySeconds: 0,
        maxDelaySeconds: 0,
      }),
    });
    assert.equal(startAddRes.status, 202);
    const startAddJson = await startAddRes.json();
    assert.equal(startAddJson.batch.totalOperations, 4);

    await new Promise((resolve) => setTimeout(resolve, 50));
    const statusAddRes = await fetch(`${ctx.baseUrl}/api/groups/add-members/status`);
    assert.equal(statusAddRes.status, 200);
    const statusAddJson = await statusAddRes.json();
    assert.equal(statusAddJson.running, false);
    assert.equal(statusAddJson.activeBatch.status, 'completed');
    assert.equal(statusAddJson.activeBatch.addedCount, 4);

    // Update safe member-add settings (e.g. 250/day capacity for 200+ group days)
    const updMemSettingsRes = await fetch(`${ctx.baseUrl}/api/groups/add-members/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        minDelaySeconds: 10,
        maxDelaySeconds: 20,
        cooldownEvery: 5,
        cooldownSeconds: 30,
        dailyLimit: 250,
      }),
    });
    assert.equal(updMemSettingsRes.status, 200);
    const updMemSettingsJson = await updMemSettingsRes.json();
    assert.equal(updMemSettingsJson.settings.dailyLimit, 250);
    assert.equal(updMemSettingsJson.settings.cooldownSeconds, 30);

    // Verify 205 group IDs are accepted without hitting low caps
    const manyGroups = Array.from({ length: 205 }, (_, i) => `12036301234567${String(i).padStart(4, '0')}@g.us`);
    const manyStartRes = await fetch(`${ctx.baseUrl}/api/groups/add-members/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        groupIds: manyGroups,
        phones: '01712345678',
        minDelaySeconds: 0,
        maxDelaySeconds: 0,
        cooldownEvery: 0,
      }),
    });
    assert.equal(manyStartRes.status, 202);
    const manyStartJson = await manyStartRes.json();
    assert.equal(manyStartJson.batch.totalOperations, 205);
    let afterManyStatus = null;
    for (let attempt = 0; attempt < 40; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      afterManyStatus = await (await fetch(`${ctx.baseUrl}/api/groups/add-members/status`)).json();
      if (!afterManyStatus.running) break;
    }
    assert.equal(afterManyStatus.running, false);
    assert.equal(afterManyStatus.activeBatch.addedCount, 205);

    // Static assets, URL media schedules, CORS origin protection, and SSE snapshot stream
    const cssRes = await fetch(`${ctx.baseUrl}/assets/styles.css`);
    assert.equal(cssRes.status, 200);
    const jsRes = await fetch(`${ctx.baseUrl}/assets/app.js`);
    assert.equal(jsRes.status, 200);

    const urlSchedRes = await fetch(`${ctx.baseUrl}/api/schedules`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        targetType: 'single',
        phone: '01712345678',
        message: 'PDF link',
        media: [{ url: 'https://example.com/offer.pdf', fileName: 'offer.pdf' }],
        scheduledAt: futureIso,
      }),
    });
    assert.equal(urlSchedRes.status, 201);
    const urlSchedJson = await urlSchedRes.json();
    assert.equal(urlSchedJson.schedule.mediaSummary[0].url, 'https://example.com/offer.pdf');

    const crossOriginMutRes = await fetch(`${ctx.baseUrl}/api/send`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
      body: JSON.stringify({ phone: '01712345678', message: 'Hi' }),
    });
    assert.equal(crossOriginMutRes.status, 403);

    const sseCtrl = new AbortController();
    const sseRes = await fetch(`${ctx.baseUrl}/api/events`, { signal: sseCtrl.signal });
    assert.equal(sseRes.status, 200);
    assert.match(sseRes.headers.get('content-type'), /text\/event-stream/i);
    const reader = sseRes.body.getReader();
    const firstChunk = await reader.read();
    const sseText = new TextDecoder().decode(firstChunk.value);
    assert.match(sseText, /event: snapshot/);
    sseCtrl.abort();
  } finally {
    await ctx.close();
  }
});

test('HTTP API exposes version metadata and GitHub auto-update endpoints securely', async () => {
  let applyCalls = 0;
  let updateAvailable = true;
  const ctx = await startTestServer({
    apiKey: 'upd-secret',
    githubRepo: 'rabopnik/whatsapp-gateway',
    checkUpdatesFn: async ({ currentVersion, githubRepo }) => ({
      configured: Boolean(githubRepo),
      source: 'github_release',
      githubRepo,
      currentVersion,
      latestVersion: updateAvailable ? '9.9.9' : currentVersion,
      updateAvailable,
      releaseNotes: 'Performance boost',
      downloadUrl: 'https://api.github.com/repos/rabopnik/whatsapp-gateway/zipball',
    }),
    applyUpdateFn: async () => {
      applyCalls += 1;
      return { pid: 4321 };
    },
  });

  try {
    const unauthVer = await fetch(`${ctx.baseUrl}/api/version`);
    assert.equal(unauthVer.status, 401);

    const verRes = await fetch(`${ctx.baseUrl}/api/version`, {
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(verRes.status, 200);
    const verJson = await verRes.json();
    assert.equal(verJson.name, 'whatsapp-gateway');
    assert.equal(verJson.githubRepo, 'rabopnik/whatsapp-gateway');
    assert.equal(verJson.updateConfigured, true);
    assert.equal(verJson.autoUpdate, true);

    const checkRes = await fetch(`${ctx.baseUrl}/api/update/check`, {
      method: 'POST',
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(checkRes.status, 200);
    const checkJson = await checkRes.json();
    assert.equal(checkJson.updateAvailable, true);
    assert.equal(checkJson.latestVersion, '9.9.9');

    const applyRes = await fetch(`${ctx.baseUrl}/api/update/apply`, {
      method: 'POST',
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(applyRes.status, 202);
    const applyJson = await applyRes.json();
    assert.equal(applyJson.updating, true);
    assert.equal(applyJson.pid, 4321);
    assert.equal(applyCalls, 1);

    updateAvailable = false;
    const noopApplyRes = await fetch(`${ctx.baseUrl}/api/update/apply`, {
      method: 'POST',
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(noopApplyRes.status, 200);
    const noopApplyJson = await noopApplyRes.json();
    assert.equal(noopApplyJson.updating, false);
    assert.equal(applyCalls, 1);

    // Live chat endpoints
    const chatsRes = await fetch(`${ctx.baseUrl}/api/chats`, {
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(chatsRes.status, 200);
    const chatsJson = await chatsRes.json();
    assert.equal(chatsJson.ok, true);
    assert.ok(Array.isArray(chatsJson.chats));
    assert.ok(chatsJson.chats.some((c) => c.jid === '120363012345678901@g.us'));

    const sendChatRes = await fetch(
      `${ctx.baseUrl}/api/chats/${encodeURIComponent('120363012345678901@g.us')}/send`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'x-api-key': 'upd-secret' },
        body: JSON.stringify({ message: 'Live reply test' }),
      },
    );
    assert.equal(sendChatRes.status, 200);
    const sendChatJson = await sendChatRes.json();
    assert.equal(sendChatJson.ok, true);
    assert.equal(sendChatJson.count, 1);

    const readRes = await fetch(
      `${ctx.baseUrl}/api/chats/${encodeURIComponent('120363012345678901@g.us')}/read`,
      { method: 'POST', headers: { 'x-api-key': 'upd-secret' } },
    );
    assert.equal(readRes.status, 200);

    // Queue pause/resume and invalid media ID validation
    const pauseRes = await fetch(`${ctx.baseUrl}/api/queue/pause`, {
      method: 'POST',
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(pauseRes.status, 200);
    assert.equal((await pauseRes.json()).stats.manualPaused, true);

    const resumeRes = await fetch(`${ctx.baseUrl}/api/queue/resume`, {
      method: 'POST',
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(resumeRes.status, 200);
    assert.equal((await resumeRes.json()).stats.manualPaused, false);

    const badMediaRes = await fetch(`${ctx.baseUrl}/api/chats/media/not-a-uuid`, {
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(badMediaRes.status, 400);

    // Media HTTP Range streaming (206 Partial Content) for inline video playback
    const sampleId = '12345678-1234-1234-1234-1234567890ab';
    ctx.gateway.getChatMedia = async (id) => (id === sampleId
      ? {
          id: sampleId,
          mimetype: 'video/mp4',
          fileName: 'clip.mp4',
          buffer: Buffer.from('0123456789'),
        }
      : null);

    const fullMediaRes = await fetch(`${ctx.baseUrl}/api/chats/media/${sampleId}`, {
      headers: { 'x-api-key': 'upd-secret' },
    });
    assert.equal(fullMediaRes.status, 200);
    assert.equal(fullMediaRes.headers.get('accept-ranges'), 'bytes');
    assert.equal(await fullMediaRes.text(), '0123456789');

    const rangeRes = await fetch(`${ctx.baseUrl}/api/chats/media/${sampleId}`, {
      headers: { 'x-api-key': 'upd-secret', Range: 'bytes=2-5' },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get('content-range'), 'bytes 2-5/10');
    assert.equal(await rangeRes.text(), '2345');

    const badRangeRes = await fetch(`${ctx.baseUrl}/api/chats/media/${sampleId}`, {
      headers: { 'x-api-key': 'upd-secret', Range: 'bytes=99-120' },
    });
    assert.equal(badRangeRes.status, 416);
  } finally {
    await ctx.close();
  }
});
