import fs from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { AuditLog } from '../src/audit.js';
import { AppDb } from '../src/app-db.js';
import { AuthService } from '../src/auth.js';
import { ChatStore, extractOutgoingPreview } from '../src/chat-store.js';
import { loadConfig } from '../src/config.js';
import { toBaileysMessageContent } from '../src/media.js';
import { MemberAddQueue } from '../src/member-add-queue.js';
import { MessageLog } from '../src/message-log.js';
import { GroupNotesStore } from '../src/notes.js';
import { MessageQueue } from '../src/queue.js';
import { MessageScheduler } from '../src/scheduler.js';
import { TemplateStore } from '../src/templates.js';
import { createApp } from '../src/server.js';
import { totpCode } from '../src/totp.js';

export async function startE2EServer({ connected = true, includeCorporateList = false, signedIn = true } = {}) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-e2e-'));
  let isConn = connected;
  let unlinked = false;
  const sent = [];
  const chatStore = new ChatStore(null);
  const samplePng = Buffer.from(
    '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
    'hex',
  );
  const seededImg = await chatStore.saveMediaBuffer({
    buffer: samplePng,
    mimetype: 'image/png',
    fileName: 'bandwidth-report.png',
    mediaType: 'image',
  });
  const seededPdf = await chatStore.saveMediaBuffer({
    buffer: Buffer.from('%PDF-1.4 mock report'),
    mimetype: 'application/pdf',
    fileName: 'Monthly_Capacity_Report.pdf',
    mediaType: 'document',
  });
  chatStore.recordMessage({
    jid: '120363012345678901@g.us',
    id: 'e2e-chat-1',
    fromMe: false,
    senderJid: '8801732546516@s.whatsapp.net',
    senderName: 'Fayed Hasan',
    text: 'Global service update confirmed for WhatsApp & Meta APIs.',
    mediaType: 'image',
    mediaId: seededImg.id,
    mimetype: seededImg.mimetype,
    sizeBytes: seededImg.sizeBytes,
    fileName: seededImg.fileName,
    timestamp: Date.now() - 120_000,
    incrementUnread: true,
  });
  chatStore.recordMessage({
    jid: '120363012345678901@g.us',
    id: 'e2e-chat-2',
    fromMe: false,
    senderJid: '8801776487189@s.whatsapp.net',
    senderName: 'Rokon',
    text: 'Client ticket #BN-001532 follow up ready.',
    quoted: {
      id: 'e2e-chat-1',
      senderName: 'Fayed Hasan',
      senderPhone: '8801732546516',
      text: 'Global service update confirmed for WhatsApp & Meta APIs.',
      mediaType: 'image',
      mediaId: seededImg.id,
    },
    timestamp: Date.now() - 60_000,
    incrementUnread: true,
  });
  chatStore.recordMessage({
    jid: '120363012345678901@g.us',
    id: 'e2e-chat-3',
    fromMe: false,
    senderJid: '8801711000122@s.whatsapp.net',
    senderName: 'Himel vai',
    text: '[Document: Monthly_Capacity_Report.pdf]',
    mediaType: 'document',
    mediaId: seededPdf.id,
    mimetype: seededPdf.mimetype,
    sizeBytes: seededPdf.sizeBytes,
    fileName: seededPdf.fileName,
    timestamp: Date.now() - 30_000,
    incrementUnread: false,
  });

  const baseGroups = [
    {
      id: '120363012345678901@g.us',
      subject: 'Gateway Zone A',
      size: 42,
      announce: false,
      restrict: false,
      memberAddMode: false,
      joinApprovalMode: false,
      isCommunity: false,
      isCommunityAnnounce: false,
      isAdmin: true,
      canAddMembers: true,
    },
    {
      id: '120363012345678902@g.us',
      subject: 'Gateway Zone B VIP',
      size: 19,
      announce: true,
      restrict: true,
      memberAddMode: false,
      joinApprovalMode: false,
      isCommunity: false,
      isCommunityAnnounce: false,
      isAdmin: true,
      canAddMembers: true,
    },
  ];
  const extraCorporateGroups = includeCorporateList
    ? [
        {
          id: '120363012345678903@g.us',
          subject: 'Essential D',
          size: 15,
          announce: false,
          restrict: false,
          memberAddMode: false,
          joinApprovalMode: false,
          isCommunity: false,
          isCommunityAnnounce: false,
          isAdmin: true,
          canAddMembers: true,
        },
        {
          id: '120363012345678904@g.us',
          subject: 'IncomIT Support',
          size: 23,
          announce: false,
          restrict: false,
          memberAddMode: false,
          joinApprovalMode: false,
          isCommunity: false,
          isCommunityAnnounce: false,
          isAdmin: true,
          canAddMembers: true,
        },
        {
          id: '120363012345678905@g.us',
          subject: 'Corporate Client Dhaka',
          size: 31,
          announce: false,
          restrict: false,
          memberAddMode: false,
          joinApprovalMode: false,
          isCommunity: false,
          isCommunityAnnounce: false,
          isAdmin: true,
          canAddMembers: true,
        },
      ]
    : [];

  const gateway = {
    sent,
    isConnected: () => isConn,
    getStatus: () => ({
      status: isConn ? 'connected' : 'qr',
      connected: isConn,
      user: isConn ? { id: '8801404090765:13@s.whatsapp.net', name: 'Gateway E2E' } : null,
      hasQr: !isConn,
      lastError: null,
    }),
    getQr: () => (isConn
      ? { status: 'connected', qr: null, qrDataUrl: null, qrBuffer: null }
      : {
          status: 'qr',
          qr: 'e2e-mock-qr',
          qrDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
          qrBuffer: Buffer.from('qr'),
        }),
    async sendContent(jid, content, { replyToMessageId = null, forwarded = false } = {}) {
      sent.push({ jid, content, replyToMessageId, forwarded });
      const id = `e2e-msg-${sent.length}`;
      const preview = extractOutgoingPreview(content);
      let savedMedia = null;
      if (preview.buffer && preview.mediaType !== 'text') {
        savedMedia = await chatStore.saveMediaBuffer({
          buffer: preview.buffer,
          mimetype: preview.mimetype || 'application/octet-stream',
          fileName: preview.fileName || 'file',
          mediaType: preview.mediaType,
        });
      }
      const origQuoted = replyToMessageId ? chatStore.getMessageById(jid, replyToMessageId) : null;
      chatStore.recordMessage({
        jid,
        id,
        fromMe: true,
        text: preview.text,
        mediaType: preview.mediaType,
        mediaId: savedMedia?.id || null,
        mimetype: savedMedia?.mimetype || preview.mimetype || null,
        sizeBytes: savedMedia?.sizeBytes ?? null,
        fileName: savedMedia?.fileName || preview.fileName || null,
        quoted: origQuoted ? {
          id: origQuoted.id,
          senderName: origQuoted.senderName,
          senderPhone: origQuoted.senderPhone,
          text: origQuoted.text,
          mediaType: origQuoted.mediaType,
          mediaId: origQuoted.mediaId || null,
        } : null,
        forwarded: Boolean(forwarded),
        timestamp: Date.now(),
        incrementUnread: false,
      });
      return { messageId: id };
    },
    async sendText(jid, text, opts = {}) {
      return this.sendContent(jid, { text }, opts);
    },
    async sendReaction(jid, messageId, emoji) {
      return chatStore.recordReaction({ jid, messageId, emoji, senderJid: 'me' });
    },
    async forwardChatMessage({ fromJid, messageId, toJids }) {
      const orig = chatStore.getMessageById(fromJid, messageId);
      if (!orig) throw new Error('Original message not found.');
      const results = [];
      for (const targetJid of toJids) {
        const res = await this.sendText(targetJid, orig.text || '[Forwarded]', { forwarded: true });
        results.push({ jid: targetJid, messageId: res.messageId });
      }
      return results;
    },
    getChatMedia: (mediaId) => chatStore.readMediaBuffer(mediaId),
    async getProfilePicture(jid) {
      if (jid === '120363012345678901@g.us' || jid === '8801732546516@s.whatsapp.net') {
        return { buffer: samplePng, contentType: 'image/png' };
      }
      return null;
    },
    async getMyProfilePicture() {
      return { buffer: samplePng, contentType: 'image/png' };
    },
    getChatName: (jid) => baseGroups.find((g) => g.id === jid)?.subject || '',
    getChatMessage: (jid, id) => chatStore.getMessageById(jid, id),
    getChatSummary: () => chatStore.getSummary(),
    getChatMessages: (jid, opts) => chatStore.getMessages(jid, opts),
    markChatRead: (jid) => chatStore.markRead(jid),
    async syncChatHistory(jid, count = 50) {
      chatStore.recordMessage({
        jid,
        id: 'e2e-older-1',
        fromMe: false,
        senderJid: '8801732546516@s.whatsapp.net',
        senderName: 'Fayed Hasan',
        text: 'Older synced history message from phone',
        timestamp: Date.now() - 3600_000,
        incrementUnread: false,
      });
      return { requested: true, jid, count, anchorId: 'e2e-chat-1', requestId: 'e2e-pdo-1' };
    },
    async syncAllData() {
      const groups = await this.listGroups();
      return {
        groupsCount: groups.length,
        listsCount: this.getLists().length,
        resolvedLids: 1,
        historyRequested: 1,
        chatCount: chatStore.getSummary().chatCount,
        totalMessages: chatStore.getSummary().totalMessages,
      };
    },
    listChats: ({ groups = [], limit = 250 } = {}) => chatStore.listChats({
      groups,
      lists: includeCorporateList
        ? [{
            id: 'corp-list-1',
            name: 'corporate',
            color: 2,
            predefinedId: null,
            chatIds: ['120363012345678903@g.us', '120363012345678904@g.us'],
          }]
        : [],
      limit,
    }),
    getInbox: (limit = 30) => [
      {
        id: 'e2e-in-1',
        from: '8801711000001@s.whatsapp.net',
        fromPhone: '8801711000001',
        isGroup: false,
        pushName: 'Rahim E2E',
        text: 'Bill payment confirmed',
        mediaType: 'text',
      },
    ].slice(0, limit),
    async checkNumber(jid) {
      return { jid, exists: !jid.startsWith('880140404') };
    },
    async listGroups() {
      return unlinked ? [] : baseGroups.concat(extraCorporateGroups);
    },
    getLists() {
      if (!includeCorporateList) return [];
      return [
        {
          id: 'corp-list-1',
          name: 'corporate',
          color: 2,
          predefinedId: null,
          chatIds: ['120363012345678903@g.us', '120363012345678904@g.us'],
        },
      ];
    },
    async syncLists() {
      return this.getLists();
    },
    async addSingleGroupMember(_groupJid, participantJid) {
      const phone = participantJid.split('@')[0];
      if (phone.endsWith('403')) {
        return {
          jid: participantJid,
          phone,
          status: '403',
          ok: false,
          privacyRestricted: true,
          waActionSent: true,
          message: 'Privacy restricted (invite required)',
        };
      }
      return {
        jid: participantJid,
        phone,
        status: '200',
        ok: true,
        waActionSent: true,
        message: 'Added',
      };
    },
    async addGroupMembers(groupJid, participantJids) {
      const members = [];
      for (const jid of participantJids) {
        members.push(await this.addSingleGroupMember(groupJid, jid));
      }
      return {
        groupId: groupJid,
        addedCount: members.filter((m) => m.status === '200').length,
        alreadyInGroupCount: 0,
        invitedCount: 0,
        failedCount: members.filter((m) => m.status !== '200').length,
        members,
      };
    },
    async getGroupInviteLink(groupJid) {
      return { groupId: groupJid, code: 'E2ECODE', url: 'https://chat.whatsapp.com/E2ECODE' };
    },
    async requestPairingCode(phone) {
      if (isConn) throw new Error('WhatsApp is already connected.');
      const suffix = String(phone).slice(-4).padStart(4, '0');
      return { code: `E2EC${suffix}`, formattedCode: `E2EC-${suffix}` };
    },
    async logout() {
      isConn = false;
      unlinked = true;
      await chatStore.clear();
    },
  };

  const db = new AppDb();
  const messageLog = new MessageLog({ db });
  const queue = new MessageQueue({
    onFinished: (job) => messageLog.recordJob(job, gateway.getChatName(job.jid)),
    sendFn: (job) => (job._mediaPayload
      ? gateway.sendContent(job.jid, toBaileysMessageContent(job._mediaPayload, job.message))
      : gateway.sendText(job.jid, job.message)),
    minDelayMs: 0,
    maxDelayMs: 0,
    dailyLimit: 500,
    sleepFn: () => new Promise((resolve) => setTimeout(resolve, 5)),
  });

  const config = loadConfig({
    DEFAULT_COUNTRY_CODE: '880',
    MIN_DELAY_MS: '0',
    MAX_DELAY_MS: '0',
    DAILY_LIMIT: '500',
    SETTINGS_FILE: path.join(tmpDir, 'settings.json'),
    USERS_FILE: path.join(tmpDir, 'users.json'),
    AUDIT_LOG_FILE: path.join(tmpDir, 'audit.jsonl'),
    NOTES_FILE: path.join(tmpDir, 'group-notes.json'),
    SCHEDULES_FILE: path.join(tmpDir, 'schedules.json'),
    MEMBER_ADD_LOG_FILE: path.join(tmpDir, 'member-adds.json'),
    MEMBER_ADD_MIN_DELAY_MS: '0',
    MEMBER_ADD_MAX_DELAY_MS: '0',
    MEMBER_ADD_DAILY_LIMIT: '250',
    MEMBER_ADD_COOLDOWN_EVERY: '5',
    MEMBER_ADD_COOLDOWN_MS: '0',
  });

  const notesStore = new GroupNotesStore(config.notesFile);
  const scheduler = new MessageScheduler({
    schedulesFile: config.schedulesFile,
    queue,
    isReadyFn: () => gateway.isConnected(),
    tickIntervalMs: 60_000,
  });
  const memberAddQueue = new MemberAddQueue({
    gateway,
    logFile: config.memberAddLogFile,
    minDelayMs: 0,
    maxDelayMs: 0,
    dailyLimit: 250,
    cooldownEvery: 5,
    cooldownMs: 0,
    sleepFn: async () => {},
  });

  const auth = new AuthService({ db });
  const audit = new AuditLog({ db });
  let sessionToken = '';
  if (signedIn) {
    const { ticket, secret } = await auth.setup({ username: 'admin', password: 'e2e-password' });
    sessionToken = (await auth.verify({ ticket, code: totpCode(secret), ip: '127.0.0.1' })).token;
  }

  const app = createApp({ auth, audit, messageLog, templates: new TemplateStore({ db }), gateway, queue, config, notesStore, scheduler, memberAddQueue });
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  return {
    baseUrl,
    gateway,
    messageLog,
    queue,
    /** Open the dashboard already signed in, on the Chats page. */
    async open(page) {
      await page.context().addCookies([{ name: 'whatsapp_gateway_session', value: sessionToken, url: baseUrl }]);
      await page.goto(baseUrl, { waitUntil: 'domcontentloaded' });
      await page.locator('#tab-dashboard').waitFor();
      await page.locator('.nav-btn[data-tab="chats"]').click();
    },
    async close() {
      scheduler.stop();
      await memberAddQueue.stop();
      queue.stop();
      app.closeStreams?.();
      server.closeAllConnections?.();
      await new Promise((resolve) => server.close(resolve));
      db.close();
      await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
    },
  };
}

