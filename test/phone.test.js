import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeGroupJid, normalizePhoneToJid } from '../src/phone.js';

test('normalizes Bangladeshi 11-digit local mobile numbers', () => {
  const res = normalizePhoneToJid('01712345678');
  assert.deepEqual(res, {
    jid: '8801712345678@s.whatsapp.net',
    phone: '8801712345678',
    isGroup: false,
  });
});

test('normalizes Bangladeshi numbers with +880, spaces, or dashes', () => {
  const res = normalizePhoneToJid('+880 1812-345678');
  assert.equal(res.jid, '8801812345678@s.whatsapp.net');
  assert.equal(res.phone, '8801812345678');
});

test('normalizes Bangladeshi 10-digit numbers missing leading zero', () => {
  const res = normalizePhoneToJid('1912345678');
  assert.equal(res.jid, '8801912345678@s.whatsapp.net');
});

test('preserves valid WhatsApp personal and group JIDs', () => {
  assert.deepEqual(normalizePhoneToJid('8801712345678@s.whatsapp.net'), {
    jid: '8801712345678@s.whatsapp.net',
    phone: '8801712345678',
    isGroup: false,
  });
  assert.deepEqual(normalizePhoneToJid('8801712345678:11@s.whatsapp.net'), {
    jid: '8801712345678@s.whatsapp.net',
    phone: '8801712345678',
    isGroup: false,
  });
  assert.deepEqual(normalizePhoneToJid('37388093018242:1@lid'), {
    jid: '37388093018242@lid',
    phone: '37388093018242',
    isGroup: false,
  });
  assert.deepEqual(normalizePhoneToJid('120363012345678901@g.us'), {
    jid: '120363012345678901@g.us',
    phone: '120363012345678901',
    isGroup: true,
  });
});

test('rejects invalid or empty phone numbers', () => {
  assert.throws(() => normalizePhoneToJid(''), /empty/i);
  assert.throws(() => normalizePhoneToJid('12345'), /expected 8 to 15 digits/i);
  assert.throws(() => normalizePhoneToJid(null), /non-empty string/i);
});

test('normalizeGroupJid normalizes group JIDs and raw group IDs', () => {
  assert.deepEqual(normalizeGroupJid('120363012345678901@g.us'), {
    jid: '120363012345678901@g.us',
    groupId: '120363012345678901',
  });
  assert.deepEqual(normalizeGroupJid('8801712345678-1612345678'), {
    jid: '8801712345678-1612345678@g.us',
    groupId: '8801712345678-1612345678',
  });
  assert.throws(() => normalizeGroupJid('8801712345678@s.whatsapp.net'), /group JID/i);
  assert.throws(() => normalizeGroupJid('abc-group'), /Invalid WhatsApp group ID/i);
});
