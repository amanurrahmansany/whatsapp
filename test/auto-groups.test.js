import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { buildAutoGroups, WhatsAppListsStore } from '../src/auto-groups.js';

test('WhatsAppListsStore persists labels.edit, labels.association, and clears cleanly', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-lists-test-'));
  const listsFile = path.join(tmpDir, 'wa-lists.json');

  try {
    const store = new WhatsAppListsStore(listsFile);
    await store.load();
    assert.deepEqual(store.getLists(), []);
    assert.equal(store.isSyncedOnce(), false);

    store.applyLabelEdit({ id: '101', name: 'corporate', color: 2, deleted: false });
    store.applyLabelEdit({ id: '0', name: '', predefinedId: 0, deleted: false });
    store.applyLabelAssociation({
      type: 'add',
      association: { type: 'label_jid', chatId: '120363010000000001@g.us', labelId: '101' },
    });
    store.applyLabelAssociation({
      type: 'add',
      association: { type: 'label_jid', chatId: '120363010000000002@g.us', labelId: '101' },
    });
    // Message-level label must be ignored for chat-list grouping
    store.applyLabelAssociation({
      type: 'add',
      association: {
        type: 'label_message',
        chatId: '120363010000000003@g.us',
        messageId: 'msg-1',
        labelId: '101',
      },
    });
    await store.markSyncedOnce();

    // Reload from disk in a fresh store instance
    const reloaded = new WhatsAppListsStore(listsFile);
    await reloaded.load();
    assert.equal(reloaded.isSyncedOnce(), true);
    const lists = reloaded.getLists();
    assert.equal(lists.length, 2);

    const corp = lists.find((l) => l.name === 'corporate');
    assert.ok(corp);
    assert.deepEqual(corp.chatIds, [
      '120363010000000001@g.us',
      '120363010000000002@g.us',
    ]);

    const predefined = lists.find((l) => l.id === '0');
    assert.equal(predefined?.name, 'New customer');

    // Removal + deletion
    reloaded.applyLabelAssociation({
      type: 'remove',
      association: { type: 'label_jid', chatId: '120363010000000002@g.us', labelId: '101' },
    });
    reloaded.applyLabelEdit({ id: '0', deleted: true });
    await reloaded.markSyncedOnce();

    const after = reloaded.getLists();
    assert.equal(after.length, 1);
    assert.deepEqual(after[0].chatIds, ['120363010000000001@g.us']);

    await reloaded.clear();
    assert.equal(reloaded.isSyncedOnce(), false);
    assert.deepEqual(reloaded.getLists(), []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('buildAutoGroups surfaces WhatsApp Lists, Communities, and English/Bengali Name Groups', () => {
  const groups = [
    { id: '1203630001@g.us', subject: 'Essential D' },
    { id: '1203630002@g.us', subject: 'IncomIT Support' },
    { id: '1203630003@g.us', subject: 'Weblink & Co' },
    { id: '1203630004@g.us', subject: 'Mirpur Zone 1', linkedParent: '1203639999@g.us' },
    { id: '1203630005@g.us', subject: 'Mirpur Zone 2', linkedParent: '1203639999@g.us' },
    { id: '1203639999@g.us', subject: 'Mirpur Community', isCommunity: true },
    { id: '1203630006@g.us', subject: 'উত্তরা কর্পোরেট ১' },
    { id: '1203630007@g.us', subject: 'উত্তরা কর্পোরেট ২' },
  ];

  const waLists = [
    {
      id: 'corp-list',
      name: 'corporate',
      color: 1,
      predefinedId: null,
      chatIds: ['1203630001@g.us', '1203630002@g.us', '1203630003@g.us', '8801711111111@s.whatsapp.net'],
    },
    {
      id: '0',
      name: 'New customer',
      predefinedId: '0',
      chatIds: [],
    },
  ];

  const autoGroups = buildAutoGroups(groups, waLists);

  // WhatsApp Custom List ("corporate") includes groups even if their names don't say "corporate"
  const corp = autoGroups.find((g) => g.source === 'whatsapp_list' && g.name === 'corporate');
  assert.ok(corp);
  assert.equal(corp.count, 3);
  assert.equal(corp.totalChatCount, 4);
  assert.deepEqual(corp.groupIds, ['1203630001@g.us', '1203630002@g.us', '1203630003@g.us']);

  // Empty predefined label must be omitted
  assert.equal(autoGroups.some((g) => g.name === 'New customer'), false);

  // Community grouping
  const comm = autoGroups.find((g) => g.source === 'community' && g.name === 'Mirpur Community');
  assert.ok(comm);
  assert.equal(comm.count, 3);

  // Unicode Bengali & English shared-name auto-groups
  const banglaAuto = autoGroups.find((g) => g.source === 'name' && g.groupIds.includes('1203630006@g.us'));
  assert.ok(banglaAuto);
  assert.equal(banglaAuto.count, 2);
});
