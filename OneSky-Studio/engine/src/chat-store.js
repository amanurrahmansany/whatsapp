import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicWriteFile } from './atomic-fs.js';
import { ChatDb } from './chat-db.js';

const MAX_CHATS = 500;
/** Kept per chat. Loading older messages from the phone raises it for that chat until the next start. */
const MAX_MESSAGES_PER_CHAT = 300;
const MAX_MESSAGES_LOADED = 1500;
/** Messages written in one go, so that a long history sync does not hold up everybody else. */
const WRITE_BATCH = 1000;
const MAX_MEDIA_BYTES = 35 * 1024 * 1024;
const MAX_MEDIA_FILES = 1500;
const MAX_THUMB_DATA_URL_CHARS = 128_000;
const MAX_LID_MAPPINGS = 30_000;
const MAX_CONTACTS = 5000;
const MEDIA_ID_RE = /^[a-f0-9-]{36}$/i;

function sanitizeThumbDataUrl(raw) {
  if (typeof raw !== 'string') return null;
  if (!raw.startsWith('data:image/') || raw.length > MAX_THUMB_DATA_URL_CHARS) return null;
  return raw;
}

export function parseTimestampMsOrNull(raw) {
  if (raw === null || raw === undefined || raw === false) return null;
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) return null;
    return raw < 1e12 ? raw * 1000 : raw;
  }
  if (typeof raw === 'bigint') {
    const num = Number(raw);
    if (!Number.isFinite(num) || num <= 0) return null;
    return num < 1e12 ? num * 1000 : num;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    if (Number.isFinite(num) && num > 0) {
      return num < 1e12 ? num * 1000 : num;
    }
    const parsed = Date.parse(trimmed);
    if (!Number.isNaN(parsed) && parsed > 0) return parsed;
    return null;
  }
  if (typeof raw === 'object') {
    if (typeof raw.toNumber === 'function') {
      const num = Number(raw.toNumber());
      if (Number.isFinite(num) && num > 0) {
        return num < 1e12 ? num * 1000 : num;
      }
    }
    if (typeof raw.low === 'number') {
      const lowUnsigned = raw.low >>> 0;
      const high = typeof raw.high === 'number' ? raw.high : 0;
      const num = (raw.unsigned !== false ? (high >>> 0) : high) * 4294967296 + lowUnsigned;
      if (Number.isFinite(num) && num > 0) {
        return num < 1e12 ? num * 1000 : num;
      }
    }
  }
  return null;
}

function normalizeTimestampMs(raw) {
  return parseTimestampMsOrNull(raw) ?? Date.now();
}

function derivePhoneFromJid(jid) {
  if (!jid || typeof jid !== 'string') return '';
  return jid.split('@')[0].split(':')[0];
}

function sanitizeFileName(name, fallback = 'file') {
  const clean = String(name || '')
    .replace(/[\r\n"\\/]+/g, '_')
    .trim();
  return clean || fallback;
}

export function extractOutgoingPreview(content) {
  if (!content || typeof content !== 'object') {
    return { text: '', mediaType: 'text', fileName: null, mimetype: null, buffer: null };
  }
  if (typeof content.text === 'string') {
    return { text: content.text, mediaType: 'text', fileName: null, mimetype: null, buffer: null };
  }
  if (content.image) {
    return {
      text: content.caption || '[Image]',
      mediaType: 'image',
      fileName: content.fileName || 'image.jpg',
      mimetype: content.mimetype || 'image/jpeg',
      buffer: Buffer.isBuffer(content.image) ? content.image : null,
    };
  }
  if (content.video) {
    return {
      text: content.caption || '[Video]',
      mediaType: 'video',
      fileName: content.fileName || 'video.mp4',
      mimetype: content.mimetype || 'video/mp4',
      buffer: Buffer.isBuffer(content.video) ? content.video : null,
    };
  }
  if (content.document) {
    const fileName = content.fileName || 'Document';
    return {
      text: content.caption || `[Document: ${fileName}]`,
      mediaType: 'document',
      fileName,
      mimetype: content.mimetype || 'application/octet-stream',
      buffer: Buffer.isBuffer(content.document) ? content.document : null,
    };
  }
  if (content.audio) {
    return {
      text: content.ptt ? '[Voice Note]' : '[Audio]',
      mediaType: 'audio',
      fileName: content.fileName || 'voice.ogg',
      mimetype: content.mimetype || 'audio/ogg; codecs=opus',
      buffer: Buffer.isBuffer(content.audio) ? content.audio : null,
    };
  }
  if (content.groupInvite) {
    return {
      text: `[Group Invite: ${content.groupInvite.subject || 'Group'}]`,
      mediaType: 'invite',
      fileName: null,
      mimetype: null,
      buffer: null,
    };
  }
  return { text: '[Message]', mediaType: 'text', fileName: null, mimetype: null, buffer: null };
}

/**
 * Persistent, bounded per-chat conversation & media cache store backing
 * Full WhatsApp Desktop Mode (inline images, PDFs, voice notes,
 * quoted replies, forwards, and emoji reactions).
 */
export class ChatStore {
  /** @param {string | null} filePath The former JSON history. The database is next to it, with the extension `.db`. */
  constructor(filePath = null, { mediaDir = null } = {}) {
    this.filePath = filePath;
    this.db = filePath ? new ChatDb(filePath.replace(/\.json$/i, '') + '.db') : null;
    this.mediaDir = mediaDir || (filePath ? path.join(path.dirname(filePath), 'chat-media') : null);
    this.chats = new Map();
    this.contacts = new Map();
    this.lidMap = new Map();
    this.mediaIndex = new Map();
    this.memoryMedia = new Map();
    this.syncMeta = {
      historySyncCount: 0,
      lastHistorySyncAt: null,
      lastSyncedChats: 0,
      lastSyncedMessages: 0,
      progress: null,
    };
    this.version = 0;
    this.lastChatJid = null;
    this._saveTimer = null;
    this._loaded = false;
    this._closed = false;
    this._writing = Promise.resolve();
    this._resetChanges();
    /** Whether the database holds everything, as opposed to a half-finished import of the JSON file. */
    this._complete = false;
    /** Every sender id and number seen in messages, to skip searching all messages for unknown ones. */
    this._seenSenders = new Set();
  }

  /** What differs from the database. */
  _resetChanges() {
    /** Chat → ids of changed or removed messages. A chat without ids only changed its own fields. */
    this._changedChats = new Map();
    this._droppedChats = new Set();
    /** `contact`, `lid`, `media` or `meta` → changed keys. */
    this._changedItems = new Map();
  }

  _touchChat(chat, ...messageIds) {
    let ids = this._changedChats.get(chat.jid);
    if (!ids) this._changedChats.set(chat.jid, ids = new Set());
    for (const id of messageIds) ids.add(id);
  }

  _touchItem(kind, key) {
    if (!this._changedItems.has(kind)) this._changedItems.set(kind, new Set());
    this._changedItems.get(kind).add(key);
  }

  _dropChat(jid) {
    if (!this.chats.delete(jid)) return false;
    this._changedChats.delete(jid);
    this._droppedChats.add(jid);
    return true;
  }

  _noteSenders(message) {
    for (const who of [message, message.quoted]) {
      if (who?.senderJid) this._seenSenders.add(who.senderJid);
      if (who?.senderPhone) this._seenSenders.add(who.senderPhone);
    }
  }

  /** Sort by time and drop the oldest messages beyond the limit of the chat. */
  _sortAndTrim(chat) {
    chat.messages.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
    const excess = chat.messages.length - (chat.keep || MAX_MESSAGES_PER_CHAT);
    if (excess > 0) this._touchChat(chat, ...chat.messages.splice(0, excess).map((m) => m.id));
  }

  /** Make room for older messages that are being fetched from the phone. */
  makeRoom(jid, count) {
    const chat = this.chats.get(this.resolveAlias(jid)) || this.chats.get(jid);
    if (!chat) return;
    chat.keep = Math.min(MAX_MESSAGES_LOADED, Math.max(chat.keep || MAX_MESSAGES_PER_CHAT, chat.messages.length + count));
  }

  async load() {
    this._closed = false;
    if (this._loaded) return;
    this._loaded = true;
    if (!this.db) return;

    const saved = this._readDatabase();
    if (saved) {
      this._restore(saved);
      this._complete = true;
      if (this._repairStoredMetadata()) this._scheduleSave();
      return;
    }

    // First start with the database: take over the JSON file. It stays as a backup until the account is unlinked.
    let old = null;
    try {
      old = JSON.parse(await fs.readFile(this.filePath, 'utf8'));
    } catch {
      // No earlier history
    }
    if (Array.isArray(old?.chats)) {
      this._restore(old);
      this._repairStoredMetadata();
      this._resetChanges();
      for (const chat of this.chats.values()) this._touchChat(chat, ...chat.messages.map((m) => m.id));
      for (const jid of this.contacts.keys()) this._touchItem('contact', jid);
      for (const lid of this.lidMap.keys()) this._touchItem('lid', lid);
      for (const id of this.mediaIndex.keys()) this._touchItem('media', id);
      this._touchItem('meta', 'sync');
      await this.flush();
    }
  }

  /** The stored history in the shape of the JSON file, or null if there is none yet. */
  _readDatabase() {
    if (!this.db.exists()) return null;
    try {
      const { items, chats } = this.db.read({ maxChats: MAX_CHATS, maxMessages: MAX_MESSAGES_PER_CHAT });
      const valuesOf = (kind) => items.filter((item) => item.kind === kind);
      const meta = Object.fromEntries(valuesOf('meta').map(({ key, value }) => [key, value]));
      if (!meta.complete) {
        this.db.destroy();
        return null;
      }
      this.db.trim(MAX_MESSAGES_PER_CHAT);
      return {
        chats,
        contacts: valuesOf('contact').map(({ value }) => value),
        media: valuesOf('media').map(({ value }) => value),
        lidMap: Object.fromEntries(valuesOf('lid').map(({ key, value }) => [key, value])),
        syncMeta: meta.sync,
      };
    } catch (err) {
      console.error(`[Chats] Could not read ${this.db.file}, starting a new one: ${err.message}`);
      this.db.setAside();
      return null;
    }
  }

  _restore(data) {
    this.chats.clear();
    this.contacts.clear();
    this.lidMap.clear();
    this.mediaIndex.clear();
    if (Array.isArray(data.contacts)) {
      for (const c of data.contacts.slice(0, MAX_CONTACTS)) {
        if (!c?.jid || typeof c.jid !== 'string') continue;
        this.contacts.set(c.jid, {
          jid: c.jid,
          name: String(c.name || derivePhoneFromJid(c.jid) || c.jid),
          phone: String(c.phone || (c.jid.endsWith('@s.whatsapp.net') ? derivePhoneFromJid(c.jid) : '')),
          updatedAt: Number(c.updatedAt) || Date.now(),
        });
      }
    }
    if (data.lidMap && typeof data.lidMap === 'object') {
      for (const [lid, pn] of Object.entries(data.lidMap)) {
        if (typeof lid === 'string' && typeof pn === 'string' && lid && pn) {
          this.lidMap.set(lid, pn);
        }
      }
    }
    if (data.syncMeta && typeof data.syncMeta === 'object') {
      this.syncMeta = {
        historySyncCount: Number(data.syncMeta.historySyncCount) || 0,
        lastHistorySyncAt: data.syncMeta.lastHistorySyncAt || null,
        lastSyncedChats: Number(data.syncMeta.lastSyncedChats) || 0,
        lastSyncedMessages: Number(data.syncMeta.lastSyncedMessages) || 0,
        progress: typeof data.syncMeta.progress === 'number' ? data.syncMeta.progress : null,
      };
    }
    if (Array.isArray(data.media)) {
      for (const item of data.media.slice(-MAX_MEDIA_FILES)) {
        if (!item?.id || !MEDIA_ID_RE.test(item.id)) continue;
        this.mediaIndex.set(item.id, {
          id: item.id,
          mediaType: item.mediaType || 'document',
          mimetype: item.mimetype || 'application/octet-stream',
          fileName: sanitizeFileName(item.fileName, 'file'),
          sizeBytes: Number(item.sizeBytes) || 0,
          createdAt: Number(item.createdAt) || Date.now(),
        });
      }
    }

    for (const item of data.chats.slice(0, MAX_CHATS)) {
      if (!item?.jid || typeof item.jid !== 'string') continue;
      const messages = Array.isArray(item.messages) ? item.messages.filter((m) => m?.id).slice(-MAX_MESSAGES_PER_CHAT) : [];
      this.chats.set(item.jid, {
        jid: item.jid,
        name: String(item.name || derivePhoneFromJid(item.jid) || item.jid),
        isGroup: Boolean(item.isGroup || item.jid.endsWith('@g.us')),
        unreadCount: Math.max(0, Number(item.unreadCount) || 0),
        lastMessage: item.lastMessage ? String(item.lastMessage) : '',
        lastMessageSender: item.lastMessageSender ? String(item.lastMessageSender) : null,
        lastMessageFromMe: Boolean(item.lastMessageFromMe),
        lastMessageMediaType: item.lastMessageMediaType || 'text',
        lastMessageAt: Number(item.lastMessageAt) || 0,
        messages,
      });
      for (const m of messages) this._noteSenders(m);
    }
    this.version += 1;
  }

  /** @param {Iterable<object>} [chats] Chats whose messages are checked; all by default. */
  _repairStoredMetadata(chats = this.chats.values()) {
    let repaired = false;

    for (const [jid, chat] of Array.from(this.chats.entries())) {
      if (jid.endsWith('@lid')) {
        const mapped = this.lidMap.get(jid);
        if (mapped && mapped.endsWith('@s.whatsapp.net')) {
          if (this.mergeChatAlias(jid, mapped)) {
            repaired = true;
            continue;
          }
        }
        if (chat.messages.length === 0 && !chat.lastMessage) {
          this._dropChat(jid);
          if (this.lastChatJid === jid) this.lastChatJid = null;
          repaired = true;
          continue;
        }
      }
    }

    for (const chat of chats) {
      if (this.chats.get(chat.jid) !== chat) continue;
      const byId = new Map();
      for (const m of chat.messages) {
        if (m?.id) byId.set(m.id, m);
      }
      for (const m of chat.messages) {
        if (!m) continue;
        // 1. Resolve stored @lid senderJids via known lidMap & clean leaked group digits on @lid senders
        const groupDigits = derivePhoneFromJid(chat.jid);
        if (m.senderJid && m.senderJid.endsWith('@lid')) {
          const mapped = this.lidMap.get(m.senderJid);
          if (mapped && mapped.endsWith('@s.whatsapp.net')) {
            const oldDigits = derivePhoneFromJid(m.senderJid);
            const pnDigits = derivePhoneFromJid(mapped);
            m.senderJid = mapped;
            m.senderPhone = pnDigits;
            if (!m.senderName || m.senderName === oldDigits || m.senderName === m.senderJid || m.senderName === groupDigits) {
              m.senderName = pnDigits;
            }
            this._touchChat(chat, m.id);
            repaired = true;
          } else {
            if (chat.isGroup && m.senderPhone === groupDigits) {
              m.senderPhone = '';
              this._touchChat(chat, m.id);
              repaired = true;
            }
            if (chat.isGroup && m.senderName === groupDigits) {
              m.senderName = 'WhatsApp User';
              this._touchChat(chat, m.id);
              repaired = true;
            }
          }
        }
        // 2. Repair quoted @lid / raw group metadata & backfill referenced message if it lost senderJid
        if (m.quoted && typeof m.quoted === 'object') {
          const q = m.quoted;
          let qJid = q.senderJid || '';
          if (!qJid && q.senderPhone) {
            const candidateLid = `${String(q.senderPhone).replace(/\D/g, '')}@lid`;
            if (this.lidMap.has(candidateLid)) {
              qJid = this.lidMap.get(candidateLid);
            }
          } else if (qJid && qJid.endsWith('@lid') && this.lidMap.has(qJid)) {
            qJid = this.lidMap.get(qJid);
          }
          const qTargetMsg = q.id ? byId.get(q.id) : null;
          if (qJid && qJid.endsWith('@s.whatsapp.net')) {
            const pnDigits = derivePhoneFromJid(qJid);
            const oldQPhone = q.senderPhone;
            if (q.senderJid !== qJid || q.senderPhone !== pnDigits) {
              q.senderJid = qJid;
              q.senderPhone = pnDigits;
              if (!q.senderName || q.senderName === oldQPhone || /^\d{14,}$/.test(q.senderName)) {
                const ct = this.contacts.get(qJid);
                q.senderName = (ct?.name && !ct.name.startsWith('+')) ? ct.name : pnDigits;
              }
              this._touchChat(chat, m.id);
              repaired = true;
            }
            if (
              qTargetMsg
              && !qTargetMsg.fromMe
              && (
                !qTargetMsg.senderJid
                || qTargetMsg.senderJid.endsWith('@g.us')
                || qTargetMsg.senderJid.endsWith('@lid')
                || (oldQPhone && qTargetMsg.senderPhone === oldQPhone)
                || /^\d{14,}$/.test(qTargetMsg.senderPhone || '')
              )
            ) {
              qTargetMsg.senderJid = qJid;
              this._touchChat(chat, qTargetMsg.id);
              qTargetMsg.senderPhone = pnDigits;
              const ct = this.contacts.get(qJid);
              qTargetMsg.senderName = (ct?.name && !ct.name.startsWith('+')) ? ct.name : (q.senderName && !/^\d{14,}$/.test(q.senderName) ? q.senderName : pnDigits);
              this._touchChat(chat, m.id);
              repaired = true;
            }
          } else if (qTargetMsg && !qTargetMsg.fromMe && qTargetMsg.senderJid && qTargetMsg.senderJid.endsWith('@s.whatsapp.net')) {
            const targetPhone = qTargetMsg.senderPhone || derivePhoneFromJid(qTargetMsg.senderJid);
            if (q.senderPhone !== targetPhone || q.senderName !== qTargetMsg.senderName) {
              q.senderJid = qTargetMsg.senderJid;
              q.senderPhone = targetPhone;
              q.senderName = qTargetMsg.senderName || targetPhone;
              this._touchChat(chat, m.id);
              repaired = true;
            }
          } else if (q.senderPhone && (String(q.senderPhone).length >= 14 || q.senderPhone === derivePhoneFromJid(chat.jid))) {
            if (q.senderName === q.senderPhone) q.senderName = 'Member';
            q.senderPhone = '';
            this._touchChat(chat, m.id);
            repaired = true;
          }
        }
        // 3. Enrich raw numeric senderName with saved contact name if available
        if (!m.fromMe && m.senderJid && m.senderJid.endsWith('@s.whatsapp.net')) {
          const ct = this.contacts.get(m.senderJid);
          if (ct?.name && !ct.name.startsWith('+') && (!m.senderName || m.senderName === m.senderPhone || /^\d+$/.test(m.senderName))) {
            m.senderName = ct.name;
            this._touchChat(chat, m.id);
            repaired = true;
          }
        }
      }
      if (chat.messages.length > 0) {
        chat.messages.sort((a, b) => (a.timestamp || 0) - (b.timestamp || 0));
        const latest = chat.messages[chat.messages.length - 1];
        if (latest && chat.lastMessage === latest.text && chat.lastMessageAt !== latest.timestamp) {
          chat.lastMessageAt = latest.timestamp;
          chat.lastMessageSender = latest.fromMe ? 'You' : latest.senderName;
          chat.lastMessageFromMe = latest.fromMe;
          chat.lastMessageMediaType = latest.mediaType;
          this._touchChat(chat);
          repaired = true;
        }
      }
    }
    return repaired;
  }

  _scheduleSave() {
    if (!this.db || this._closed || this._saveTimer) return;
    this._saveTimer = setTimeout(() => {
      this._saveTimer = null;
      void this.flush();
    }, 350);
    this._saveTimer.unref?.();
  }

  /** Write all changes. Resolves to false if that failed; they are then tried again with the next change. */
  flush() {
    if (this._saveTimer) {
      clearTimeout(this._saveTimer);
      this._saveTimer = null;
    }
    if (!this.db) return Promise.resolve(true);
    this._writing = this._writing.then(() => this._writeChanges());
    return this._writing;
  }

  async _writeChanges() {
    while (!this._closed && (this._changedChats.size > 0 || this._droppedChats.size > 0 || this._changedItems.size > 0)) {
      const taken = this._takeChanges();
      try {
        this.db.write(taken.changes);
        this._saveFailed = false;
      } catch (err) {
        // Persistence errors must never interrupt live messaging.
        taken.putBack();
        if (!this._saveFailed) console.error(`[Chats] Could not save: ${err.message}`);
        this._saveFailed = true;
        return false;
      }
      if (!this._complete && this._changedChats.size === 0) {
        this._complete = true;
        this._touchItem('meta', 'complete');
      }
      await new Promise((resolve) => setImmediate(resolve));
    }
    return true;
  }

  /** Take up to one batch of changes. `putBack` marks them as unsaved again. */
  _takeChanges() {
    const dropped = [...this._droppedChats];
    this._droppedChats.clear();
    const takenChats = [];
    const chats = [];
    let count = 0;
    for (const [jid, ids] of this._changedChats) {
      if (count >= WRITE_BATCH) break;
      this._changedChats.delete(jid);
      const stored = this.chats.get(jid);
      if (!stored) continue;
      takenChats.push([stored, ids]);
      const { messages, keep: _keep, ...chat } = stored;
      const byId = ids.size > 0 ? new Map(messages.map((m) => [m.id, m])) : null;
      chats.push({ chat, messages: Array.from(ids, (id) => [id, byId.get(id) || null]) });
      count += ids.size + 1;
    }

    const sources = {
      contact: (key) => this.contacts.get(key),
      lid: (key) => this.lidMap.get(key),
      media: (key) => this.mediaIndex.get(key),
      meta: (key) => (key === 'sync' ? this.syncMeta : true),
    };
    const items = [];
    for (const [kind, keys] of this._changedItems) {
      for (const key of keys) items.push([kind, key, sources[kind](key) ?? null]);
    }
    const takenItems = this._changedItems;
    this._changedItems = new Map();

    return {
      changes: { dropped, chats, items },
      putBack: () => {
        for (const jid of dropped) this._droppedChats.add(jid);
        for (const [chat, ids] of takenChats) this._touchChat(chat, ...ids);
        for (const [kind, keys] of takenItems) for (const key of keys) this._touchItem(kind, key);
      },
    };
  }

  /** Save and release the file. `load` makes the store usable again. */
  async close() {
    await this.flush();
    this._closed = true;
    this.db?.close();
  }

  async saveMediaBuffer({ buffer, mimetype = 'application/octet-stream', fileName = 'file', mediaType = 'document' } = {}) {
    if (!Buffer.isBuffer(buffer) || buffer.length === 0 || buffer.length > MAX_MEDIA_BYTES) {
      return null;
    }
    const id = crypto.randomUUID();
    const meta = {
      id,
      mediaType: mediaType || 'document',
      mimetype: String(mimetype || 'application/octet-stream'),
      fileName: sanitizeFileName(fileName, 'file'),
      sizeBytes: buffer.length,
      createdAt: Date.now(),
    };

    if (this.mediaDir) {
      const targetPath = path.join(this.mediaDir, `${id}.bin`);
      await atomicWriteFile(targetPath, buffer);
    } else {
      this.memoryMedia.set(id, buffer);
    }

    this.mediaIndex.set(id, meta);
    this._touchItem('media', id);
    while (this.mediaIndex.size > MAX_MEDIA_FILES) {
      const oldestId = this.mediaIndex.keys().next().value;
      this.mediaIndex.delete(oldestId);
      this._touchItem('media', oldestId);
      this.memoryMedia.delete(oldestId);
      if (this.mediaDir) {
        void fs.rm(path.join(this.mediaDir, `${oldestId}.bin`), { force: true }).catch(() => {});
      }
    }
    this._scheduleSave();
    return meta;
  }

  getMediaInfo(mediaId) {
    if (typeof mediaId !== 'string' || !MEDIA_ID_RE.test(mediaId)) return null;
    const meta = this.mediaIndex.get(mediaId);
    if (!meta) return null;
    return {
      ...meta,
      filePath: this.mediaDir ? path.join(this.mediaDir, `${meta.id}.bin`) : null,
    };
  }

  async readMediaBuffer(mediaId) {
    const info = this.getMediaInfo(mediaId);
    if (!info) return null;
    if (this.memoryMedia.has(info.id)) {
      return { ...info, buffer: this.memoryMedia.get(info.id) };
    }
    if (!info.filePath) return null;
    try {
      const buffer = await fs.readFile(info.filePath);
      return { ...info, buffer };
    } catch {
      return null;
    }
  }

  _ensureChat(jid, defaults = {}) {
    if (!jid || typeof jid !== 'string' || jid === 'status@broadcast') return null;
    let chat = this.chats.get(jid);
    const isGroup = Boolean(defaults.isGroup ?? jid.endsWith('@g.us'));
    if (!chat) {
      if (this.chats.size >= MAX_CHATS) {
        let oldestJid = null;
        let oldestTs = Infinity;
        for (const [key, value] of this.chats.entries()) {
          const ts = value.lastMessageAt || 0;
          if (ts < oldestTs) {
            oldestTs = ts;
            oldestJid = key;
          }
        }
        if (oldestJid) this._dropChat(oldestJid);
      }
      chat = {
        jid,
        name: String(defaults.name || derivePhoneFromJid(jid) || jid),
        isGroup,
        unreadCount: 0,
        lastMessage: '',
        lastMessageSender: null,
        lastMessageFromMe: false,
        lastMessageMediaType: 'text',
        lastMessageAt: 0,
        messages: [],
      };
      this.chats.set(jid, chat);
      this._touchChat(chat);
    } else if (defaults.name && defaults.name.trim()) {
      const currentLooksRaw = chat.name === chat.jid || chat.name === derivePhoneFromJid(chat.jid);
      if (currentLooksRaw || defaults.forceName) {
        chat.name = defaults.name.trim();
        this._touchChat(chat);
      }
    }
    return chat;
  }

  resolveAlias(jid) {
    if (!jid || typeof jid !== 'string') return jid;
    return this.lidMap.get(jid) || jid;
  }

  recordLidMapping(lid, pn) {
    if (!lid || !pn || typeof lid !== 'string' || typeof pn !== 'string') return false;
    const cleanLid = lid.trim();
    const cleanPn = pn.trim();
    if (!cleanLid.endsWith('@lid') || !cleanPn.endsWith('@s.whatsapp.net')) return false;
    const prev = this.lidMap.get(cleanLid);
    const hasAliasChat = this.chats.has(cleanLid);
    const hasLidContact = this.contacts.has(cleanLid);
    if (prev === cleanPn && !hasAliasChat && !hasLidContact) {
      return false;
    }
    this.lidMap.set(cleanLid, cleanPn);
    this._touchItem('lid', cleanLid);
    while (this.lidMap.size > MAX_LID_MAPPINGS) {
      const oldestLid = this.lidMap.keys().next().value;
      this.lidMap.delete(oldestLid);
      this._touchItem('lid', oldestLid);
    }
    const merged = hasAliasChat ? this.mergeChatAlias(cleanLid, cleanPn) : false;
    const lidContact = this.contacts.get(cleanLid);
    if (lidContact) {
      this.contacts.delete(cleanLid);
      this._touchItem('contact', cleanLid);
      this.upsertContact({
        jid: cleanPn,
        name: lidContact.name,
        phone: derivePhoneFromJid(cleanPn),
      });
    }
    const pnDigits = derivePhoneFromJid(cleanPn);
    const lidDigits = derivePhoneFromJid(cleanLid);
    const updatedChats = new Set();
    const isKnownSender = this._seenSenders.has(cleanLid) || this._seenSenders.has(lidDigits);
    for (const chat of isKnownSender ? this.chats.values() : []) {
      for (const m of chat.messages) {
        if (m.senderJid === cleanLid || (lidDigits && m.senderPhone === lidDigits)) {
          m.senderJid = cleanPn;
          m.senderPhone = pnDigits;
          if (m.senderName === lidDigits || m.senderName === cleanLid) {
            m.senderName = pnDigits;
          }
          this._touchChat(chat, m.id);
          updatedChats.add(chat);
        }
        if (m.quoted && (m.quoted.senderJid === cleanLid || (lidDigits && m.quoted.senderPhone === lidDigits))) {
          m.quoted.senderJid = cleanPn;
          m.quoted.senderPhone = pnDigits;
          if (!m.quoted.senderName || m.quoted.senderName === lidDigits || m.quoted.senderName === cleanLid) {
            m.quoted.senderName = pnDigits;
          }
          this._touchChat(chat, m.id);
          updatedChats.add(chat);
        }
      }
    }
    if (updatedChats.size > 0) this._repairStoredMetadata(updatedChats);
    if (prev !== cleanPn || merged || updatedChats.size > 0) {
      this.version += 1;
      this._scheduleSave();
      return true;
    }
    return false;
  }

  mergeChatAlias(aliasJid, canonicalJid) {
    if (!aliasJid || !canonicalJid || aliasJid === canonicalJid) return false;
    const aliasChat = this.chats.get(aliasJid);
    if (!aliasChat) return false;

    const target = this._ensureChat(canonicalJid, {
      name: aliasChat.name && aliasChat.name !== aliasJid && aliasChat.name !== derivePhoneFromJid(aliasJid)
        ? aliasChat.name
        : null,
      isGroup: canonicalJid.endsWith('@g.us'),
    });
    if (!target) return false;

    const byId = new Map();
    for (const m of target.messages) {
      byId.set(m.id, m);
    }
    for (const m of aliasChat.messages) {
      if (!byId.has(m.id)) {
        byId.set(m.id, {
          ...m,
          rawRemoteJid: m.rawRemoteJid || aliasJid,
        });
        this._touchChat(target, m.id);
      }
    }
    target.messages = Array.from(byId.values());
    this._sortAndTrim(target);

    const latest = target.messages[target.messages.length - 1];
    if (latest) {
      target.lastMessage = latest.text;
      target.lastMessageSender = latest.fromMe ? 'You' : latest.senderName;
      target.lastMessageFromMe = latest.fromMe;
      target.lastMessageMediaType = latest.mediaType;
      target.lastMessageAt = Math.max(target.lastMessageAt || 0, latest.timestamp || 0, aliasChat.lastMessageAt || 0);
    } else if ((aliasChat.lastMessageAt || 0) > (target.lastMessageAt || 0)) {
      target.lastMessageAt = aliasChat.lastMessageAt;
      if (aliasChat.lastMessage) target.lastMessage = aliasChat.lastMessage;
    }
    target.unreadCount = Math.max(target.unreadCount || 0, aliasChat.unreadCount || 0);
    if (aliasChat.name && aliasChat.name !== aliasJid && aliasChat.name !== derivePhoneFromJid(aliasJid)) {
      const targetLooksRaw = target.name === target.jid || target.name === derivePhoneFromJid(target.jid);
      if (targetLooksRaw) target.name = aliasChat.name;
    }

    this._touchChat(target);
    this._dropChat(aliasJid);
    if (this.lastChatJid === aliasJid) this.lastChatJid = canonicalJid;
    this.version += 1;
    this._scheduleSave();
    return true;
  }

  getLidJids() {
    const out = new Set();
    for (const [jid, chat] of this.chats.entries()) {
      if (jid.endsWith('@lid')) out.add(jid);
      for (const m of chat.messages) {
        if (m?.senderJid && m.senderJid.endsWith('@lid')) {
          out.add(m.senderJid);
        }
      }
    }
    return Array.from(out);
  }

  getOldestMessage(jid) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat || !Array.isArray(chat.messages) || chat.messages.length === 0) return null;
    for (const m of chat.messages) {
      if (m && m.id && !String(m.id).startsWith('local-')) {
        return { ...m };
      }
    }
    return null;
  }

  getSyncAnchorForMessage(jid, targetMessageId) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat || !Array.isArray(chat.messages) || chat.messages.length === 0) return null;
    if (targetMessageId) {
      const idx = chat.messages.findIndex((m) => m?.id === targetMessageId);
      if (idx >= 0) {
        // Walk forward up to 40 messages from target so fetchMessageHistory pulls backwards across targetMessageId
        const endIdx = Math.min(chat.messages.length - 1, idx + 40);
        for (let i = endIdx; i > idx; i -= 1) {
          const candidate = chat.messages[i];
          if (candidate && candidate.id && !String(candidate.id).startsWith('local-')) {
            return { ...candidate };
          }
        }
      }
    }
    return this.getOldestMessage(canonical);
  }

  recordHistorySync({ chatsCount = 0, messagesCount = 0, progress = null } = {}) {
    this.syncMeta.historySyncCount = (this.syncMeta.historySyncCount || 0) + 1;
    this.syncMeta.lastHistorySyncAt = new Date().toISOString();
    this.syncMeta.lastSyncedChats = (this.syncMeta.lastSyncedChats || 0) + Math.max(0, Number(chatsCount) || 0);
    this.syncMeta.lastSyncedMessages = (this.syncMeta.lastSyncedMessages || 0) + Math.max(0, Number(messagesCount) || 0);
    if (typeof progress === 'number' && Number.isFinite(progress)) {
      this.syncMeta.progress = Math.max(0, Math.min(100, Math.round(progress)));
    }
    this._touchItem('meta', 'sync');
    this.version += 1;
    this._scheduleSave();
  }

  upsertContact({ jid, name = null, phone = null } = {}) {
    if (!jid || typeof jid !== 'string' || jid === 'status@broadcast' || jid.endsWith('@g.us')) return null;
    const canonical = this.resolveAlias(jid.trim());
    if (!canonical || canonical.endsWith('@g.us') || canonical === 'status@broadcast') return null;

    const cleanPhone = String(
      phone || (canonical.endsWith('@s.whatsapp.net') ? derivePhoneFromJid(canonical) : ''),
    ).replace(/\D/g, '');
    const cleanName = typeof name === 'string' ? name.trim() : '';
    const existing = this.contacts.get(canonical);
    if (existing) {
      let changed = false;
      const currentLooksRaw = existing.name === canonical || existing.name === derivePhoneFromJid(canonical) || existing.name === existing.phone;
      if (cleanName && (currentLooksRaw || existing.name !== cleanName)) {
        existing.name = cleanName;
        changed = true;
      }
      if (cleanPhone && !existing.phone) {
        existing.phone = cleanPhone;
        changed = true;
      }
      if (changed) {
        existing.updatedAt = Date.now();
        this._touchItem('contact', canonical);
        this.version += 1;
        this._scheduleSave();
      }
      return existing;
    }

    const entry = {
      jid: canonical,
      name: cleanName || (cleanPhone ? `+${cleanPhone}` : derivePhoneFromJid(canonical)) || canonical,
      phone: cleanPhone,
      updatedAt: Date.now(),
    };
    this.contacts.set(canonical, entry);
    this._touchItem('contact', canonical);
    while (this.contacts.size > MAX_CONTACTS) {
      const oldestKey = this.contacts.keys().next().value;
      this.contacts.delete(oldestKey);
      this._touchItem('contact', oldestKey);
    }
    this.version += 1;
    this._scheduleSave();
    return entry;
  }

  listContacts({ limit = 2000 } = {}) {
    const safeLimit = Math.min(MAX_CONTACTS, Math.max(1, Number(limit) || 2000));
    return Array.from(this.contacts.values())
      .sort((a, b) => {
        const aHasPn = a.jid.endsWith('@s.whatsapp.net') ? 1 : 0;
        const bHasPn = b.jid.endsWith('@s.whatsapp.net') ? 1 : 0;
        if (bHasPn !== aHasPn) return bHasPn - aHasPn;
        return String(a.name || '').localeCompare(String(b.name || ''));
      })
      .slice(0, safeLimit);
  }

  upsertChatMeta({ jid, name, isGroup, unreadCount, lastMessageAt, createIfMissing = true } = {}) {
    const canonical = this.resolveAlias(jid);
    if (!canonical || typeof canonical !== 'string' || canonical === 'status@broadcast') return null;
    const existed = this.chats.has(canonical);
    if (!createIfMissing && !existed) return null;
    const prevName = existed ? this.chats.get(canonical).name : null;
    const chat = this._ensureChat(canonical, { name, isGroup, forceName: Boolean(name) });
    if (!chat) return null;
    let changed = !existed || chat.name !== prevName;
    if (typeof unreadCount === 'number' && Number.isFinite(unreadCount) && unreadCount >= 0 && chat.unreadCount !== unreadCount) {
      chat.unreadCount = unreadCount;
      changed = true;
    }
    if (lastMessageAt !== undefined && lastMessageAt !== null) {
      const ts = parseTimestampMsOrNull(lastMessageAt);
      const latestMsg = chat.messages.length > 0 ? chat.messages[chat.messages.length - 1] : null;
      const minBaseline = Math.max(chat.lastMessageAt || 0, latestMsg?.timestamp || 0);
      if (ts && ts > minBaseline) {
        chat.lastMessageAt = ts;
        changed = true;
      }
    }
    if (changed) {
      this._touchChat(chat);
      this.version += 1;
      this._scheduleSave();
    }
    return chat;
  }

  deleteChat(jid) {
    if (!jid || typeof jid !== 'string') return false;
    const raw = jid.trim();
    const canonical = this.resolveAlias(raw);
    let deleted = false;
    if (this._dropChat(raw)) deleted = true;
    if (canonical && canonical !== raw && this._dropChat(canonical)) deleted = true;
    for (const [lid, pn] of this.lidMap.entries()) {
      if (pn === canonical || lid === raw) {
        if (this._dropChat(lid)) deleted = true;
      }
    }
    if (this.lastChatJid === raw || this.lastChatJid === canonical) {
      this.lastChatJid = null;
    }
    if (deleted) {
      this.version += 1;
      this._scheduleSave();
    }
    return deleted;
  }

  getMessageById(jid, messageId) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat || !messageId) return null;
    const found = chat.messages.find((m) => m.id === messageId);
    return found ? { ...found, reactions: Array.isArray(found.reactions) ? found.reactions.map((r) => ({ ...r })) : [] } : null;
  }

  recordMessage({
    jid,
    rawRemoteJid = null,
    id = null,
    fromMe = false,
    senderJid = null,
    senderPhone = null,
    senderName = null,
    chatName = null,
    text = '',
    mediaType = 'text',
    mediaId = null,
    thumbDataUrl = null,
    mimetype = null,
    sizeBytes = null,
    fileName = null,
    quoted = null,
    forwarded = false,
    contacts = null,
    location = null,
    timestamp = Date.now(),
    incrementUnread = !fromMe,
    allowUpdate = false,
  } = {}) {
    const canonical = this.resolveAlias(jid);
    if (!canonical || typeof canonical !== 'string' || canonical === 'status@broadcast') return null;
    const isGroup = canonical.endsWith('@g.us');
    const resolvedChatName = chatName || (!isGroup && !fromMe && senderName ? senderName : null);
    const chat = this._ensureChat(canonical, { name: resolvedChatName, isGroup });
    if (!chat) return null;

    const safeThumb = sanitizeThumbDataUrl(thumbDataUrl);
    const cleanContacts = Array.isArray(contacts) && contacts.length > 0
      ? contacts
          .slice(0, 20)
          .map((c) => ({
            name: String(c?.name || 'Contact').trim() || 'Contact',
            phones: Array.isArray(c?.phones)
              ? c.phones.map((p) => String(p || '').trim()).filter(Boolean).slice(0, 5)
              : [],
          }))
      : null;
    const cleanLocation = location && typeof location === 'object' && Number.isFinite(location.lat) && Number.isFinite(location.lng)
      ? {
          lat: Number(location.lat),
          lng: Number(location.lng),
          ...(location.name ? { name: String(location.name) } : {}),
          ...(location.address ? { address: String(location.address) } : {}),
        }
      : null;
    const cleanId = id ? String(id) : `local-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const existing = chat.messages.find((m) => m.id === cleanId);
    if (existing) {
      let changed = false;
      const incomingSender = senderJid ? this.resolveAlias(String(senderJid).replace(/:\d+@/, '@')) : null;
      const incomingIsRealUser = Boolean(incomingSender && !incomingSender.endsWith('@g.us'));
      const existingNeedsSenderFix = !existing.senderJid || existing.senderJid.endsWith('@g.us') || (existing.senderJid.endsWith('@lid') && incomingSender?.endsWith('@s.whatsapp.net'));
      const groupDigits = derivePhoneFromJid(canonical);
      if (incomingIsRealUser && (existingNeedsSenderFix || (allowUpdate && existing.senderJid !== incomingSender))) {
        existing.senderJid = incomingSender;
        if (senderPhone) {
          existing.senderPhone = senderPhone;
        } else if (incomingSender.endsWith('@s.whatsapp.net')) {
          existing.senderPhone = derivePhoneFromJid(incomingSender);
        } else if (existing.senderPhone === groupDigits) {
          existing.senderPhone = '';
        }
        const cleanedOldName = existing.senderName === groupDigits || /^\d{14,}$/.test(existing.senderName || '');
        if (senderName || cleanedOldName) {
          existing.senderName = senderName || existing.senderPhone || (incomingSender.endsWith('@lid') ? 'WhatsApp User' : 'Member');
        }
        changed = true;
      } else if (senderName && (!existing.senderName || existing.senderName === existing.senderPhone || existing.senderName === groupDigits || existing.senderName === 'Member' || /^\d{14,}$/.test(existing.senderName))) {
        existing.senderName = senderName;
        changed = true;
      }
      if (allowUpdate && typeof text === 'string' && text && existing.text !== text) {
        existing.text = text;
        changed = true;
      }
      if (allowUpdate && mediaType && existing.mediaType !== mediaType) {
        existing.mediaType = mediaType;
        changed = true;
      }
      if (cleanContacts && (!Array.isArray(existing.contacts) || existing.contacts.length === 0)) {
        existing.contacts = cleanContacts;
        if (text) existing.text = text;
        changed = true;
      }
      if (cleanLocation && !existing.location) {
        existing.location = cleanLocation;
        if (text) existing.text = text;
        changed = true;
      }
      if (mediaId && !existing.mediaId) {
        existing.mediaId = mediaId;
        existing.mimetype = mimetype || existing.mimetype;
        existing.sizeBytes = sizeBytes ?? existing.sizeBytes;
        existing.fileName = fileName || existing.fileName;
        changed = true;
      }
      if (safeThumb && !existing.thumbDataUrl) {
        existing.thumbDataUrl = safeThumb;
        changed = true;
      }
      if (rawRemoteJid && !existing.rawRemoteJid) {
        existing.rawRemoteJid = rawRemoteJid;
        changed = true;
      }
      if (changed) {
        const latest = chat.messages[chat.messages.length - 1];
        if (latest && latest.id === existing.id) {
          chat.lastMessage = existing.text;
          chat.lastMessageMediaType = existing.mediaType;
        }
        this._touchChat(chat, existing.id);
        this._noteSenders(existing);
        this.lastChatJid = canonical;
        this.version += 1;
        this._scheduleSave();
      }
      return existing;
    }

    const ts = normalizeTimestampMs(timestamp);
    const cleanSenderJid = senderJid ? this.resolveAlias(String(senderJid).replace(/:\d+@/, '@')) : (fromMe ? null : canonical);
    const cleanSenderPhone = senderPhone || (cleanSenderJid && !cleanSenderJid.endsWith('@g.us') && !cleanSenderJid.endsWith('@lid') ? derivePhoneFromJid(cleanSenderJid) : '');
    let cleanQuoted = null;
    if (quoted && typeof quoted === 'object') {
      const rawQP = String(quoted.senderPhone || '').replace(/\D/g, '');
      const mappedQ = quoted.senderJid
        ? this.resolveAlias(String(quoted.senderJid))
        : (rawQP && this.lidMap.has(`${rawQP}@lid`) ? this.lidMap.get(`${rawQP}@lid`) : '');
      const validQPn = mappedQ && mappedQ.endsWith('@s.whatsapp.net')
        ? mappedQ
        : (!rawQP || rawQP.length >= 14 ? '' : `${rawQP}@s.whatsapp.net`);
      const qPhone = mappedQ && mappedQ.endsWith('@s.whatsapp.net')
        ? derivePhoneFromJid(mappedQ)
        : (rawQP && rawQP.length < 14 && validQPn ? rawQP : '');
      const ctQ = validQPn ? this.contacts.get(validQPn) : null;
      const rawQName = String(quoted.senderName || '').trim();
      const qName = (ctQ?.name && !ctQ.name.startsWith('+'))
        ? ctQ.name
        : (rawQName && !/^\d{14,}$/.test(rawQName) ? rawQName : (qPhone || 'Message'));
      const safeQuotedThumb = sanitizeThumbDataUrl(quoted.thumbDataUrl);
      cleanQuoted = {
        id: quoted.id ? String(quoted.id) : null,
        ...(validQPn ? { senderJid: validQPn } : {}),
        senderName: qName,
        senderPhone: qPhone,
        text: String(quoted.text || ''),
        mediaType: quoted.mediaType || 'text',
        mediaId: quoted.mediaId || null,
        ...(safeQuotedThumb ? { thumbDataUrl: safeQuotedThumb } : {}),
      };
    }

    if (cleanQuoted?.id && cleanQuoted.senderJid && cleanQuoted.senderJid.endsWith('@s.whatsapp.net')) {
      const qTarget = chat.messages.find((m) => m.id === cleanQuoted.id);
      if (qTarget && !qTarget.fromMe && (!qTarget.senderJid || qTarget.senderJid.endsWith('@g.us') || qTarget.senderJid.endsWith('@lid'))) {
        qTarget.senderJid = cleanQuoted.senderJid;
        qTarget.senderPhone = cleanQuoted.senderPhone;
        if (!qTarget.senderName || qTarget.senderName === derivePhoneFromJid(canonical) || qTarget.senderName === 'Member') {
          qTarget.senderName = cleanQuoted.senderName || cleanQuoted.senderPhone;
        }
        this._touchChat(chat, qTarget.id);
        this._noteSenders(qTarget);
      }
    }

    const entry = {
      id: cleanId,
      fromMe: Boolean(fromMe),
      rawRemoteJid: rawRemoteJid && rawRemoteJid !== canonical ? String(rawRemoteJid) : null,
      senderJid: cleanSenderJid,
      senderPhone: cleanSenderPhone,
      senderName: fromMe ? 'You' : (senderName || cleanSenderPhone || 'Member'),
      text: String(text || ''),
      mediaType: mediaType || 'text',
      mediaId: mediaId || null,
      thumbDataUrl: safeThumb,
      mimetype: mimetype || null,
      sizeBytes: typeof sizeBytes === 'number' ? sizeBytes : null,
      fileName: fileName || null,
      ...(cleanContacts ? { contacts: cleanContacts } : {}),
      ...(cleanLocation ? { location: cleanLocation } : {}),
      quoted: cleanQuoted,
      forwarded: Boolean(forwarded),
      reactions: [],
      timestamp: ts,
      status: fromMe ? 'sent' : 'received',
    };

    chat.messages.push(entry);
    this._touchChat(chat, entry.id);
    this._noteSenders(entry);
    this._sortAndTrim(chat);

    const latest = chat.messages[chat.messages.length - 1];
    if (latest) {
      chat.lastMessage = latest.text;
      chat.lastMessageSender = latest.fromMe ? 'You' : latest.senderName;
      chat.lastMessageFromMe = latest.fromMe;
      chat.lastMessageMediaType = latest.mediaType;
      chat.lastMessageAt = latest.timestamp;
    }
    if (!fromMe && incrementUnread) {
      chat.unreadCount = (chat.unreadCount || 0) + 1;
    }

    this.lastChatJid = canonical;
    this.version += 1;
    this._scheduleSave();
    return entry;
  }

  updateMessageMedia(jid, messageId, { mediaId = null, mimetype = null, sizeBytes = null, fileName = null, thumbDataUrl = null } = {}) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat || !messageId) return null;
    const msg = chat.messages.find((m) => m.id === messageId);
    if (!msg) return null;
    let changed = false;
    if (mediaId && msg.mediaId !== mediaId) {
      msg.mediaId = mediaId;
      changed = true;
    }
    if (mimetype) {
      msg.mimetype = mimetype;
      changed = true;
    }
    if (typeof sizeBytes === 'number') {
      msg.sizeBytes = sizeBytes;
      changed = true;
    }
    if (fileName) {
      msg.fileName = fileName;
      changed = true;
    }
    const safeThumb = sanitizeThumbDataUrl(thumbDataUrl);
    if (safeThumb && !msg.thumbDataUrl) {
      msg.thumbDataUrl = safeThumb;
      changed = true;
    }
    if (changed) {
      this._touchChat(chat, msg.id);
      this.lastChatJid = canonical;
      this.version += 1;
      this._scheduleSave();
    }
    return { ...msg, reactions: Array.isArray(msg.reactions) ? msg.reactions.map((r) => ({ ...r })) : [] };
  }

  recordReaction({ jid, messageId, emoji = '', senderJid = 'me' } = {}) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat || !messageId) return null;
    const msg = chat.messages.find((m) => m.id === messageId);
    if (!msg) return null;
    if (!Array.isArray(msg.reactions)) msg.reactions = [];
    const normalizeSenderKey = (val) => String(val || 'me').trim().replace(/:\d+@/, '@');
    const senderKey = normalizeSenderKey(senderJid);
    const cleanEmoji = String(emoji || '').trim();
    msg.reactions = msg.reactions.filter((r) => normalizeSenderKey(r.senderJid) !== senderKey);
    if (cleanEmoji) {
      msg.reactions.push({ emoji: cleanEmoji, senderJid: senderKey });
    }
    this._touchChat(chat, msg.id);
    this.lastChatJid = canonical;
    this.version += 1;
    this._scheduleSave();
    return { ...msg, reactions: msg.reactions.map((r) => ({ ...r })) };
  }

  markRead(jid) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat) return false;
    if (chat.unreadCount === 0) return true;
    chat.unreadCount = 0;
    this._touchChat(chat);
    this.version += 1;
    this._scheduleSave();
    return true;
  }

  getMessages(jid, { limit = 80 } = {}) {
    const canonical = this.resolveAlias(jid);
    const chat = this.chats.get(canonical) || this.chats.get(jid);
    if (!chat) return [];
    const safeLimit = Math.min(MAX_MESSAGES_LOADED, Math.max(1, Number(limit) || 80));
    return chat.messages.slice(-safeLimit).map((m) => ({
      ...m,
      reactions: Array.isArray(m.reactions) ? m.reactions.map((r) => ({ ...r })) : [],
    }));
  }

  getSummary() {
    let totalUnread = 0;
    let totalMessages = 0;
    for (const chat of this.chats.values()) {
      totalUnread += Math.max(0, Number(chat.unreadCount) || 0);
      totalMessages += Array.isArray(chat.messages) ? chat.messages.length : 0;
    }
    return {
      version: this.version,
      chatCount: this.chats.size,
      contactCount: this.contacts.size,
      totalMessages,
      totalUnread,
      lastChatJid: this.lastChatJid,
      syncMeta: { ...this.syncMeta },
    };
  }

  listChats({ groups = [], lists = [], limit = 250 } = {}) {
    const listMap = new Map();
    for (const list of Array.isArray(lists) ? lists : []) {
      const ids = Array.isArray(list.chatIds) ? list.chatIds : [];
      for (const chatId of ids) {
        if (!listMap.has(chatId)) listMap.set(chatId, []);
        listMap.get(chatId).push(list.id);
      }
    }

    const merged = new Map();

    for (const grp of Array.isArray(groups) ? groups : []) {
      if (!grp?.id) continue;
      const stored = this.chats.get(grp.id);
      merged.set(grp.id, {
        jid: grp.id,
        id: grp.id,
        name: grp.subject || stored?.name || derivePhoneFromJid(grp.id),
        isGroup: true,
        size: grp.size ?? null,
        isAdmin: Boolean(grp.isAdmin),
        canAddMembers: Boolean(grp.canAddMembers),
        memberAddMode: Boolean(grp.memberAddMode),
        announce: Boolean(grp.announce),
        restrict: Boolean(grp.restrict),
        isCommunity: Boolean(grp.isCommunity),
        isCommunityAnnounce: Boolean(grp.isCommunityAnnounce),
        unreadCount: stored?.unreadCount || 0,
        lastMessage: stored?.lastMessage || '',
        lastMessageSender: stored?.lastMessageSender || null,
        lastMessageFromMe: Boolean(stored?.lastMessageFromMe),
        lastMessageMediaType: stored?.lastMessageMediaType || 'text',
        lastMessageAt: stored?.lastMessageAt || 0,
        listIds: listMap.get(grp.id) || [],
      });
    }

    for (const stored of this.chats.values()) {
      if (merged.has(stored.jid)) continue;
      merged.set(stored.jid, {
        jid: stored.jid,
        id: stored.jid,
        name: stored.name || derivePhoneFromJid(stored.jid),
        isGroup: Boolean(stored.isGroup),
        size: null,
        isAdmin: false,
        canAddMembers: false,
        memberAddMode: false,
        announce: false,
        restrict: false,
        isCommunity: false,
        isCommunityAnnounce: false,
        unreadCount: stored.unreadCount || 0,
        lastMessage: stored.lastMessage || '',
        lastMessageSender: stored.lastMessageSender || null,
        lastMessageFromMe: Boolean(stored.lastMessageFromMe),
        lastMessageMediaType: stored.lastMessageMediaType || 'text',
        lastMessageAt: stored.lastMessageAt || 0,
        listIds: listMap.get(stored.jid) || [],
      });
    }

    const safeLimit = Math.min(500, Math.max(1, Number(limit) || 250));
    return Array.from(merged.values())
      .sort((a, b) => {
        if ((b.lastMessageAt || 0) !== (a.lastMessageAt || 0)) {
          return (b.lastMessageAt || 0) - (a.lastMessageAt || 0);
        }
        return String(a.name || '').localeCompare(String(b.name || ''));
      })
      .slice(0, safeLimit);
  }

  async clear() {
    this.chats.clear();
    this.contacts.clear();
    this.lidMap.clear();
    this.mediaIndex.clear();
    this.memoryMedia.clear();
    this.syncMeta = {
      historySyncCount: 0,
      lastHistorySyncAt: null,
      lastSyncedChats: 0,
      lastSyncedMessages: 0,
      progress: null,
    };
    this.lastChatJid = null;
    this.version += 1;
    if (this.mediaDir) {
      await fs.rm(this.mediaDir, { recursive: true, force: true }).catch(() => {});
    }
    this._seenSenders.clear();
    this._resetChanges();
    if (!this.db) return;
    clearTimeout(this._saveTimer);
    this._saveTimer = null;
    await this._writing;
    this._resetChanges();
    this._complete = false;
    // The files themselves go, so nothing of the old account stays behind.
    try {
      this.db.destroy();
    } catch (err) {
      console.error(`[Chats] Could not delete ${this.db.file}: ${err.message}`);
    }
    await fs.rm(this.filePath, { force: true }).catch(() => {});
  }
}
