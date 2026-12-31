import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ChatStore, extractOutgoingPreview, parseTimestampMsOrNull } from '../src/chat-store.js';

test('ChatStore records incoming/outgoing messages, deduplicates, tracks unread, persists, and clears', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rabopnik-chat-'));
  const filePath = path.join(tmpDir, 'chat-history.json');

  try {
    const store = new ChatStore(filePath);
    await store.load();

    store.recordMessage({
      jid: '120363012345678901@g.us',
      id: 'm1',
      fromMe: false,
      senderJid: '8801711000001@s.whatsapp.net',
      senderName: 'Fayed Hasan',
      text: 'Service check complete',
      timestamp: 1700000100,
    });
    // Duplicate ID should not double-record or increment unread twice
    store.recordMessage({
      jid: '120363012345678901@g.us',
      id: 'm1',
      fromMe: false,
      senderName: 'Fayed Hasan',
      text: 'Service check complete',
      timestamp: 1700000100,
    });
    store.recordMessage({
      jid: '120363012345678901@g.us',
      id: 'm2',
      fromMe: true,
      text: 'noted',
      timestamp: 1700000200,
    });
    store.recordMessage({
      jid: '8801712345678@s.whatsapp.net',
      id: 'p1',
      fromMe: false,
      senderName: 'Rahim',
      text: 'Bill paid',
      timestamp: 1700000300,
    });

    assert.equal(store.getSummary().totalUnread, 2);

    const merged = store.listChats({
      groups: [
        { id: '120363012345678901@g.us', subject: 'RABOPNIK Daulatpur Branch', size: 42, isAdmin: true },
        { id: '120363012345678902@g.us', subject: 'Empty Group', size: 10, isAdmin: false },
      ],
      lists: [{ id: 'corp', name: 'corporate', chatIds: ['120363012345678901@g.us'] }],
    });
    assert.equal(merged.length, 3);
    assert.equal(merged[0].jid, '8801712345678@s.whatsapp.net');
    assert.equal(merged[1].name, 'RABOPNIK Daulatpur Branch');
    assert.equal(merged[1].lastMessage, 'noted');
    assert.equal(merged[1].lastMessageFromMe, true);
    assert.deepEqual(merged[1].listIds, ['corp']);

    store.markRead('120363012345678901@g.us');
    assert.equal(store.getSummary().totalUnread, 1);

    await store.flush();

    const reloaded = new ChatStore(filePath);
    await reloaded.load();
    const msgs = reloaded.getMessages('120363012345678901@g.us');
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0].senderName, 'Fayed Hasan');
    assert.equal(msgs[1].fromMe, true);
    assert.equal(msgs[1].text, 'noted');

    await reloaded.clear();
    assert.equal(reloaded.getSummary().chatCount, 0);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('extractOutgoingPreview summarizes text and media payloads cleanly', () => {
  assert.deepEqual(extractOutgoingPreview({ text: 'Hello' }), {
    text: 'Hello',
    mediaType: 'text',
    fileName: null,
    mimetype: null,
    buffer: null,
  });
  const docBuf = Buffer.from('x');
  assert.deepEqual(extractOutgoingPreview({ document: docBuf, fileName: 'bill.pdf' }), {
    text: '[Document: bill.pdf]',
    mediaType: 'document',
    fileName: 'bill.pdf',
    mimetype: 'application/octet-stream',
    buffer: docBuf,
  });
  const audBuf = Buffer.from('a');
  assert.deepEqual(extractOutgoingPreview({ audio: audBuf, ptt: true }), {
    text: '[Voice Note]',
    mediaType: 'audio',
    fileName: 'voice.ogg',
    mimetype: 'audio/ogg; codecs=opus',
    buffer: audBuf,
  });
});

test('ChatStore caches media safely, rejects invalid media IDs, and stores quoted replies & reactions', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rabopnik-chat-media-'));
  const filePath = path.join(tmpDir, 'chat-history.json');

  try {
    const store = new ChatStore(filePath);
    await store.load();

    const saved = await store.saveMediaBuffer({
      buffer: Buffer.from('PNGDATA'),
      mimetype: 'image/png',
      fileName: 'chart.png',
      mediaType: 'image',
    });
    assert.ok(saved?.id);
    assert.equal(store.getMediaInfo('../etc/passwd'), null);

    const readBack = await store.readMediaBuffer(saved.id);
    assert.equal(readBack.buffer.toString(), 'PNGDATA');
    assert.equal(readBack.mimetype, 'image/png');

    store.recordMessage({
      jid: '120363012345678901@g.us',
      id: 'img-1',
      fromMe: false,
      senderName: 'Himel vai',
      text: '25 Mbps package chart',
      mediaType: 'image',
      mediaId: saved.id,
      mimetype: saved.mimetype,
      sizeBytes: saved.sizeBytes,
      fileName: saved.fileName,
    });
    store.recordMessage({
      jid: '120363012345678901@g.us',
      id: 'rep-1',
      fromMe: true,
      text: 'Noted!',
      quoted: {
        id: 'img-1',
        senderName: 'Himel vai',
        text: '25 Mbps package chart',
        mediaType: 'image',
        mediaId: saved.id,
      },
      forwarded: true,
    });

    store.recordReaction({
      jid: '120363012345678901@g.us',
      messageId: 'img-1',
      emoji: '👍',
      senderJid: '8801700000001:11@s.whatsapp.net',
    });
    await store.flush();

    const reloaded = new ChatStore(filePath);
    await reloaded.load();
    const msgs = reloaded.getMessages('120363012345678901@g.us');
    assert.equal(msgs[0].mediaId, saved.id);
    assert.equal(msgs[0].reactions[0].emoji, '👍');
    assert.equal(msgs[1].quoted.id, 'img-1');
    assert.equal(msgs[1].forwarded, true);

    reloaded.recordReaction({
      jid: '120363012345678901@g.us',
      messageId: 'img-1',
      emoji: '',
      senderJid: '8801700000001:0@s.whatsapp.net',
    });
    assert.equal(reloaded.getMessageById('120363012345678901@g.us', 'img-1').reactions.length, 0);

    await reloaded.clear();
    assert.equal(await reloaded.readMediaBuffer(saved.id), null);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ChatStore merges @lid aliases into canonical phone JIDs and tracks oldest message & sync metadata', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rabopnik-chat-lid-'));
  const filePath = path.join(tmpDir, 'chat-history.json');

  try {
    const store = new ChatStore(filePath);
    await store.load();

    store.recordMessage({
      jid: '3221225500746@lid',
      id: 'm-lid-1',
      fromMe: false,
      senderName: 'Maruf',
      text: 'Vai asen',
      timestamp: 1700001000,
    });
    store.recordMessage({
      jid: '8801711223344@s.whatsapp.net',
      id: 'm-pn-2',
      fromMe: true,
      text: 'Ji bhai, bolen',
      timestamp: 1700002000,
    });

    assert.equal(store.getLidJids().length, 1);
    const merged = store.recordLidMapping('3221225500746@lid', '8801711223344@s.whatsapp.net');
    assert.equal(merged, true);
    assert.equal(store.getLidJids().length, 0);

    const msgs = store.getMessages('8801711223344@s.whatsapp.net');
    assert.equal(msgs.length, 2);
    assert.equal(msgs[0].id, 'm-lid-1');
    assert.equal(msgs[0].rawRemoteJid, '3221225500746@lid');
    assert.equal(msgs[1].id, 'm-pn-2');

    const oldest = store.getOldestMessage('8801711223344@s.whatsapp.net');
    assert.equal(oldest.id, 'm-lid-1');

    store.recordHistorySync({ chatsCount: 15, messagesCount: 220, progress: 100 });
    await store.flush();

    const reloaded = new ChatStore(filePath);
    await reloaded.load();
    assert.equal(reloaded.resolveAlias('3221225500746@lid'), '8801711223344@s.whatsapp.net');
    assert.equal(reloaded.getSummary().syncMeta.lastSyncedMessages, 220);
    assert.equal(reloaded.getSummary().syncMeta.progress, 100);

    // Retains >1000 LID mappings and allows updating edited message text
    for (let i = 0; i < 1200; i += 1) {
      reloaded.lidMap.set(`${1000000 + i}@lid`, `880180000${String(i).padStart(4, '0')}@s.whatsapp.net`);
    }
    reloaded.recordMessage({
      jid: '8801711223344@s.whatsapp.net',
      id: 'm-pn-2',
      fromMe: true,
      text: 'Ji bhai, updated text',
      allowUpdate: true,
    });
    reloaded.upsertContact({
      jid: '8801711998877@s.whatsapp.net',
      name: 'Soumen Guha',
      phone: '8801711998877',
    });
    assert.equal(reloaded.getMessageById('8801711223344@s.whatsapp.net', 'm-pn-2').text, 'Ji bhai, updated text');
    await reloaded.flush();

    const reloadedAgain = new ChatStore(filePath);
    await reloadedAgain.load();
    assert.ok(reloadedAgain.lidMap.size >= 1200);
    assert.equal(reloadedAgain.listContacts().find((c) => c.jid === '8801711998877@s.whatsapp.net')?.name, 'Soumen Guha');

    // Retains >150 messages so prepending older history does not erase newly pulled messages
    for (let i = 0; i < 200; i += 1) {
      reloadedAgain.recordMessage({
        jid: '120363012345678909@g.us',
        id: `recent-${i}`,
        text: `Recent ${i}`,
        timestamp: 1700100000 + i,
      });
    }
    for (let i = 0; i < 30; i += 1) {
      reloadedAgain.recordMessage({
        jid: '120363012345678909@g.us',
        id: `older-${i}`,
        text: `Older ${i}`,
        timestamp: 1700050000 + i,
      });
    }
    assert.equal(reloadedAgain.getMessages('120363012345678909@g.us', { limit: 300 }).length, 230);
    assert.equal(reloadedAgain.getOldestMessage('120363012345678909@g.us')?.id, 'older-0');

    // Repairs quoted @lid metadata and backfills broken @g.us group sender when quoted later
    reloadedAgain.recordLidMapping('190615547592954@lid', '8801717171850@s.whatsapp.net');
    reloadedAgain.upsertContact({ jid: '8801717171850@s.whatsapp.net', name: 'Ripon Network', phone: '8801717171850' });
    reloadedAgain.recordMessage({
      jid: '120363405936709221@g.us',
      id: 'q-target-1',
      fromMe: false,
      senderJid: '120363405936709221@g.us',
      text: 'Jani na bhai check diye dekhen',
      timestamp: 1700200000,
    });
    reloadedAgain.recordMessage({
      jid: '120363405936709221@g.us',
      id: 'q-reply-1',
      fromMe: false,
      senderJid: '8801811112222@s.whatsapp.net',
      senderName: 'Imran',
      text: 'NTTN Discontinue',
      quoted: {
        id: 'q-target-1',
        senderName: '190615547592954',
        senderPhone: '190615547592954',
        text: 'Jani na bhai check diye dekhen',
        mediaType: 'text',
      },
      timestamp: 1700200050,
    });
    await reloadedAgain.flush();

    const repairedStore = new ChatStore(filePath);
    await repairedStore.load();
    const repairedMsgs = repairedStore.getMessages('120363405936709221@g.us');
    assert.equal(repairedMsgs[0].senderPhone, '8801717171850');
    assert.equal(repairedMsgs[0].senderName, 'Ripon Network');
    assert.equal(repairedMsgs[1].quoted.senderPhone, '8801717171850');
    assert.equal(repairedMsgs[1].quoted.senderName, 'Ripon Network');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('ChatStore decodes Protobuf Long timestamps, prevents Date.now corruption, repairs skewed timestamps, and prunes empty @lid ghosts', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rabopnik-chat-ts-'));
  const filePath = path.join(tmpDir, 'chat-history.json');

  try {
    assert.equal(parseTimestampMsOrNull({ low: 1731389190, high: 0, unsigned: true }), 1731389190000);
    assert.equal(parseTimestampMsOrNull({ toNumber: () => 1700000500 }), 1700000500000);
    assert.equal(parseTimestampMsOrNull({ low: 0, high: 0, unsigned: true }), null);
    assert.equal(parseTimestampMsOrNull(Number.NaN), null);

    const store = new ChatStore(filePath);
    await store.load();

    // Missing chat with createIfMissing: false must NOT create 0-message @lid placeholder chats
    const skipped = store.upsertChatMeta({
      jid: '109195349237847@lid',
      name: 'Random Contact',
      createIfMissing: false,
    });
    assert.equal(skipped, null);
    assert.equal(store.chats.has('109195349237847@lid'), false);

    // Recording a message with a Protobuf Long timestamp uses the real message time instead of Date.now()
    const realSec = 1731389190;
    const msg = store.recordMessage({
      jid: '120363429562616518@g.us',
      id: 'long-ts-1',
      fromMe: false,
      senderJid: '8801711112222@s.whatsapp.net',
      senderName: 'Karim',
      text: 'Old November notice',
      timestamp: { low: realSec, high: 0, unsigned: true },
    });
    assert.equal(msg.timestamp, realSec * 1000);

    // Passing zero-Long or NaN conversationTimestamp to upsertChatMeta must NOT bump lastMessageAt to Date.now()
    store.upsertChatMeta({
      jid: '120363429562616518@g.us',
      lastMessageAt: { low: 0, high: 0, unsigned: true },
    });
    store.upsertChatMeta({
      jid: '120363429562616518@g.us',
      lastMessageAt: Number.NaN,
    });
    assert.equal(store.chats.get('120363429562616518@g.us').lastMessageAt, realSec * 1000);

    // Inject corrupted state directly onto disk (future skewed lastMessageAt + 0-message @lid ghost)
    await store.flush();
    const rawJson = JSON.parse(await fs.readFile(filePath, 'utf8'));
    rawJson.chats[0].lastMessageAt = Date.now() + 999999;
    rawJson.chats.push({
      jid: '99887766554433@lid',
      name: 'Ghost LID',
      isGroup: false,
      unreadCount: 0,
      lastMessage: '',
      lastMessageAt: 0,
      messages: [],
    });
    await fs.writeFile(filePath, JSON.stringify(rawJson, null, 2), 'utf8');

    const healed = new ChatStore(filePath);
    await healed.load();
    assert.equal(healed.chats.has('99887766554433@lid'), false);
    assert.equal(healed.chats.get('120363429562616518@g.us').lastMessageAt, realSec * 1000);

    // deleteChat removes both raw and mapped canonical JIDs cleanly
    healed.recordLidMapping('55443322110099@lid', '8801900001111@s.whatsapp.net');
    healed.recordMessage({
      jid: '8801900001111@s.whatsapp.net',
      id: 'del-1',
      text: 'To be deleted',
      timestamp: 1700001111,
    });
    assert.equal(healed.deleteChat('55443322110099@lid'), true);
    assert.equal(healed.chats.has('8801900001111@s.whatsapp.net'), false);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
