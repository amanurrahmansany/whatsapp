import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { ChatStore as Store, extractOutgoingPreview, parseTimestampMsOrNull } from '../src/chat-store.js';

const opened = [];
/** The real store; the tests close it again, because Windows does not delete open files. */
class ChatStore extends Store {
  constructor(...args) {
    super(...args);
    opened.push(this);
  }
}
const removeDir = async (dir) => {
  await Promise.all(opened.splice(0).map((store) => store.close()));
  await fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
};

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
    await removeDir(tmpDir);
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
    await removeDir(tmpDir);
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
      reloaded.recordLidMapping(`${1000000 + i}@lid`, `880180000${String(i).padStart(4, '0')}@s.whatsapp.net`);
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
    await removeDir(tmpDir);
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

    // A JSON history of an earlier version is taken over and repaired (skewed lastMessageAt + 0-message @lid ghost)
    const { messages, ...chat } = store.chats.get('120363429562616518@g.us');
    const oldFile = path.join(tmpDir, 'old', 'chat-history.json');
    await fs.mkdir(path.dirname(oldFile));
    await fs.writeFile(oldFile, JSON.stringify({
      chats: [
        { ...chat, messages, lastMessageAt: Date.now() + 999999 },
        { jid: '99887766554433@lid', name: 'Ghost LID', isGroup: false, unreadCount: 0, lastMessage: '', lastMessageAt: 0, messages: [] },
      ],
    }), 'utf8');

    const healed = new ChatStore(oldFile);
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
    await removeDir(tmpDir);
  }
});

test('the database always matches the chats in memory, whatever changed', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-chat-db-'));
  const file = path.join(dir, 'chat-history.json');
  try {
    const store = new ChatStore(file);
    await store.load();
    // A fixed sequence, so that a failure can be repeated.
    let seed = 7;
    const rnd = (n) => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    const pn = (n) => `88017110000${String(n).padStart(2, '0')}@s.whatsapp.net`;
    const lid = (n) => `9000000000${String(n).padStart(2, '0')}@lid`;
    const anyChat = () => [pn(rnd(6)), lid(rnd(6)), `12036300000000000${rnd(3)}@g.us`][rnd(3)];
    const actions = [
      () => store.recordReaction({ jid: anyChat(), messageId: `m${rnd(400)}`, emoji: '👍', senderJid: pn(1) }),
      () => store.markRead(anyChat()),
      () => rnd(8) === 0 && store.deleteChat(anyChat()),
      () => rnd(8) === 0 && store.recordLidMapping(lid(rnd(6)), pn(rnd(6))),
      () => store.upsertContact({ jid: [pn, lid][rnd(2)](rnd(6)), name: `Name ${rnd(9)}` }),
      () => store.upsertChatMeta({ jid: anyChat(), name: `Chat ${rnd(9)}`, unreadCount: rnd(3) }),
      () => store.updateMessageMedia(anyChat(), `m${rnd(400)}`, { fileName: `f${rnd(9)}` }),
      () => store.recordHistorySync({ chatsCount: 1, messagesCount: rnd(9) }),
    ];
    const byKey = (rows) => Object.fromEntries(rows.map((row) => [row.jid, row]));
    for (let round = 0; round < 25; round += 1) {
      for (let i = 0; i < 120; i += 1) {
        const id = `m${rnd(400)}`;
        const sender = [pn, lid][rnd(2)](rnd(6));
        store.recordMessage({
          jid: anyChat(), id, text: `text ${rnd(1000)}`, senderJid: sender, senderName: rnd(2) ? 'Someone' : null, timestamp: 1700000000 + rnd(5000), allowUpdate: true,
          quoted: rnd(4) === 0 ? { id: `m${rnd(400)}`, senderJid: [pn, lid][rnd(2)](rnd(6)), text: 'q' } : null,
        });
        actions[rnd(actions.length)]();
      }
      await store.flush();
      const { items, chats } = store.db.read({ maxChats: 500, maxMessages: 1500 });
      const plain = (value) => JSON.parse(JSON.stringify(value));
      const sortById = (chat) => ({ ...chat, messages: [...chat.messages].sort((a, b) => (a.id < b.id ? -1 : 1)) });
      assert.deepEqual(byKey(chats.map(sortById)), byKey(plain([...store.chats.values()].map(sortById))), `round ${round}`);
      const saved = (kind) => Object.fromEntries(items.filter((i) => i.kind === kind).map((i) => [i.key, i.value]));
      assert.deepEqual(saved('contact'), plain(Object.fromEntries(store.contacts)));
      assert.deepEqual(saved('lid'), Object.fromEntries(store.lidMap));
      assert.deepEqual(saved('meta'), { complete: true, sync: plain(store.syncMeta) });
    }
  } finally {
    await removeDir(dir);
  }
});

test('a JSON history moves into the database once, keeps the last 300 messages per chat, and goes away when the account is unlinked', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-chat-import-'));
  const file = path.join(dir, 'chat-history.json');
  const jid = '8801711000001@s.whatsapp.net';
  const message = (n) => ({ id: `m${n}`, fromMe: false, senderJid: jid, senderPhone: '8801711000001', senderName: 'Rahim', text: `text ${n}`, reactions: [], timestamp: n * 1000 });
  try {
    await fs.writeFile(file, JSON.stringify({
      chats: [{ jid, name: 'Rahim', lastMessage: 'text 400', lastMessageAt: 400_000, messages: Array.from({ length: 400 }, (_, i) => message(i + 1)) }],
      contacts: [{ jid, name: 'Rahim', phone: '8801711000001', updatedAt: 1 }],
      lidMap: { '900@lid': jid },
    }));
    const first = new ChatStore(file);
    await first.load();
    assert.deepEqual([first.getMessages(jid, { limit: 1500 }).length, first.getOldestMessage(jid).id], [300, 'm101']);
    await first.close();
    await fs.access(file);

    // The JSON file is not read again.
    await fs.writeFile(file, 'not used any more');
    const second = new ChatStore(file);
    await second.load();
    assert.equal(second.getMessages(jid, { limit: 1500 }).length, 300);
    assert.equal(second.resolveAlias('900@lid'), jid);

    // Older messages fetched from the phone stay until the next start.
    second.makeRoom(jid, 50);
    for (let n = 51; n <= 100; n += 1) second.recordMessage({ jid, id: `m${n}`, text: `text ${n}`, timestamp: n * 1000, incrementUnread: false });
    assert.equal(second.getMessages(jid, { limit: 1500 }).length, 350);
    second.recordMessage({ jid, id: 'new', text: 'new', timestamp: 900_000_000_000 });
    assert.equal(second.getMessages(jid, { limit: 1500 }).length, 350);
    await second.close();
    const third = new ChatStore(file);
    await third.load();
    assert.equal(third.getMessages(jid, { limit: 1500 }).length, 300);
    assert.equal(third.getMessages(jid).at(-1).id, 'new');

    // Unlinked: nothing is left on disk, and the store can be used for the next account.
    await third.clear();
    assert.deepEqual(await fs.readdir(dir), []);
    third.recordMessage({ jid, id: 'next', text: 'next account', timestamp: 1 });
    await third.close();
    const fourth = new ChatStore(file);
    await fourth.load();
    assert.deepEqual(fourth.getMessages(jid).map((m) => m.id), ['next']);
    await fourth.close();

    // A damaged database is kept aside instead of stopping the gateway.
    await fs.writeFile(path.join(dir, 'chat-history.db'), 'x'.repeat(8192));
    const { error } = console;
    console.error = () => {};
    const fifth = new ChatStore(file);
    try {
      await fifth.load();
    } finally {
      console.error = error;
    }
    assert.equal(fifth.getSummary().chatCount, 0);
    assert.ok((await fs.readdir(dir)).some((name) => name.includes('.broken-')));
  } finally {
    await removeDir(dir);
  }
});
