import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { MemberAddQueue } from '../src/member-add-queue.js';
import { WhatsAppGateway } from '../src/whatsapp.js';

test('MemberAddQueue executes one-by-one, applies cooldown, stops on 401 per group & 429 globally, and persists daily quota', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-madd-test-'));
  const logFile = path.join(tmpDir, 'member-adds.json');
  const calls = [];
  const sleeps = [];

  const gateway = {
    isConnected: () => true,
    async addSingleGroupMember(groupJid, participantJid) {
      calls.push({ groupJid, participantJid });
      if (groupJid === 'g-nonadmin@g.us') {
        return {
          jid: participantJid,
          phone: participantJid.split('@')[0],
          status: '401',
          ok: false,
          groupDenied: true,
          waActionSent: true,
          message: 'Not group admin',
        };
      }
      if (participantJid.startsWith('8801700000002')) {
        return {
          jid: participantJid,
          phone: participantJid.split('@')[0],
          status: '403',
          ok: false,
          privacyRestricted: true,
          waActionSent: true,
          message: 'Privacy restricted',
        };
      }
      if (participantJid.startsWith('8801700000099')) {
        return {
          jid: participantJid,
          phone: participantJid.split('@')[0],
          status: '429',
          ok: false,
          rateLimited: true,
          waActionSent: true,
          message: 'Rate limited',
        };
      }
      return {
        jid: participantJid,
        phone: participantJid.split('@')[0],
        status: '200',
        ok: true,
        waActionSent: true,
        message: 'Added',
      };
    },
  };

  try {
    const queue = new MemberAddQueue({
      gateway,
      logFile,
      minDelayMs: 5000,
      maxDelayMs: 5000,
      dailyLimit: 5,
      cooldownEvery: 2,
      cooldownMs: 10_000,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    await queue.startBatch({
      groups: [
        { jid: 'g-admin@g.us', subject: 'Admin Group' },
        { jid: 'g-nonadmin@g.us', subject: 'Non-Admin Group' },
      ],
      participants: [
        '8801700000001@s.whatsapp.net',
        '8801700000002@s.whatsapp.net',
      ],
    });
    await queue._runningPromise;

    const st = await queue.getStatus();
    assert.equal(st.activeBatch.status, 'completed');
    assert.equal(st.activeBatch.addedCount, 1);
    assert.equal(st.activeBatch.failedCount, 2);
    assert.equal(st.activeBatch.skippedCount, 1);
    assert.deepEqual(st.activeBatch.privacy403Phones, ['8801700000002']);
    // 2 WA calls on g-admin + only 1 WA call on g-nonadmin (second skipped!)
    assert.equal(calls.length, 3);
    // Cooldown fired after 2nd WA action; breaks immediately when last group returns 401
    assert.deepEqual(sleeps, [5000, 15000]);
    assert.equal(st.dailyAddCount, 3);

    // Reload from disk and verify daily count persists
    const reloaded = new MemberAddQueue({
      gateway,
      logFile,
      dailyLimit: 5,
      sleepFn: async () => {},
    });
    const stReloaded = await reloaded.getStatus();
    assert.equal(stReloaded.dailyAddCount, 3);
    assert.equal(stReloaded.dailyAddRemaining, 2);

    // Rate limit 429 halts batch immediately before reaching remaining participants
    calls.length = 0;
    await reloaded.startBatch({
      groups: [{ jid: 'g-admin@g.us', subject: 'Admin Group' }],
      participants: [
        '8801700000099@s.whatsapp.net',
        '8801700000003@s.whatsapp.net',
      ],
      minDelayMs: 0,
      maxDelayMs: 0,
    });
    await reloaded._runningPromise;

    const after429 = await reloaded.getStatus();
    assert.equal(after429.activeBatch.status, 'rate_limited');
    assert.equal(calls.length, 1);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('WhatsAppGateway.addSingleGroupMember skips non-WA, already-in-group, and sends 403 add_request GroupInvite card', async () => {
  const sentMessages = [];
  const updateCalls = [];
  const gw = new WhatsAppGateway({ authDir: os.tmpdir(), printTerminalQr: false });
  gw.status = 'connected';
  gw.sock = {
    user: { id: '8801900000000:1@s.whatsapp.net', lid: '99999@lid' },
    async onWhatsApp(jid) {
      if (jid.startsWith('880140404')) return [{ jid, exists: false }];
      return [{ jid, exists: true }];
    },
    async groupMetadata() {
      return {
        id: '120363012345678901@g.us',
        subject: 'OneSky ISP Group',
        memberAddMode: false,
        participants: [
          { id: '99999@lid', admin: 'admin' },
          { id: '11111@lid', phoneNumber: '8801799999999@s.whatsapp.net', admin: null },
        ],
      };
    },
    async groupParticipantsUpdate(groupJid, participants, action) {
      updateCalls.push({ groupJid, participants, action });
      if (participants[0].startsWith('8801700000403')) {
        return [{
          status: '403',
          jid: '22222@lid',
          content: {
            tag: 'participant',
            attrs: { jid: '22222@lid', error: '403' },
            content: [{ tag: 'add_request', attrs: { code: 'INVITE_CODE_403', expiration: '1800000000' } }],
          },
        }];
      }
      return [{ status: '200', jid: participants[0] }];
    },
    async sendMessage(jid, content) {
      sentMessages.push({ jid, content });
      return { key: { id: 'inv-1' } };
    },
  };

  // 404 Not on WhatsApp -> skipped before groupParticipantsUpdate
  const r404 = await gw.addSingleGroupMember('120363012345678901@g.us', '8801404040000@s.whatsapp.net');
  assert.equal(r404.status, '404');
  assert.equal(r404.waActionSent, false);

  // 409 Already in group via LID phoneNumber -> skipped before groupParticipantsUpdate
  const r409 = await gw.addSingleGroupMember('120363012345678901@g.us', '8801799999999@s.whatsapp.net');
  assert.equal(r409.status, '409');
  assert.equal(r409.waActionSent, false);
  assert.equal(updateCalls.length, 0);

  // 403 Privacy + sendInviteOn403 sends native GroupInvite card with add_request code
  const r403 = await gw.addSingleGroupMember('120363012345678901@g.us', '8801700000403@s.whatsapp.net', {
    sendInviteOn403: true,
  });
  assert.equal(r403.status, '403-invited');
  assert.equal(r403.invited, true);
  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].jid, '8801700000403@s.whatsapp.net');
  assert.equal(sentMessages[0].content.groupInvite.inviteCode, 'INVITE_CODE_403');
  assert.equal(sentMessages[0].content.groupInvite.subject, 'OneSky ISP Group');

  // Verify checkNumber caching skips duplicate onWhatsApp queries when adding same contact across many groups
  let onWaCalls = 0;
  gw.sock.onWhatsApp = async (jid) => {
    onWaCalls += 1;
    return [{ jid, exists: true }];
  };
  await gw.checkNumber('8801755555555@s.whatsapp.net', { useCache: true });
  await gw.checkNumber('8801755555555@s.whatsapp.net', { useCache: true });
  assert.equal(onWaCalls, 1);
});

test('MemberAddQueue checkpoints remaining groups on daily limit and resumes cleanly after reload', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-madd-resume-'));
  const logFile = path.join(tmpDir, 'member-adds.json');
  const calls = [];

  const gateway = {
    isConnected: () => true,
    async addSingleGroupMember(groupJid, participantJid) {
      calls.push({ groupJid, participantJid });
      return {
        jid: participantJid,
        phone: participantJid.split('@')[0],
        status: '200',
        ok: true,
        waActionSent: true,
        message: 'Added',
      };
    },
  };

  try {
    const q1 = new MemberAddQueue({
      gateway,
      logFile,
      minDelayMs: 0,
      maxDelayMs: 0,
      dailyLimit: 1,
      cooldownEvery: 0,
      sleepFn: async () => {},
    });

    await q1.startBatch({
      groups: [
        { jid: 'g-1@g.us', subject: 'Group 1' },
        { jid: 'g-2@g.us', subject: 'Group 2' },
      ],
      participants: ['8801700000001@s.whatsapp.net'],
    });
    await q1._runningPromise;

    const st1 = await q1.getStatus();
    assert.equal(st1.activeBatch.status, 'daily_limit');
    assert.equal(st1.activeBatch.canResume, true);
    assert.equal(st1.activeBatch.remainingGroupCount, 1);
    assert.deepEqual(calls.map((c) => c.groupJid), ['g-1@g.us']);

    // Reload fresh instance with higher daily cap and resume remaining groups
    const q2 = new MemberAddQueue({
      gateway,
      logFile,
      minDelayMs: 0,
      maxDelayMs: 0,
      dailyLimit: 5,
      cooldownEvery: 0,
      sleepFn: async () => {},
    });
    const stBeforeResume = await q2.getStatus();
    assert.equal(stBeforeResume.activeBatch.canResume, true);
    await q2.resumeLastBatch();
    await q2._runningPromise;

    const stAfterResume = await q2.getStatus();
    assert.equal(stAfterResume.activeBatch.status, 'completed');
    assert.equal(stAfterResume.activeBatch.canResume, false);
    assert.deepEqual(calls.map((c) => c.groupJid), ['g-1@g.us', 'g-2@g.us']);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
