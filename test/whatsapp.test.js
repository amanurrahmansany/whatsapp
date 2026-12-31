import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DisconnectReason } from '@whiskeysockets/baileys';
import { createBaileysLogger, installLibsignalLogFilter, MemoryTtlCache, WhatsAppGateway } from '../src/whatsapp.js';

function createFakeSocket() {
  const ev = new EventEmitter();
  const sentMessages = [];
  let ended = false;
  let loggedOut = false;

  return {
    ev,
    sentMessages,
    user: { id: '8801700000001@s.whatsapp.net', name: 'OneSky Test' },
    get ended() {
      return ended;
    },
    get loggedOut() {
      return loggedOut;
    },
    async sendMessage(jid, content) {
      sentMessages.push({ jid, content });
      return { key: { id: `fake-${sentMessages.length}` } };
    },
    async onWhatsApp(jid) {
      return [{ jid, exists: true }];
    },
    async requestPairingCode(phone) {
      return phone ? 'ABCD1234' : '';
    },
    async groupParticipantsUpdate(_jid, participants, _action) {
      return participants.map((p, idx) => ({
        jid: p,
        status: p === '8801711000002@s.whatsapp.net' || idx === 1 ? '403' : '200',
      }));
    },
    async groupInviteCode() {
      return 'INVITECODE123';
    },
    async groupFetchAllParticipating() {
      return {
        '120363012345678902@g.us': {
          id: '120363012345678902@g.us',
          subject: 'Zebra Support',
          size: 12,
          announce: true,
          restrict: false,
          isCommunity: false,
          isCommunityAnnounce: false,
          participants: [{ id: '8801700000001@s.whatsapp.net', admin: 'admin' }],
        },
        '120363012345678901@g.us': {
          id: '120363012345678901@g.us',
          subject: 'Alpha OneSky Notice',
          participants: [{ id: '1' }, { id: '2' }],
          announce: false,
          restrict: false,
          isCommunity: false,
          isCommunityAnnounce: false,
        },
      };
    },
    async logout() {
      loggedOut = true;
    },
    async end() {
      ended = true;
    },
  };
}

test('WhatsAppGateway handles QR generation, open connection, sendText, and webhook forwarding', async () => {
  const authDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-gw-test-'));
  const fakeSock = createFakeSocket();
  const webhookCalls = [];

  const gateway = new WhatsAppGateway({
    authDir,
    webhookUrl: 'http://127.0.0.1:9999/hook',
    socketFactory: () => fakeSock,
    authStateFactory: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
    fetchVersionFn: async () => ({ version: [2, 3000, 1] }),
    qrModule: {
      toDataURL: async (qr) => `data:image/png;base64,${Buffer.from(qr).toString('base64')}`,
      toBuffer: async (qr) => Buffer.from(qr),
    },
    fetchFn: async (url, opts) => {
      webhookCalls.push({ url, body: JSON.parse(opts.body) });
      return { ok: true };
    },
  });

  await gateway.start();
  assert.equal(gateway.getStatus().status, 'connecting');

  fakeSock.ev.emit('connection.update', { qr: 'qr-secret-123' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gateway.getStatus().status, 'qr');
  assert.equal(gateway.getQr().qr, 'qr-secret-123');
  assert.ok(gateway.getQr().qrBuffer instanceof Buffer);

  const pair = await gateway.requestPairingCode('8801712345678');
  assert.equal(pair.code, 'ABCD1234');
  assert.equal(pair.formattedCode, 'ABCD-1234');

  fakeSock.ev.emit('connection.update', { connection: 'open' });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gateway.isConnected(), true);
  assert.equal(gateway.getQr().qr, null);
  assert.equal(gateway.getStatus().user.name, 'OneSky Test');

  const sent = await gateway.sendText('8801712345678@s.whatsapp.net', 'Hello OneSky');
  assert.equal(sent.messageId, 'fake-1');

  const sentMedia = await gateway.sendContent('8801712345678@s.whatsapp.net', {
    document: Buffer.from('%PDF'),
    mimetype: 'application/pdf',
    fileName: 'bill.pdf',
  });
  assert.equal(sentMedia.messageId, 'fake-2');
  assert.equal(fakeSock.sentMessages[1].content.fileName, 'bill.pdf');

  const check = await gateway.checkNumber('8801712345678@s.whatsapp.net');
  assert.equal(check.exists, true);

  const groups = await gateway.listGroups();
  assert.equal(groups.length, 2);
  assert.equal(groups[0].subject, 'Alpha OneSky Notice');
  assert.equal(groups[0].size, 2);
  assert.equal(groups[0].isAdmin, false);
  assert.equal(groups[1].subject, 'Zebra Support');
  assert.equal(groups[1].announce, true);
  assert.equal(groups[1].isAdmin, true);

  const addRes = await gateway.addGroupMembers('120363012345678902@g.us', [
    '8801711000001@s.whatsapp.net',
    '8801711000002@s.whatsapp.net',
    '8801711000001@s.whatsapp.net',
  ]);
  assert.equal(addRes.addedCount, 1);
  assert.equal(addRes.failedCount, 1);
  assert.equal(addRes.members[1].status, '403');

  const inv = await gateway.getGroupInviteLink('120363012345678902@g.us');
  assert.equal(inv.url, 'https://chat.whatsapp.com/INVITECODE123');

  // Incoming message webhook forwarding
  fakeSock.ev.emit('messages.upsert', {
    type: 'notify',
    messages: [
      {
        key: { remoteJid: '8801712345678@s.whatsapp.net', fromMe: false, id: 'in-1' },
        pushName: 'Rahim',
        messageTimestamp: 1700000000,
        message: { conversation: 'Net slow hosse' },
      },
    ],
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(webhookCalls.length, 1);
  assert.equal(webhookCalls[0].body.text, 'Net slow hosse');
  assert.equal(webhookCalls[0].body.pushName, 'Rahim');
  assert.equal(gateway.getInbox().length, 1);
  assert.equal(gateway.getInbox()[0].text, 'Net slow hosse');

  // LoggedOut stops without auto-reconnect loop
  fakeSock.ev.emit('connection.update', {
    connection: 'close',
    lastDisconnect: { error: { output: { statusCode: DisconnectReason.loggedOut }, message: 'Logged out' } },
  });
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(gateway.getStatus().status, 'logged_out');
  assert.equal(gateway.isConnected(), false);

  await gateway.stop();
  await fs.rm(authDir, { recursive: true, force: true });
});

test('createBaileysLogger suppresses transient decryption-retry noise unless debug', () => {
  const logged = [];
  const makeStub = () => ({
    level: 'error',
    child: () => makeStub(),
    trace: (o, m) => logged.push(['trace', o, m]),
    debug: (o, m) => logged.push(['debug', o, m]),
    info: (o, m) => logged.push(['info', o, m]),
    warn: (o, m) => logged.push(['warn', o, m]),
    error: (o, m) => logged.push(['error', o, m]),
  });

  const filtered = createBaileysLogger('error', makeStub()).child({ class: 'baileys' });
  filtered.error({ err: new Error('No session found to decrypt message') }, 'failed to decrypt message');
  filtered.error({}, 'transaction failed, rolling back');
  filtered.warn('Buffer timeout reached, auto-flushing');
  assert.equal(logged.length, 0);

  filtered.error({ err: new Error('Disk full') }, 'unexpected error');
  assert.equal(logged.length, 1);

  const debugLogger = createBaileysLogger('debug', makeStub());
  debugLogger.error({ err: new Error('No session found to decrypt message') }, 'failed to decrypt message');
  assert.equal(logged.length, 2);
});

test('MemoryTtlCache stores, bounds, and expires values', async () => {
  const cache = new MemoryTtlCache({ ttlMs: 30, maxEntries: 2 });
  cache.set('a', 1);
  cache.set('b', 2);
  cache.set('c', 3);
  assert.equal(cache.get('a'), undefined);
  assert.equal(cache.get('c'), 3);
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(cache.get('c'), undefined);
});

test('installLibsignalLogFilter suppresses libsignal SessionEntry dumps unless debug', () => {
  const calls = [];
  const fakeConsole = {
    info: (...args) => calls.push(['info', ...args]),
    warn: (...args) => calls.push(['warn', ...args]),
  };

  const restore = installLibsignalLogFilter({ level: 'error', consoleObj: fakeConsole });
  fakeConsole.info('Closing session:', { registrationId: 123 });
  fakeConsole.info('Opening session:', { registrationId: 456 });
  fakeConsole.warn('Closing open session in favor of incoming prekey bundle');
  fakeConsole.warn('[WhatsApp] Normal warning');
  assert.equal(calls.length, 1);
  assert.equal(calls[0][1], '[WhatsApp] Normal warning');

  restore();
  fakeConsole.info('Closing session:', { registrationId: 789 });
  assert.equal(calls.length, 2);
});

test('WhatsAppGateway syncs labels/lists, merges communities, and clears lists on logout', async () => {
  const authDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-gw-lists-'));
  const listsFile = path.join(authDir, 'wa-lists.json');
  const fakeSock = createFakeSocket();
  const keyUpdates = [];
  const resyncCalls = [];

  fakeSock.authState = {
    creds: { registered: true },
    keys: {
      set: async (data) => keyUpdates.push(data),
    },
  };
  fakeSock.resyncAppState = async (collections, isInitial) => {
    resyncCalls.push({ collections, isInitial });
    fakeSock.ev.emit('labels.edit', { id: 'corp-1', name: 'corporate', deleted: false });
    fakeSock.ev.emit('labels.association', {
      type: 'add',
      association: { type: 'label_jid', chatId: '120363012345678902@g.us', labelId: 'corp-1' },
    });
  };
  fakeSock.communityFetchAllParticipating = async () => ({
    '120363099999999999@g.us': {
      id: '120363099999999999@g.us',
      subject: 'Corporate Community',
      isCommunity: true,
      participants: [{ id: '8801700000001@s.whatsapp.net', admin: 'superadmin' }],
    },
  });

  const gateway = new WhatsAppGateway({
    authDir,
    listsFile,
    socketFactory: () => fakeSock,
    authStateFactory: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
    fetchVersionFn: async () => ({ version: [2, 3000, 1] }),
  });

  try {
    await gateway.start();
    fakeSock.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 20));

    const synced = await gateway.syncLists({ forceSnapshot: true });
    assert.equal(resyncCalls.length, 1);
    assert.deepEqual(resyncCalls[0].collections, ['regular', 'regular_high', 'regular_low']);
    assert.ok(keyUpdates.some((u) => u['app-state-sync-version']?.regular === null));
    assert.equal(synced.length, 1);
    assert.equal(synced[0].name, 'corporate');

    const groups = await gateway.listGroups();
    assert.equal(groups.length, 3);
    const comm = groups.find((g) => g.id === '120363099999999999@g.us');
    assert.equal(comm?.isCommunity, true);
    assert.equal(comm?.isAdmin, true);

    const events = [];
    gateway.subscribe((event) => events.push(event));
    gateway.chatStore.recordMessage({ jid: '8801700000001@s.whatsapp.net', messageId: 'm1', text: 'secret', timestamp: Date.now() });
    gateway.recentMessages = [{ text: 'secret' }];
    assert.ok(gateway.chatStore.listChats().length > 0);
    // Unlinked from the phone.
    fakeSock.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: Object.assign(new Error('Logged out'), { output: { statusCode: 401 } }) },
    });
    await new Promise((r) => setTimeout(r, 100));
    assert.ok(events.includes('account_removed'));
    assert.deepEqual(gateway.getLists(), []);
    assert.deepEqual(gateway.getCachedGroups(), []);
    assert.deepEqual(gateway.chatStore.listChats(), []);
    assert.deepEqual(gateway.recentMessages, []);

    gateway.recentMessages = [{ text: 'secret' }];
    gateway.lastGroupsSnapshot = groups;
    await gateway.logout();
    assert.deepEqual(gateway.getCachedGroups(), []);
    assert.deepEqual(gateway.recentMessages, []);
  } finally {
    await gateway.stop();
    await fs.rm(authDir, { recursive: true, force: true });
  }
});

test('WhatsAppGateway enables full history sync, unwraps ephemeral/deviceSent/caption docs, resolves LIDs, and syncs older history', async () => {
  const authDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-gw-sync-'));
  const fakeSock = createFakeSocket();
  let capturedSocketOpts = null;
  const fetchHistoryCalls = [];

  fakeSock.signalRepository = {
    lidMapping: {
      async getPNForLID(lid) {
        return lid === '3221225500746@lid' ? '8801711223344@s.whatsapp.net' : null;
      },
    },
  };
  fakeSock.fetchMessageHistory = async (count, key, ts) => {
    fetchHistoryCalls.push({ count, key, ts });
    return 'pdo-req-1';
  };

  const gateway = new WhatsAppGateway({
    authDir,
    chatHistoryFile: path.join(authDir, 'chat-history.json'),
    socketFactory: (opts) => {
      capturedSocketOpts = opts;
      return fakeSock;
    },
    authStateFactory: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
    fetchVersionFn: async () => ({ version: [2, 3000, 1] }),
  });

  try {
    await gateway.start();
    assert.equal(capturedSocketOpts.syncFullHistory, true);
    assert.equal(capturedSocketOpts.browser[1], 'Chrome');
    assert.equal(capturedSocketOpts.shouldSyncHistoryMessage({ syncType: 2 }), true);

    fakeSock.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 20));

    // Unwrap ephemeralMessage, documentWithCaptionMessage, and deviceSentMessage + LID resolution
    fakeSock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: '3221225500746@lid', remoteJidAlt: '8801711223344@s.whatsapp.net', fromMe: false, id: 'eph-1' },
          pushName: 'Maruf',
          messageTimestamp: 1700001000,
          message: {
            ephemeralMessage: {
              message: { conversation: 'Disappearing hello' },
            },
          },
        },
        {
          key: { remoteJid: '8801711223344@s.whatsapp.net', fromMe: true, id: 'dev-1' },
          messageTimestamp: 1700001050,
          message: {
            deviceSentMessage: {
              destinationJid: '8801711223344@s.whatsapp.net',
              message: {
                documentWithCaptionMessage: {
                  message: {
                    documentMessage: {
                      fileName: 'bill.pdf',
                      mimetype: 'application/pdf',
                      caption: 'Phone sent PDF',
                    },
                  },
                },
              },
            },
          },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 25));

    const marufMsgs = gateway.getChatMessages('8801711223344@s.whatsapp.net');
    assert.equal(marufMsgs.length, 2);
    assert.equal(marufMsgs[0].text, 'Disappearing hello');
    assert.equal(marufMsgs[1].text, 'Phone sent PDF');
    assert.equal(marufMsgs[1].fileName, 'bill.pdf');

    // Full history ingestion (ensure >150 messages are NOT truncated to 150)
    const bulkHistoryMsgs = [];
    for (let i = 0; i < 180; i += 1) {
      bulkHistoryMsgs.push({
        key: {
          remoteJid: i < 90 ? '120363012345678901@g.us' : '120363012345678902@g.us',
          fromMe: false,
          id: `hist-${i}`,
        },
        pushName: 'SyncUser',
        messageTimestamp: 1700000000 + i,
        message: { conversation: `History message ${i}` },
      });
    }
    fakeSock.ev.emit('messaging-history.set', {
      chats: [{ id: '120363012345678901@g.us', name: 'Alpha OneSky Notice' }],
      contacts: [{ id: '8801711223344@s.whatsapp.net', lid: '3221225500746@lid', name: 'Maruf Saved' }],
      messages: bulkHistoryMsgs,
      progress: 100,
    });

    assert.equal(gateway.getChatMessages('120363012345678901@g.us', { limit: 150 }).length, 90);
    assert.equal(gateway.getChatMessages('120363012345678902@g.us', { limit: 150 }).length, 90);

    // On-demand chat history sync uses oldest message anchor
    const histRes = await gateway.syncChatHistory('8801711223344@s.whatsapp.net', 50);
    assert.equal(histRes.requested, true);
    assert.equal(histRes.anchorId, 'eph-1');
    assert.equal(fetchHistoryCalls.length, 1);
    assert.equal(fetchHistoryCalls[0].key.remoteJid, '3221225500746@lid');

    // Full syncAllData refreshes groups, lists, and triggers on-demand history
    const syncRes = await gateway.syncAllData();
    assert.equal(syncRes.groupsCount, 2);
    assert.ok(syncRes.historyRequested >= 1);

    // Reverse LID mapping file inside authDir auto-resolves stored @lid chats & senderPhone on startup
    await fs.writeFile(
      path.join(authDir, 'lid-mapping-999888777666_reverse.json'),
      JSON.stringify('8801908454787'),
      'utf8',
    );
    gateway.chatStore.recordMessage({
      jid: '999888777666@lid',
      id: 'stored-lid-1',
      fromMe: false,
      senderJid: '999888777666@lid',
      senderName: 'Maruf',
      text: 'Stored before restart',
      timestamp: 1700003000,
    });
    const resolvedOnSync = await gateway._resolveStoredLids();
    assert.equal(resolvedOnSync, 1);
    const resolvedMsgs = gateway.getChatMessages('8801908454787@s.whatsapp.net');
    assert.equal(resolvedMsgs.length, 1);
    assert.equal(resolvedMsgs[0].senderPhone, '8801908454787');

    // Phone-sent DM (fromMe=true) with Baileys v7 remoteJidAlt=OUR_OWN_PHONE must route to recipient, NEVER self!
    fakeSock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: {
            remoteJid: '999888777666@lid',
            remoteJidAlt: '8801700000001@s.whatsapp.net', // senderAlt = OUR OWN phone in Baileys v7!
            fromMe: true,
            id: 'phone-dm-1',
          },
          messageTimestamp: 1700004000,
          message: {
            imageMessage: {
              caption: 'Sent from my phone',
              mimetype: 'image/jpeg',
              jpegThumbnail: Buffer.from('FFD8FFE0', 'hex'),
            },
          },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 25));
    const afterPhoneDm = gateway.getChatMessages('8801908454787@s.whatsapp.net');
    assert.equal(afterPhoneDm.length, 2);
    assert.equal(afterPhoneDm[1].id, 'phone-dm-1');
    assert.equal(afterPhoneDm[1].fromMe, true);
    assert.equal(afterPhoneDm[1].text, 'Sent from my phone');
    assert.ok(afterPhoneDm[1].thumbDataUrl?.startsWith('data:image/jpeg;base64,'));
    // Must NOT have misrouted into self-chat 8801700000001@s.whatsapp.net
    assert.equal(gateway.getChatMessages('8801700000001@s.whatsapp.net').length, 0);

    // Profile picture fetch caches hits and misses without spamming socket
    let picQueryCount = 0;
    fakeSock.profilePictureUrl = async (jid) => {
      picQueryCount += 1;
      return jid.startsWith('8801908454787') ? 'https://pps.whatsapp.net/sample.jpg' : undefined;
    };
    gateway.fetchFn = async () => ({
      ok: true,
      headers: { get: () => 'image/jpeg' },
      arrayBuffer: async () => Buffer.from('FFD8FFE0', 'hex'),
    });
    const pic1 = await gateway.getProfilePicture('8801908454787@s.whatsapp.net');
    const pic2 = await gateway.getProfilePicture('8801908454787@s.whatsapp.net');
    assert.ok(pic1?.buffer instanceof Buffer);
    assert.equal(pic2?.buffer.toString('hex'), pic1.buffer.toString('hex'));
    assert.equal(picQueryCount, 1);

    const miss1 = await gateway.getProfilePicture('8801700000009@s.whatsapp.net');
    const miss2 = await gateway.getProfilePicture('8801700000009@s.whatsapp.net');
    assert.equal(miss1, null);
    assert.equal(miss2, null);
    assert.equal(picQueryCount, 2);

    // Unwrap ptvMessage (video note), associatedChildMessage (album), botInvokeMessage & messages.update
    fakeSock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: '8801908454787@s.whatsapp.net', fromMe: true, id: 'ptv-1' },
          messageTimestamp: 1700004100,
          message: {
            associatedChildMessage: {
              message: {
                ptvMessage: {
                  caption: 'Live video note',
                  mimetype: 'video/mp4',
                  url: 'https://mmg.whatsapp.net/sample-ptv.enc',
                  jpegThumbnail: Buffer.from('FFD8FFE0', 'hex'),
                },
              },
            },
          },
        },
        {
          key: { remoteJid: '8801908454787@s.whatsapp.net', fromMe: true, id: 'bot-1' },
          messageTimestamp: 1700004110,
          message: {
            botInvokeMessage: {
              message: { conversation: 'Phone sent AI query' },
            },
          },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 25));

    fakeSock.ev.emit('messages.update', [
      {
        key: { remoteJid: '8801908454787@s.whatsapp.net', fromMe: true, id: 'bot-1' },
        update: {
          message: {
            editedMessage: {
              message: {
                protocolMessage: {
                  editedMessage: { conversation: 'Phone edited query' },
                },
              },
            },
          },
        },
      },
    ]);
    await new Promise((r) => setTimeout(r, 25));

    const mediaMsgs = gateway.getChatMessages('8801908454787@s.whatsapp.net');
    const ptvMsg = mediaMsgs.find((m) => m.id === 'ptv-1');
    const editedBotMsg = mediaMsgs.find((m) => m.id === 'bot-1');
    assert.equal(ptvMsg?.mediaType, 'video');
    assert.equal(ptvMsg?.fileName, 'video-note.mp4');
    assert.equal(ptvMsg?.text, 'Live video note');
    assert.equal(editedBotMsg?.text, 'Phone edited query');

    // Parse vCard phone numbers in contactMessage & coordinates in locationMessage
    fakeSock.ev.emit('messages.upsert', {
      type: 'notify',
      messages: [
        {
          key: { remoteJid: '8801908454787@s.whatsapp.net', fromMe: false, id: 'contact-1' },
          messageTimestamp: 1700004120,
          message: {
            contactMessage: {
              displayName: 'SOUMEN GUHA',
              vcard: 'BEGIN:VCARD\nVERSION:3.0\nFN:SOUMEN GUHA\nTEL;type=CELL;waid=8801711001122:+880 1711-001122\nEND:VCARD',
            },
          },
        },
        {
          key: { remoteJid: '8801908454787@s.whatsapp.net', fromMe: false, id: 'loc-1' },
          messageTimestamp: 1700004130,
          message: {
            locationMessage: {
              degreesLatitude: 23.8103,
              degreesLongitude: 90.4125,
              name: 'Dhaka Office',
              address: 'Dhaka, BD',
            },
          },
        },
      ],
    });
    await new Promise((r) => setTimeout(r, 25));
    const parsedMsgs = gateway.getChatMessages('8801908454787@s.whatsapp.net');
    const contactMsg = parsedMsgs.find((m) => m.id === 'contact-1');
    const locMsg = parsedMsgs.find((m) => m.id === 'loc-1');
    assert.equal(contactMsg?.mediaType, 'contact');
    assert.equal(contactMsg?.contacts?.[0]?.name, 'SOUMEN GUHA');
    assert.equal(contactMsg?.contacts?.[0]?.phones?.[0], '+880 1711-001122');
    assert.equal(locMsg?.mediaType, 'location');
    assert.equal(locMsg?.location?.lat, 23.8103);
    assert.equal(locMsg?.location?.lng, 90.4125);

    // Forwarding contact & location preserves structured WhatsApp payloads
    await gateway.forwardChatMessage({
      fromJid: '8801908454787@s.whatsapp.net',
      messageId: 'contact-1',
      toJids: ['120363012345678901@g.us'],
    });
    await gateway.forwardChatMessage({
      fromJid: '8801908454787@s.whatsapp.net',
      messageId: 'loc-1',
      toJids: ['120363012345678901@g.us'],
    });

    // Persisted mediaRefs survive gateway restart so on-demand Load still finds raw media key
    await gateway._flushMediaRefs();
    const gw2 = new WhatsAppGateway({
      authDir,
      chatHistoryFile: path.join(authDir, 'chat-history.json'),
      socketFactory: () => fakeSock,
      authStateFactory: async () => ({ state: { creds: {}, keys: {} }, saveCreds: async () => {} }),
      fetchVersionFn: async () => ({ version: [2, 3000, 1] }),
    });
    await gw2.start();
    assert.ok(gw2.mediaRefs.has('8801908454787@s.whatsapp.net:ptv-1'));
    await gw2.stop();

    // Cached groups survive transient conflict disconnect cleanly & surface conflict message
    await gateway.listGroups();
    fakeSock.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: Object.assign(new Error('Stream Errored (conflict)'), { output: { statusCode: 440 } }) },
    });
    assert.equal(gateway.isConnected(), false);
    assert.match(gateway.getStatus().lastError || '', /conflict/i);
    assert.equal(gateway.getCachedGroups().length, 2);

    // History-synced group message with top-level msg.participant (no key.participant) & quoted @lid resolves cleanly
    fakeSock.ev.emit('messaging-history.set', {
      lidPnMappings: [{ lid: '190615547592954@lid', pn: '8801717171850@s.whatsapp.net' }],
      contacts: [{ id: '8801717171850@s.whatsapp.net', name: 'Ripon Network' }],
      messages: [
        {
          key: { remoteJid: '120363012345678901@g.us', fromMe: false, id: 'hist-part-1' },
          participant: '190615547592954@lid',
          messageTimestamp: 1700005000,
          message: { conversation: 'Link down pacchi any issue?' },
        },
        {
          key: { remoteJid: '120363012345678901@g.us', fromMe: false, id: 'hist-part-2' },
          participant: '8801811223344@s.whatsapp.net',
          pushName: 'Nayeem',
          messageTimestamp: 1700005010,
          message: {
            extendedTextMessage: {
              text: 'Check kore bolchi',
              contextInfo: {
                stanzaId: 'hist-part-1',
                participant: '190615547592954@lid',
                quotedMessage: { conversation: 'Link down pacchi any issue?' },
              },
            },
          },
        },
      ],
    });
    const partMsgs = gateway.getChatMessages('120363012345678901@g.us');
    const p1 = partMsgs.find((m) => m.id === 'hist-part-1');
    const p2 = partMsgs.find((m) => m.id === 'hist-part-2');
    assert.equal(p1?.senderPhone, '8801717171850');
    assert.equal(p1?.senderName, 'Ripon Network');
    assert.equal(p2?.quoted?.senderPhone, '8801717171850');
    assert.equal(p2?.quoted?.senderName, 'Ripon Network');
  } finally {
    await gateway.stop();
    await fs.rm(authDir, { recursive: true, force: true });
  }
});
