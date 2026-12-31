import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { GroupNotesStore, parseNoteLines } from '../src/notes.js';

test('parseNoteLines deduplicates lines and ignores blanks and comments', () => {
  const lines = parseNoteLines('  # My comment\nZone A\n\nZone B\nzone a\n  Zone C  ');
  assert.deepEqual(lines, ['Zone A', 'Zone B', 'Zone C']);
});

test('GroupNotesStore supports create, list, update, and delete persistence', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-notes-test-'));
  const filePath = path.join(tmpDir, 'group-notes.json');
  const store = new GroupNotesStore(filePath);

  try {
    assert.deepEqual(await store.list(), []);

    const created = await store.create({
      name: 'Zone A',
      content: 'OneSky Zone A\nOneSky VIP',
      groupIds: ['120363012345678901@g.us'],
    });
    assert.equal(created.name, 'Zone A');
    assert.deepEqual(created.groupNames, ['OneSky Zone A', 'OneSky VIP']);
    assert.equal((await store.list()).length, 1);

    const updated = await store.update(created.id, {
      name: 'Zone A Updated',
      content: 'OneSky Zone A',
      groupIds: ['120363012345678901@g.us'],
    });
    assert.equal(updated.name, 'Zone A Updated');
    assert.deepEqual(updated.groupNames, ['OneSky Zone A']);

    assert.equal(await store.update('missing-id', { name: 'X', content: '' }), null);
    assert.equal(await store.remove(created.id), true);
    assert.equal(await store.remove(created.id), false);
    assert.deepEqual(await store.list(), []);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
