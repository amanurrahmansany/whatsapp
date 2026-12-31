import test from 'node:test';
import assert from 'node:assert/strict';
import { MAX_MEDIA_BYTES, MAX_MEDIA_ITEMS, parseMediaListPayload, parseMediaPayload, toBaileysMessageContent } from '../src/media.js';

test('parseMediaPayload decodes image dataUrl and maps to Baileys content', () => {
  const b64 = Buffer.from('fake-png-bytes').toString('base64');
  const parsed = parseMediaPayload({
    fileName: '../nested/poster.png',
    dataUrl: `data:image/png;base64,${b64}`,
  });

  assert.equal(parsed.kind, 'image');
  assert.equal(parsed.fileName, 'poster.png');
  assert.equal(parsed.mimetype, 'image/png');
  assert.ok(Buffer.isBuffer(parsed.buffer));

  const content = toBaileysMessageContent(parsed, 'New OneSky Offer');
  assert.equal(content.mimetype, 'image/png');
  assert.equal(content.caption, 'New OneSky Offer');
  assert.ok(Buffer.isBuffer(content.image));
});

test('parseMediaPayload supports PDF documents, videos, audio voice notes, and HTTP URLs', () => {
  const pdfB64 = Buffer.from('%PDF-1.4').toString('base64');
  const doc = parseMediaPayload({ base64: pdfB64, fileName: 'invoice.pdf' });
  assert.equal(doc.kind, 'document');
  assert.equal(doc.mimetype, 'application/pdf');
  const docContent = toBaileysMessageContent(doc, '');
  assert.equal(docContent.fileName, 'invoice.pdf');
  assert.equal('caption' in docContent, false);

  const video = parseMediaPayload({ url: 'https://example.com/clip.mp4', fileName: 'clip.mp4' });
  assert.equal(video.kind, 'video');
  const videoContent = toBaileysMessageContent(video, 'Router guide');
  assert.deepEqual(videoContent.video, { url: 'https://example.com/clip.mp4' });
  assert.equal(videoContent.caption, 'Router guide');

  const voice = parseMediaPayload({
    type: 'audio',
    base64: Buffer.from('ogg').toString('base64'),
    ptt: true,
  });
  const voiceContent = toBaileysMessageContent(voice);
  assert.equal(voiceContent.ptt, true);
});

test('parseMediaPayload rejects unsafe URLs, invalid base64, and oversized buffers', () => {
  assert.throws(() => parseMediaPayload({ url: 'file:///C:/secret.txt' }), /http:\/\/ or https:\/\//i);
  assert.throws(() => parseMediaPayload({ url: 'http://127.0.0.1:3000/a.png' }), /private|localhost/i);
  assert.throws(() => parseMediaPayload({ url: 'http://169.254.169.254/latest/meta-data' }), /private|localhost/i);
  assert.throws(() => parseMediaPayload({ url: 'http://192.168.1.10/img.jpg' }), /private|localhost/i);
  assert.equal(
    parseMediaPayload({ url: 'http://192.168.1.10/img.jpg' }, { allowPrivateUrls: true }).url,
    'http://192.168.1.10/img.jpg',
  );
  assert.throws(() => parseMediaPayload({ base64: 'not!valid!base64' }), /Invalid base64/i);
  assert.throws(() => parseMediaPayload({ type: 'sticker', url: 'https://example.com/a.webp' }), /Unsupported media type/i);

  const over = Buffer.alloc(MAX_MEDIA_BYTES + 1).toString('base64');
  assert.throws(() => parseMediaPayload({ base64: over }), /maximum size/i);
});

test('parseMediaListPayload parses multiple files and enforces item cap', () => {
  const b64 = Buffer.from('abc').toString('base64');
  const list = parseMediaListPayload({
    media: [
      { base64: b64, fileName: 'photo.jpg' },
      { base64: b64, fileName: 'bill.pdf' },
    ],
  });
  assert.equal(list.length, 2);
  assert.equal(list[0].kind, 'image');
  assert.equal(list[1].kind, 'document');

  const tooMany = Array.from({ length: MAX_MEDIA_ITEMS + 1 }, () => ({ base64: b64, fileName: 'a.png' }));
  assert.throws(() => parseMediaListPayload({ attachments: tooMany }), /Maximum/i);
});
