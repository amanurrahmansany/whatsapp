import fs from 'node:fs/promises';
import path from 'node:path';
import makeWASocket, {
  Browsers,
  DisconnectReason,
  downloadMediaMessage,
  fetchLatestBaileysVersion,
  fetchLatestWaWebVersion,
  useMultiFileAuthState,
} from '@whiskeysockets/baileys';
import pino from 'pino';
import QRCode from 'qrcode';
import { atomicWriteJson } from './atomic-fs.js';
import { WhatsAppListsStore } from './auto-groups.js';
import { ChatStore, extractOutgoingPreview, parseTimestampMsOrNull } from './chat-store.js';

const PARTICIPANT_STATUS_LABELS = {
  200: 'Added',
  401: 'Not group admin (cannot add)',
  403: 'Privacy restricted (invite link required)',
  '403-invited': 'Privacy restricted -> Sent Group Invite',
  404: 'Phone not on WhatsApp',
  408: 'Recently left group',
  409: 'Already in group',
  417: 'Group is full',
  429: 'WhatsApp rate limit hit (paused safely)',
  500: 'WhatsApp server rejected add request',
};

const BENIGN_WA_NOISE_PATTERNS = [
  'No session found to decrypt message',
  'No SenderKeyRecord found for decryption',
  'failed to decrypt message',
  'transaction failed, rolling back',
  'Buffer timeout reached, auto-flushing',
  'Bad MAC',
  'No matching sessions for message',
  'failed to process sender key distribution message',
  'failed to obtain extra info',
];

const LIBSIGNAL_CONSOLE_PREFIXES = [
  'Closing session:',
  'Opening session:',
  'Removing old closed session:',
  'Closing open session in favor of incoming prekey bundle',
  'Decrypted message with closed session.',
  'Session already closed',
  'Session already open',
];

/**
 * Suppress verbose hardcoded `console.info`/`console.warn` SessionEntry dumps
 * emitted by `libsignal` during normal Signal key rotation (unless debug/trace).
 * @param {{ level?: string, consoleObj?: Console }} [options]
 * @returns {() => void} Restore function
 */
export function installLibsignalLogFilter({ level = 'error', consoleObj = console } = {}) {
  if (level === 'debug' || level === 'trace') {
    return () => {};
  }
  const origInfo = consoleObj.info.bind(consoleObj);
  const origWarn = consoleObj.warn.bind(consoleObj);

  const isNoise = (args) => {
    const first = args[0];
    return typeof first === 'string' && LIBSIGNAL_CONSOLE_PREFIXES.some((prefix) => first.startsWith(prefix));
  };

  consoleObj.info = (...args) => {
    if (isNoise(args)) return;
    origInfo(...args);
  };
  consoleObj.warn = (...args) => {
    if (isNoise(args)) return;
    origWarn(...args);
  };

  return () => {
    consoleObj.info = origInfo;
    consoleObj.warn = origWarn;
  };
}

function extractLogText(arg1, arg2) {
  const parts = [];
  if (typeof arg1 === 'string') parts.push(arg1);
  else if (arg1 && typeof arg1 === 'object') {
    if (typeof arg1.msg === 'string') parts.push(arg1.msg);
    if (arg1.err?.message) parts.push(String(arg1.err.message));
    if (arg1.error?.message) parts.push(String(arg1.error.message));
  }
  if (typeof arg2 === 'string') parts.push(arg2);
  return parts.join(' ');
}

export function isBenignBaileysNoise(arg1, arg2) {
  const combined = extractLogText(arg1, arg2);
  if (!combined) return false;
  return BENIGN_WA_NOISE_PATTERNS.some((pattern) => combined.includes(pattern));
}

/**
 * Create a Baileys-compatible logger that suppresses transient incoming group
 * sender-key retry noise unless WA_LOG_LEVEL is set to 'debug' or 'trace'.
 * @param {string} level
 * @param {any} [baseLogger]
 */
export function createBaileysLogger(level = 'error', baseLogger = pino({ level })) {
  if (level === 'debug' || level === 'trace') {
    return baseLogger;
  }
  const wrap = (target) => ({
    get level() {
      return target.level;
    },
    set level(val) {
      target.level = val;
    },
    child(obj) {
      return wrap(target.child(obj));
    },
    trace(obj, msg) {
      target.trace(obj, msg);
    },
    debug(obj, msg) {
      target.debug(obj, msg);
    },
    info(obj, msg) {
      target.info(obj, msg);
    },
    warn(obj, msg) {
      if (isBenignBaileysNoise(obj, msg)) return;
      target.warn(obj, msg);
    },
    error(obj, msg) {
      if (isBenignBaileysNoise(obj, msg)) return;
      target.error(obj, msg);
    },
  });
  return wrap(baseLogger);
}

/**
 * Bounded in-memory TTL cache implementing Baileys CacheStore.
 */
export class MemoryTtlCache {
  constructor({ ttlMs = 5 * 60 * 1000, maxEntries = 1000 } = {}) {
    this.ttlMs = ttlMs;
    this.maxEntries = maxEntries;
    this.store = new Map();
  }

  get(key) {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (entry.expiresAt <= Date.now()) {
      this.store.delete(key);
      return undefined;
    }
    return entry.value;
  }

  set(key, value) {
    if (this.store.has(key)) {
      this.store.delete(key);
    } else if (this.store.size >= this.maxEntries) {
      const oldestKey = this.store.keys().next().value;
      this.store.delete(oldestKey);
    }
    this.store.set(key, { value, expiresAt: Date.now() + this.ttlMs });
    return true;
  }

  del(key) {
    return this.store.delete(key);
  }

  flushAll() {
    this.store.clear();
  }
}

function unwrapMessagePayload(rawMessage) {
  let m = rawMessage;
  let destinationJid = null;
  for (let depth = 0; depth < 6 && m && typeof m === 'object'; depth += 1) {
    if (m.deviceSentMessage?.message) {
      if (m.deviceSentMessage.destinationJid) {
        destinationJid = m.deviceSentMessage.destinationJid;
      }
      m = m.deviceSentMessage.message;
      continue;
    }
    if (m.ephemeralMessage?.message) {
      m = m.ephemeralMessage.message;
      continue;
    }
    if (m.viewOnceMessage?.message) {
      m = m.viewOnceMessage.message;
      continue;
    }
    if (m.viewOnceMessageV2?.message) {
      m = m.viewOnceMessageV2.message;
      continue;
    }
    if (m.viewOnceMessageV2Extension?.message) {
      m = m.viewOnceMessageV2Extension.message;
      continue;
    }
    if (m.documentWithCaptionMessage?.message) {
      m = m.documentWithCaptionMessage.message;
      continue;
    }
    if (m.associatedChildMessage?.message) {
      m = m.associatedChildMessage.message;
      continue;
    }
    if (m.groupStatusMessage?.message) {
      m = m.groupStatusMessage.message;
      continue;
    }
    if (m.groupStatusMessageV2?.message) {
      m = m.groupStatusMessageV2.message;
      continue;
    }
    if (m.botInvokeMessage?.message) {
      m = m.botInvokeMessage.message;
      continue;
    }
    if (m.editedMessage?.message?.protocolMessage?.editedMessage) {
      m = m.editedMessage.message.protocolMessage.editedMessage;
      continue;
    }
    if (m.protocolMessage?.editedMessage) {
      m = m.protocolMessage.editedMessage;
      continue;
    }
    if (m.editedMessage?.message) {
      m = m.editedMessage.message;
      continue;
    }
    break;
  }
  return { content: m || null, destinationJid };
}

function parseVcardContact({ displayName = '', vcard = '' } = {}) {
  const rawVcard = typeof vcard === 'string' ? vcard.replace(/\r?\n[ \t]/g, '') : '';
  let name = String(displayName || '').trim();
  const phones = [];
  const seen = new Set();

  if (rawVcard) {
    const lines = rawVcard.split(/\r?\n/);
    for (const line of lines) {
      if (!name && /^FN(?:;[^:]*)?:/i.test(line)) {
        name = line.slice(line.indexOf(':') + 1).trim();
      }
      if (/^(?:item\d+\.)?TEL(?:;[^:]*)?:/i.test(line)) {
        const waidMatch = /;waid=([+\d]+)/i.exec(line);
        const valuePart = line.slice(line.indexOf(':') + 1).replace(/^tel:/i, '').trim();
        const candidate = valuePart || (waidMatch ? `+${waidMatch[1].replace(/^\+/, '')}` : '');
        const clean = candidate.replace(/[^\d+]/g, '');
        if (clean.replace(/\D/g, '').length >= 5 && !seen.has(clean)) {
          seen.add(clean);
          phones.push(candidate.startsWith('+') || !waidMatch ? candidate : `+${clean}`);
        } else if (waidMatch?.[1]) {
          const waPhone = `+${waidMatch[1].replace(/^\+/, '')}`;
          if (!seen.has(waPhone)) {
            seen.add(waPhone);
            phones.push(waPhone);
          }
        }
      }
    }
  }

  return {
    name: name || phones[0] || 'Contact',
    phones,
  };
}

function toThumbDataUrl(rawThumb) {
  if (!rawThumb) return null;
  let b64 = '';
  if (Buffer.isBuffer(rawThumb)) {
    b64 = rawThumb.toString('base64');
  } else if (rawThumb instanceof Uint8Array) {
    b64 = Buffer.from(rawThumb).toString('base64');
  } else if (typeof rawThumb === 'string' && rawThumb.length > 0) {
    if (rawThumb.startsWith('data:image/')) {
      return rawThumb.length <= 128_000 ? rawThumb : null;
    }
    b64 = rawThumb;
  } else if (typeof rawThumb === 'object' && Array.isArray(rawThumb.data)) {
    b64 = Buffer.from(rawThumb.data).toString('base64');
  }
  if (!b64 || b64.length > 125_000) return null;
  return `data:image/jpeg;base64,${b64}`;
}

function extractIncomingPreview(msg) {
  const { content: m, destinationJid } = unwrapMessagePayload(msg?.message);
  if (!m) return { text: null, mediaType: null, mimetype: null, fileName: null, thumbDataUrl: null, contextInfo: null, destinationJid };
  if (typeof m.conversation === 'string') {
    return { text: m.conversation, mediaType: 'text', mimetype: null, fileName: null, thumbDataUrl: null, contextInfo: null, destinationJid };
  }
  if (typeof m.extendedTextMessage?.text === 'string') {
    return {
      text: m.extendedTextMessage.text,
      mediaType: 'text',
      mimetype: null,
      fileName: null,
      thumbDataUrl: null,
      contextInfo: m.extendedTextMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.imageMessage) {
    return {
      text: m.imageMessage.caption || '[Image]',
      mediaType: 'image',
      mimetype: m.imageMessage.mimetype || 'image/jpeg',
      fileName: 'image.jpg',
      thumbDataUrl: toThumbDataUrl(m.imageMessage.jpegThumbnail),
      contextInfo: m.imageMessage.contextInfo || null,
      destinationJid,
    };
  }
  const videoPayload = m.videoMessage || m.ptvMessage;
  if (videoPayload) {
    const isPtv = Boolean(m.ptvMessage && !m.videoMessage);
    return {
      text: videoPayload.caption || (isPtv ? '[Video Note]' : '[Video]'),
      mediaType: 'video',
      mimetype: videoPayload.mimetype || 'video/mp4',
      fileName: isPtv ? 'video-note.mp4' : 'video.mp4',
      thumbDataUrl: toThumbDataUrl(videoPayload.jpegThumbnail),
      contextInfo: videoPayload.contextInfo || null,
      destinationJid,
    };
  }
  if (m.albumMessage) {
    const photos = Number(m.albumMessage.expectedImageCount) || 0;
    const videos = Number(m.albumMessage.expectedVideoCount) || 0;
    const parts = [];
    if (photos > 0) parts.push(`${photos} photos`);
    if (videos > 0) parts.push(`${videos} videos`);
    return {
      text: parts.length > 0 ? `[Album: ${parts.join(', ')}]` : '[Album]',
      mediaType: 'text',
      mimetype: null,
      fileName: null,
      thumbDataUrl: null,
      contextInfo: m.albumMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.documentMessage) {
    const name = m.documentMessage.fileName || 'Document';
    return {
      text: m.documentMessage.caption || `[Document: ${name}]`,
      mediaType: 'document',
      mimetype: m.documentMessage.mimetype || 'application/octet-stream',
      fileName: name,
      thumbDataUrl: toThumbDataUrl(m.documentMessage.jpegThumbnail),
      contextInfo: m.documentMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.audioMessage) {
    return {
      text: m.audioMessage.ptt ? '[Voice Note]' : '[Audio]',
      mediaType: 'audio',
      mimetype: m.audioMessage.mimetype || 'audio/ogg; codecs=opus',
      fileName: m.audioMessage.ptt ? 'voice-note.ogg' : 'audio.ogg',
      thumbDataUrl: null,
      contextInfo: m.audioMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.stickerMessage) {
    return {
      text: '[Sticker]',
      mediaType: 'sticker',
      mimetype: m.stickerMessage.mimetype || 'image/webp',
      fileName: 'sticker.webp',
      thumbDataUrl: null,
      contextInfo: m.stickerMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.locationMessage) {
    const label = m.locationMessage.name || m.locationMessage.address || '';
    const lat = Number(m.locationMessage.degreesLatitude);
    const lng = Number(m.locationMessage.degreesLongitude);
    return {
      text: label ? `📍 ${label}` : '📍 Location',
      mediaType: 'location',
      mimetype: null,
      fileName: null,
      thumbDataUrl: toThumbDataUrl(m.locationMessage.jpegThumbnail),
      location: Number.isFinite(lat) && Number.isFinite(lng)
        ? {
            lat,
            lng,
            name: m.locationMessage.name || null,
            address: m.locationMessage.address || null,
          }
        : null,
      contextInfo: m.locationMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.contactMessage) {
    const contact = parseVcardContact(m.contactMessage);
    return {
      text: contact.phones[0] ? `👤 ${contact.name} (${contact.phones[0]})` : `👤 ${contact.name}`,
      mediaType: 'contact',
      mimetype: null,
      fileName: null,
      thumbDataUrl: null,
      contacts: [contact],
      contextInfo: m.contactMessage.contextInfo || null,
      destinationJid,
    };
  }
  if (m.contactsArrayMessage) {
    const rawContacts = Array.isArray(m.contactsArrayMessage.contacts) ? m.contactsArrayMessage.contacts : [];
    const contacts = rawContacts.slice(0, 20).map((c) => parseVcardContact(c));
    const count = rawContacts.length;
    const summaryText = count === 1 && contacts[0]
      ? (contacts[0].phones[0] ? `👤 ${contacts[0].name} (${contacts[0].phones[0]})` : `👤 ${contacts[0].name}`)
      : (count > 0 ? `👤 ${count} Contacts` : '👤 Contacts');
    return {
      text: summaryText,
      mediaType: 'contact',
      mimetype: null,
      fileName: null,
      thumbDataUrl: null,
      contacts,
      contextInfo: m.contactsArrayMessage.contextInfo || null,
      destinationJid,
    };
  }
  const poll = m.pollCreationMessage || m.pollCreationMessageV2 || m.pollCreationMessageV3;
  if (poll?.name) {
    return {
      text: `[Poll: ${poll.name}]`,
      mediaType: 'poll',
      mimetype: null,
      fileName: null,
      thumbDataUrl: null,
      contextInfo: poll.contextInfo || null,
      destinationJid,
    };
  }
  const interactiveText =
    m.buttonsMessage?.contentText ||
    m.listMessage?.description ||
    m.templateMessage?.hydratedTemplate?.hydratedContentText ||
    m.interactiveMessage?.body?.text ||
    null;
  if (interactiveText) {
    return {
      text: String(interactiveText),
      mediaType: 'text',
      mimetype: null,
      fileName: null,
      thumbDataUrl: null,
      contextInfo: null,
      destinationJid,
    };
  }
  return { text: null, mediaType: null, mimetype: null, fileName: null, thumbDataUrl: null, contextInfo: null, destinationJid };
}

function extractQuotedMeta(contextInfo, chatStore, remoteJid) {
  if (!contextInfo?.quotedMessage) return null;
  const qPreview = extractIncomingPreview({ message: contextInfo.quotedMessage });
  const stanzaId = contextInfo.stanzaId ? String(contextInfo.stanzaId) : null;
  const existing = stanzaId && chatStore ? chatStore.getMessageById(remoteJid, stanzaId) : null;
  const rawParticipant = String(contextInfo.participant || '').trim();
  const resolvedParticipant = rawParticipant && chatStore ? chatStore.resolveAlias(rawParticipant) : rawParticipant;
  const cleanParticipantJid = resolvedParticipant && resolvedParticipant.includes('@')
    ? resolvedParticipant.replace(/:\d+@/, '@')
    : '';
  const participantIsPn = cleanParticipantJid.endsWith('@s.whatsapp.net');
  const participantIsGroup = cleanParticipantJid.endsWith('@g.us');
  const existingPhone = existing?.senderPhone && !String(existing?.senderJid || '').endsWith('@g.us') && !String(existing?.senderJid || '').endsWith('@lid')
    ? existing.senderPhone
    : '';
  const senderPhone = existingPhone || (participantIsPn ? cleanParticipantJid.split('@')[0] : '');
  const senderJid = (existing?.senderJid && !existing.senderJid.endsWith('@g.us') ? existing.senderJid : '')
    || (!participantIsGroup ? cleanParticipantJid : '');
  const contact = senderJid && chatStore?.contacts ? chatStore.contacts.get(senderJid) : null;
  const rawExistingName = existing?.senderName && !String(existing.senderJid || '').endsWith('@g.us')
    ? existing.senderName
    : '';
  const contactName = contact?.name && !contact.name.startsWith('+') ? contact.name : '';
  const thumbDataUrl = qPreview.thumbDataUrl || existing?.thumbDataUrl || null;
  return {
    id: stanzaId,
    senderJid: senderJid || null,
    senderName: rawExistingName || contactName || senderPhone || 'Message',
    senderPhone,
    text: qPreview.text || existing?.text || '[Message]',
    mediaType: qPreview.mediaType || existing?.mediaType || 'text',
    mediaId: existing?.mediaId || null,
    ...(thumbDataUrl ? { thumbDataUrl } : {}),
  };
}

/**
 * Manages a single persistent Baileys WhatsApp Web session with automatic
 * reconnection, QR code generation (terminal + DataURL + PNG), and optional
 * incoming message webhook forwarding.
 */
export class WhatsAppGateway {
  /**
   * @param {object} options
   * @param {string} options.authDir
   * @param {string} [options.waLogLevel='error']
   * @param {string} [options.webhookUrl='']
   * @param {(opts: object) => any} [options.socketFactory]
   * @param {(dir: string) => Promise<any>} [options.authStateFactory]
   * @param {() => Promise<{ version?: [number, number, number], error?: unknown }>} [options.fetchVersionFn]
   * @param {typeof QRCode} [options.qrModule]
   * @param {typeof fetch} [options.fetchFn]
   */
  constructor({
    authDir,
    waLogLevel = 'error',
    webhookUrl = '',
    listsFile = null,
    listsStore = null,
    chatHistoryFile = null,
    chatStore = null,
    socketFactory = makeWASocket,
    authStateFactory = useMultiFileAuthState,
    fetchVersionFn = null,
    qrModule = QRCode,
    fetchFn = globalThis.fetch,
  }) {
    this.authDir = authDir;
    this.waLogLevel = waLogLevel;
    this.webhookUrl = webhookUrl;
    this.listsStore = listsStore || new WhatsAppListsStore(listsFile);
    this.chatStore = chatStore || new ChatStore(chatHistoryFile);
    this.mediaRefsFile = chatHistoryFile ? path.join(path.dirname(chatHistoryFile), 'chat-media-refs.json') : null;
    this.mediaRefs = new Map();
    this._mediaRefsLoaded = false;
    this._mediaRefsSaveTimer = null;
    this.socketFactory = socketFactory;
    this.authStateFactory = authStateFactory;
    this.fetchVersionFn = fetchVersionFn;
    this.qrModule = qrModule;
    this.fetchFn = fetchFn;

    this.sock = null;
    this.status = 'disconnected';
    this.qr = null;
    this.qrDataUrl = null;
    this.qrBuffer = null;
    this.user = null;
    this.lastError = null;
    this.reconnectAttempts = 0;
    this.conflictReconnects = 0;
    this.loggedOutAutoResets = 0;
    this.hadRegisteredSession = false;
    this.lastGroupsSnapshot = [];
    this.lastGroupsFetchedAt = 0;
    this._listGroupsInFlight = null;
    this.reconnectTimer = null;
    this.listSyncTimer = null;
    this._syncingListsPromise = null;
    this._syncingDataPromise = null;
    this._historySyncCooldowns = new Map();
    this._backfillTimer = null;
    this.isSyncingData = false;
    this.stopped = false;
    this._listeners = new Set();

    this.msgRetryCounterCache = new MemoryTtlCache({ ttlMs: 60 * 60 * 1000, maxEntries: 2000 });
    this.groupMetadataCache = new MemoryTtlCache({ ttlMs: 5 * 60 * 1000, maxEntries: 2000 });
    this.sentMessagesCache = new MemoryTtlCache({ ttlMs: 30 * 60 * 1000, maxEntries: 500 });
    this.rawMessagesCache = new MemoryTtlCache({ ttlMs: 2 * 60 * 60 * 1000, maxEntries: 1000 });
    this.numberCheckCache = new MemoryTtlCache({ ttlMs: 10 * 60 * 1000, maxEntries: 2000 });
    this.profilePicCache = new MemoryTtlCache({ ttlMs: 6 * 60 * 60 * 1000, maxEntries: 800 });
    this.profilePicMissCache = new MemoryTtlCache({ ttlMs: 30 * 60 * 1000, maxEntries: 1500 });
    this._avatarInFlight = new Map();
    this._avatarActiveCount = 0;
    this._avatarWaitQueue = [];
    this._mediaDownloadInFlight = new Set();
    this.recentMessages = [];
  }

  _clearQr() {
    this.qr = null;
    this.qrDataUrl = null;
    this.qrBuffer = null;
  }

  _clearReconnectTimer() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  _clearListSyncTimer() {
    if (this.listSyncTimer) {
      clearTimeout(this.listSyncTimer);
      this.listSyncTimer = null;
    }
  }

  subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    this._listeners.add(listener);
    return () => {
      this._listeners.delete(listener);
    };
  }

  _emitUpdate(eventType) {
    if (this._listeners.size === 0) return;
    for (const listener of this._listeners) {
      try {
        listener(eventType, this.getStatus());
      } catch {
        // Ignore subscriber errors.
      }
    }
  }

  async _resolveVersion() {
    const withTimeout = async (fn) => {
      const timeout = new Promise((_, reject) =>
        setTimeout(() => reject(new Error('Version lookup timeout')), 5000)
      );
      const res = await Promise.race([fn(), timeout]);
      return res && !res.error && Array.isArray(res.version) ? res.version : null;
    };

    if (this.fetchVersionFn) {
      try {
        return (await withTimeout(this.fetchVersionFn)) || undefined;
      } catch {
        return undefined;
      }
    }

    // Prefer live WhatsApp Web sw.js revision because Baileys' GitHub Defaults can lag and trigger 405.
    try {
      const waWebVer = await withTimeout(() => fetchLatestWaWebVersion());
      if (waWebVer) {
        return waWebVer;
      }
    } catch {
      // Try Baileys GitHub fallback next.
    }

    try {
      const baileysVer = await withTimeout(() => fetchLatestBaileysVersion());
      if (baileysVer) {
        return baileysVer;
      }
    } catch {
      // Fall back to Baileys' built-in WA Web version when offline or timed out.
    }
    return undefined;
  }

  async start() {
    this.stopped = false;
    this._clearReconnectTimer();
    this._clearListSyncTimer();
    this.status = 'connecting';
    this.lastError = null;

    await this.listsStore.load();
    await this.chatStore.load();
    await this._loadMediaRefs();
    await fs.mkdir(this.authDir, { recursive: true });
    await this._resolveStoredLids();
    const { state, saveCreds } = await this.authStateFactory(this.authDir);
    this.hadRegisteredSession = Boolean(state?.creds?.registered || state?.creds?.account);
    const version = await this._resolveVersion();
    if (this.stopped) return;

    const sock = this.socketFactory({
      auth: state,
      logger: createBaileysLogger(this.waLogLevel),
      browser: Browsers.appropriate('Chrome'),
      ...(version ? { version } : {}),
      markOnlineOnConnect: false,
      syncFullHistory: true,
      shouldSyncHistoryMessage: () => true,
      generateHighQualityLinkPreview: false,
      msgRetryCounterCache: this.msgRetryCounterCache,
      cachedGroupMetadata: async (jid) => this.groupMetadataCache.get(jid),
      getMessage: async (key) => (key?.id ? this.sentMessagesCache.get(key.id) : undefined),
    });

    this.sock = sock;

    sock.ev.on('creds.update', async () => {
      try {
        await saveCreds();
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
    });

    sock.ev.on('groups.upsert', (groups) => {
      if (this.sock !== sock || !Array.isArray(groups)) return;
      this.lastGroupsFetchedAt = 0;
      for (const group of groups) {
        if (group?.id) this.groupMetadataCache.set(group.id, group);
      }
    });

    sock.ev.on('groups.update', (updates) => {
      if (this.sock !== sock || !Array.isArray(updates)) return;
      this.lastGroupsFetchedAt = 0;
      for (const upd of updates) {
        if (upd?.id) this.groupMetadataCache.del(upd.id);
      }
    });

    sock.ev.on('group-participants.update', (update) => {
      if (this.sock !== sock || !update?.id) return;
      this.groupMetadataCache.del(update.id);
    });

    sock.ev.on('labels.edit', (label) => {
      if (this.sock !== sock || !label) return;
      this.listsStore.applyLabelEdit(label);
    });

    sock.ev.on('labels.association', (event) => {
      if (this.sock !== sock || !event) return;
      this.listsStore.applyLabelAssociation(event);
    });

    sock.ev.on('lid-mapping.update', (mapping) => {
      if (this.sock !== sock || !mapping) return;
      if (mapping.lid && mapping.pn) {
        if (this.chatStore.recordLidMapping(mapping.lid, mapping.pn)) {
          this._emitUpdate('chat');
        }
      }
    });

    sock.ev.on('chats.upsert', (chats) => {
      if (this.sock !== sock || !Array.isArray(chats)) return;
      for (const chat of chats) {
        if (!chat?.id) continue;
        const canonical = this.chatStore.resolveAlias(chat.id);
        this.chatStore.upsertChatMeta({
          jid: canonical,
          name: chat.name || chat.subject || null,
          isGroup: canonical.endsWith('@g.us'),
          unreadCount: typeof chat.unreadCount === 'number' ? chat.unreadCount : undefined,
          lastMessageAt: chat.conversationTimestamp ?? null,
        });
      }
      this._emitUpdate('chat');
    });

    sock.ev.on('chats.update', (updates) => {
      if (this.sock !== sock || !Array.isArray(updates)) return;
      let changed = false;
      for (const upd of updates) {
        if (!upd?.id) continue;
        const canonical = this.chatStore.resolveAlias(upd.id);
        const hasMeta =
          Boolean(upd.name || upd.subject) ||
          typeof upd.unreadCount === 'number' ||
          Boolean(upd.conversationTimestamp);
        if (!hasMeta) continue;
        this.chatStore.upsertChatMeta({
          jid: canonical,
          name: upd.name || upd.subject || null,
          isGroup: canonical.endsWith('@g.us'),
          unreadCount: typeof upd.unreadCount === 'number' ? upd.unreadCount : undefined,
          lastMessageAt: upd.conversationTimestamp ?? null,
        });
        changed = true;
      }
      if (changed) this._emitUpdate('chat');
    });

    sock.ev.on('chats.delete', (deletions) => {
      if (this.sock !== sock || !Array.isArray(deletions)) return;
      let changed = false;
      for (const item of deletions) {
        const jid = typeof item === 'string' ? item : item?.id;
        if (jid && this.chatStore.deleteChat(jid)) {
          changed = true;
        }
      }
      if (changed) this._emitUpdate('chat');
    });

    const ingestContacts = (contacts) => {
      if (this.sock !== sock || !Array.isArray(contacts)) return;
      let changed = false;
      for (const c of contacts) {
        if (!c) continue;
        const pnJid = c.phoneNumber?.endsWith('@s.whatsapp.net')
          ? c.phoneNumber
          : (c.id?.endsWith('@s.whatsapp.net') ? c.id : null);
        const lidJid = c.lid?.endsWith('@lid')
          ? c.lid
          : (c.id?.endsWith('@lid') ? c.id : null);
        if (lidJid && pnJid) {
          if (this.chatStore.recordLidMapping(lidJid, pnJid)) changed = true;
        }
        const targetJid = pnJid || lidJid || c.id;
        if (targetJid && c.imgUrl !== undefined) {
          this.profilePicCache.del(targetJid);
          this.profilePicMissCache.del(targetJid);
        }
        const displayName = c.name || c.verifiedName || c.notify || null;
        if (targetJid && !targetJid.endsWith('@g.us')) {
          this.chatStore.upsertContact({
            jid: targetJid,
            name: displayName,
            phone: pnJid ? pnJid.split('@')[0].split(':')[0] : null,
          });
        }
        if (targetJid && displayName) {
          const updatedChat = this.chatStore.upsertChatMeta({
            jid: targetJid,
            name: displayName,
            isGroup: targetJid.endsWith('@g.us'),
            createIfMissing: false,
          });
          if (updatedChat) changed = true;
        }
      }
      if (changed) this._emitUpdate('chat');
    };

    sock.ev.on('contacts.upsert', ingestContacts);
    sock.ev.on('contacts.update', ingestContacts);

    sock.ev.on('messaging-history.set', (history) => {
      if (this.sock !== sock || !history) return;
      if (Array.isArray(history.lidPnMappings)) {
        for (const mapping of history.lidPnMappings) {
          if (mapping?.lid && mapping?.pn) {
            this.chatStore.recordLidMapping(mapping.lid, mapping.pn);
          }
        }
      }
      if (Array.isArray(history.contacts)) {
        ingestContacts(history.contacts);
      }
      let chatsCount = 0;
      if (Array.isArray(history.chats)) {
        for (const chat of history.chats) {
          if (!chat?.id) continue;
          const canonical = this.chatStore.resolveAlias(chat.id);
          this.chatStore.upsertChatMeta({
            jid: canonical,
            name: chat.name || chat.subject || null,
            isGroup: canonical.endsWith('@g.us'),
            unreadCount: typeof chat.unreadCount === 'number' ? chat.unreadCount : undefined,
            lastMessageAt: chat.conversationTimestamp ?? null,
          });
          chatsCount += 1;
        }
      }
      let messagesCount = 0;
      const historyMediaToDownload = [];
      if (Array.isArray(history.messages)) {
        for (const msg of history.messages) {
          const added = this._ingestWaMessageSync(msg, { historyMediaToDownload });
          if (added) messagesCount += 1;
        }
      }
      this.chatStore.recordHistorySync({
        chatsCount,
        messagesCount,
        progress: typeof history.progress === 'number' ? history.progress : null,
      });
      this._emitUpdate('chat');
      if (messagesCount > 0 && this.chatStore.getLidJids().length > 0 && !this._lidResolveTimer) {
        this._lidResolveTimer = setTimeout(() => {
          this._lidResolveTimer = null;
          if (!this.stopped) {
            void this._resolveStoredLids().catch(() => {});
          }
        }, 800);
        this._lidResolveTimer.unref?.();
      }
      if (historyMediaToDownload.length > 0) {
        const typePriority = { image: 3, video: 3, document: 2, audio: 1, sticker: 0 };
        historyMediaToDownload.sort((a, b) => {
          const pa = typePriority[a.mediaType] ?? 0;
          const pb = typePriority[b.mediaType] ?? 0;
          if (pb !== pa) return pb - pa;
          return (b.timestamp || 0) - (a.timestamp || 0);
        });
        void this._downloadHistoryMediaBatch(historyMediaToDownload.slice(0, 80));
      }
    });

    sock.ev.on('connection.update', async (update) => {
      // Ignore stale events from an older replaced socket instance.
      if (this.sock !== sock) return;
      await this._handleConnectionUpdate(update);
    });

    sock.ev.on('messages.upsert', async (event) => {
      if (this.sock !== sock) return;
      await this._handleMessagesUpsert(event);
    });

    sock.ev.on('messages.update', async (updates) => {
      if (this.sock !== sock || !Array.isArray(updates)) return;
      let changed = false;
      for (const item of updates) {
        if (!item?.key || !item?.update?.message) continue;
        const synthetic = {
          key: item.key,
          message: item.update.message,
          messageTimestamp: item.update.messageTimestamp,
          pushName: item.update.pushName,
        };
        const res = await this._ingestWaMessageAsync(synthetic, { isLiveNotify: false, allowUpdate: true });
        if (res) changed = true;
      }
      if (changed) this._emitUpdate('chat');
    });

    sock.ev.on('messages.reaction', (reactions) => {
      if (this.sock !== sock || !Array.isArray(reactions)) return;
      for (const item of reactions) {
        const jid = item?.key?.remoteJid;
        const msgId = item?.key?.id;
        if (!jid || !msgId) continue;
        const senderJid = item?.reaction?.key?.participant || item?.reaction?.key?.remoteJid || (item?.reaction?.key?.fromMe ? 'me' : 'member');
        this.chatStore.recordReaction({
          jid,
          messageId: msgId,
          emoji: item?.reaction?.text || '',
          senderJid,
        });
      }
      this._emitUpdate('chat');
    });
  }

  async _handleConnectionUpdate(update) {
    const { connection, lastDisconnect, qr } = update || {};

    if (qr) {
      this.status = 'qr';
      this.user = null;
      this.qr = qr;
      try {
        const [dataUrl, buffer] = await Promise.all([
          this.qrModule.toDataURL(qr),
          this.qrModule.toBuffer(qr),
        ]);
        this.qrDataUrl = dataUrl;
        this.qrBuffer = buffer;
      } catch (err) {
        this.lastError = err instanceof Error ? err.message : String(err);
      }
      this._emitUpdate('qr');
    }

    if (connection === 'open') {
      this.status = 'connected';
      this._clearQr();
      this.reconnectAttempts = 0;
      this.conflictReconnects = 0;
      this.loggedOutAutoResets = 0;
      this.hadRegisteredSession = true;
      this.lastError = null;
      this.user = this.sock?.user
        ? { id: this.sock.user.id, name: this.sock.user.name || null }
        : null;
      console.log(`[WhatsApp] Connected as ${this.user?.id || 'unknown'}`);
      await this._resolveStoredLids().catch(() => {});
      this._emitUpdate('connected');
      if (!this.listsStore.isSyncedOnce() && typeof this.sock?.resyncAppState === 'function') {
        this._clearListSyncTimer();
        this.listSyncTimer = setTimeout(() => {
          this.listSyncTimer = null;
          if (!this.stopped && this.isConnected() && !this.listsStore.isSyncedOnce()) {
            this.syncLists({ forceSnapshot: true }).catch(() => {});
          }
        }, 3000);
        this.listSyncTimer.unref?.();
      }
      if (this._backfillTimer) clearTimeout(this._backfillTimer);
      this._backfillTimer = setTimeout(() => {
        this._backfillTimer = null;
        if (!this.stopped && this.isConnected()) {
          void this._backfillSparseChats({ maxChats: 25, maxLocalMessages: 25, count: 60, concurrency: 4 });
        }
      }, 1500);
      this._backfillTimer.unref?.();
    } else if (connection === 'close') {
      if (this._backfillTimer) {
        clearTimeout(this._backfillTimer);
        this._backfillTimer = null;
      }
      this._clearListSyncTimer();
      this._clearQr();
      this.user = null;
      const err = lastDisconnect?.error;
      const statusCode = err?.output?.statusCode;
      this.lastError = err?.message || (statusCode ? `Disconnect code ${statusCode}` : 'Connection closed');

      if (statusCode === DisconnectReason.loggedOut) {
        this.status = 'logged_out';
        this._emitUpdate('logged_out');
        if (!this.stopped && this.hadRegisteredSession && this.loggedOutAutoResets < 1) {
          this.loggedOutAutoResets += 1;
          console.warn('[WhatsApp] Previous session was logged out. Clearing auth_info to generate a fresh QR...');
          this.sock = null;
          await this._forgetAccount();
          await fs.rm(this.authDir, { recursive: true, force: true }).catch(() => {});
          this._scheduleReconnect(1500);
          return;
        }
        console.warn('[WhatsApp] Session logged out. Open Connection in the dashboard and click "Unlink / new QR".');
        return;
      }

      const isConflict = statusCode === DisconnectReason.connectionReplaced || /conflict|replaced/i.test(this.lastError || '');
      if (isConflict) {
        this.conflictReconnects += 1;
        this.lastError = 'Session conflict (another gateway instance is active). Close older gateway and reconnect.';
        this.status = 'disconnected';
        this._emitUpdate('disconnected');
        if (!this.stopped && this.conflictReconnects <= 3) {
          const conflictDelayMs = Math.min(60000, 15000 * this.conflictReconnects);
          console.warn(`[WhatsApp] Connection replaced (conflict #${this.conflictReconnects}). Retrying in ${conflictDelayMs}ms — stop any duplicate gateway instance.`);
          this._scheduleReconnect(conflictDelayMs);
        } else {
          console.error('[WhatsApp] Repeated session conflict detected; paused auto-reconnect to avoid ping-pong loop.');
        }
        return;
      }

      this.status = 'disconnected';
      this._emitUpdate('disconnected');
      if (!this.stopped) {
        this._scheduleReconnect();
      }
    }
  }

  /** Try again later when `start()` itself failed. */
  retryStart(err) {
    if (this.stopped) return;
    this.status = 'disconnected';
    this.lastError = err.message;
    this._scheduleReconnect();
  }

  _scheduleReconnect(overrideDelayMs = null) {
    this._clearReconnectTimer();
    const delayMs = overrideDelayMs ?? Math.min(30000, 2000 * 2 ** Math.min(this.reconnectAttempts, 4));
    this.reconnectAttempts += 1;
    console.warn(`[WhatsApp] Connection closed (${this.lastError || 'unknown'}). Reconnecting in ${delayMs}ms...`);
    this.reconnectTimer = setTimeout(() => {
      if (!this.stopped) {
        this.start().catch((err) => {
          this.lastError = err instanceof Error ? err.message : String(err);
          if (!this.stopped) this._scheduleReconnect();
        });
      }
    }, delayMs);
    this.reconnectTimer.unref?.();
  }

  async _lookupReverseLidInAuthDir(lidJid) {
    if (!this.authDir || !lidJid || !lidJid.endsWith('@lid')) return null;
    const digits = lidJid.split('@')[0].split(':')[0].replace(/\D/g, '');
    if (!digits) return null;
    const revPath = path.join(this.authDir, `lid-mapping-${digits}_reverse.json`);
    try {
      const raw = await fs.readFile(revPath, 'utf8');
      const parsed = JSON.parse(raw);
      const pnDigits = String(parsed || '').replace(/\D/g, '');
      if (pnDigits.length >= 8 && pnDigits.length <= 15) {
        return `${pnDigits}@s.whatsapp.net`;
      }
    } catch {
      // Reverse mapping file not present yet
    }
    return null;
  }

  async _resolveStoredLids() {
    const lids = this.chatStore.getLidJids();
    let resolvedCount = 0;
    for (const lidJid of lids) {
      const resolved = await this._resolveCanonicalJid(lidJid);
      if (resolved && resolved !== lidJid) {
        resolvedCount += 1;
      }
    }
    if (resolvedCount > 0) {
      await this.chatStore.flush();
    }
    return resolvedCount;
  }

  _isWrongSelfMapping(lidJid, pnJid) {
    const myPhone = this.sock?.user?.id ? this.sock.user.id.split(':')[0].split('@')[0] : (this.user?.id ? this.user.id.split(':')[0].split('@')[0] : null);
    const myLid = this.sock?.user?.lid ? this.sock.user.lid.split(':')[0].split('@')[0] : null;
    const pnDigits = String(pnJid || '').split(':')[0].split('@')[0];
    const lidDigits = String(lidJid || '').split(':')[0].split('@')[0];
    if (myPhone && pnDigits === myPhone && myLid && lidDigits !== myLid) {
      return true;
    }
    return false;
  }

  async _resolveCanonicalJid(rawJid, altJid = null, { fromMe = false } = {}) {
    if (!rawJid || typeof rawJid !== 'string') return '';
    if (rawJid.endsWith('@lid')) {
      // IMPORTANT: When fromMe === true on a DM, Baileys v7 sets remoteJidAlt to senderAlt (OUR OWN phone), NOT the recipient!
      if (!fromMe && altJid && typeof altJid === 'string' && altJid.endsWith('@s.whatsapp.net') && !this._isWrongSelfMapping(rawJid, altJid)) {
        this.chatStore.recordLidMapping(rawJid, altJid);
        return altJid;
      }
      const mapped = this.chatStore.resolveAlias(rawJid);
      if (mapped && mapped !== rawJid) return mapped;
      const lidMapper = this.sock?.signalRepository?.lidMapping;
      if (lidMapper && typeof lidMapper.getPNForLID === 'function') {
        try {
          const pn = await lidMapper.getPNForLID(rawJid);
          if (pn && typeof pn === 'string') {
            const cleanPn = pn.includes('@')
              ? `${pn.split('@')[0].split(':')[0]}@s.whatsapp.net`
              : `${pn.split(':')[0]}@s.whatsapp.net`;
            if (!this._isWrongSelfMapping(rawJid, cleanPn)) {
              this.chatStore.recordLidMapping(rawJid, cleanPn);
              return cleanPn;
            }
          }
        } catch {
          // Fall through to authDir lookup
        }
      }
      const filePn = await this._lookupReverseLidInAuthDir(rawJid);
      if (filePn && !this._isWrongSelfMapping(rawJid, filePn)) {
        this.chatStore.recordLidMapping(rawJid, filePn);
        return filePn;
      }
    }
    return this.chatStore.resolveAlias(rawJid);
  }

  async _loadMediaRefs() {
    if (this._mediaRefsLoaded) return;
    this._mediaRefsLoaded = true;
    if (!this.mediaRefsFile) return;
    try {
      const raw = await fs.readFile(this.mediaRefsFile, 'utf8');
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed?.refs)) {
        for (const item of parsed.refs.slice(-500)) {
          if (item?.cacheKey && item?.rawMsg?.key?.id && item?.rawMsg?.message) {
            this.mediaRefs.set(item.cacheKey, item.rawMsg);
            this.rawMessagesCache.set(item.cacheKey, item.rawMsg);
          }
        }
      }
    } catch {
      // No persisted media refs yet
    }
  }

  _scheduleMediaRefsSave() {
    if (!this.mediaRefsFile || this._mediaRefsSaveTimer) return;
    this._mediaRefsSaveTimer = setTimeout(() => {
      this._mediaRefsSaveTimer = null;
      void this._flushMediaRefs();
    }, 5000);
    this._mediaRefsSaveTimer.unref?.();
  }

  async _flushMediaRefs() {
    if (this._mediaRefsSaveTimer) {
      clearTimeout(this._mediaRefsSaveTimer);
      this._mediaRefsSaveTimer = null;
    }
    if (!this.mediaRefsFile) return;
    try {
      const refs = Array.from(this.mediaRefs.entries())
        .slice(-500)
        .map(([cacheKey, rawMsg]) => ({ cacheKey, rawMsg }));
      await atomicWriteJson(this.mediaRefsFile, { refs });
    } catch {
      // Best-effort persistence only
    }
  }

  _rememberMediaRef(canonicalJid, msg, mediaType) {
    if (!msg?.key?.id) return;
    if (!['image', 'video', 'document', 'audio', 'sticker'].includes(mediaType)) return;
    const unwrapped = unwrapMessagePayload(msg.message);
    const m = unwrapped.content;
    if (!m || typeof m !== 'object') return;
    const mediaField =
      (m.imageMessage && 'imageMessage') ||
      (m.videoMessage && 'videoMessage') ||
      (m.ptvMessage && 'ptvMessage') ||
      (m.documentMessage && 'documentMessage') ||
      (m.audioMessage && 'audioMessage') ||
      (m.stickerMessage && 'stickerMessage') ||
      null;
    if (!mediaField || !m[mediaField]?.url && !m[mediaField]?.directPath) return;

    const slimMedia = { ...m[mediaField] };
    delete slimMedia.jpegThumbnail;
    delete slimMedia.scansSidecar;
    const slimMsg = {
      key: { ...msg.key },
      message: { [mediaField]: slimMedia },
    };
    const cacheKey = `${canonicalJid}:${msg.key.id}`;
    if (this.mediaRefs.has(cacheKey)) this.mediaRefs.delete(cacheKey);
    this.mediaRefs.set(cacheKey, slimMsg);
    while (this.mediaRefs.size > 500) {
      const oldest = this.mediaRefs.keys().next().value;
      this.mediaRefs.delete(oldest);
    }
    this._scheduleMediaRefsSave();
  }

  _forgetMediaRef(canonicalJid, msgId, storedRawRemoteJid = null) {
    let removed = false;
    if (this.mediaRefs.delete(`${canonicalJid}:${msgId}`)) removed = true;
    if (storedRawRemoteJid && this.mediaRefs.delete(`${storedRawRemoteJid}:${msgId}`)) removed = true;
    if (removed) this._scheduleMediaRefsSave();
  }

  _recordIngestedMessage({ msg, canonicalJid, rawRemoteJid, senderJid, preview, incrementUnread = false, allowUpdate = false }) {
    if (msg.key?.id) {
      this.rawMessagesCache.set(`${canonicalJid}:${msg.key.id}`, msg);
      this._rememberMediaRef(canonicalJid, msg, preview.mediaType);
    }
    const rawSender = senderJid ? String(senderJid).trim() : canonicalJid;
    const resolvedSender = rawSender ? this.chatStore.resolveAlias(rawSender.replace(/:\d+@/, '@')) : canonicalJid;
    const contactName = !resolvedSender.endsWith('@g.us')
      ? this.chatStore.contacts.get(resolvedSender)?.name || null
      : null;
    const quoted = extractQuotedMeta(preview.contextInfo, this.chatStore, canonicalJid);
    const forwarded = Boolean(preview.contextInfo?.isForwarded || (preview.contextInfo?.forwardingScore || 0) > 0);
    const ts = parseTimestampMsOrNull(msg.messageTimestamp) ?? Date.now();
    return this.chatStore.recordMessage({
      jid: canonicalJid,
      rawRemoteJid: rawRemoteJid !== canonicalJid ? rawRemoteJid : null,
      id: msg.key?.id || null,
      fromMe: Boolean(msg.key?.fromMe),
      senderJid: resolvedSender || canonicalJid,
      senderName: msg.pushName || (contactName && !contactName.startsWith('+') ? contactName : null),
      text: preview.text,
      mediaType: preview.mediaType,
      thumbDataUrl: preview.thumbDataUrl,
      mimetype: preview.mimetype,
      fileName: preview.fileName,
      quoted,
      forwarded,
      contacts: preview.contacts || null,
      location: preview.location || null,
      timestamp: ts,
      incrementUnread,
      allowUpdate,
    });
  }

  _ingestWaMessageSync(msg, { historyMediaToDownload = null } = {}) {
    if (!msg?.key?.remoteJid) return null;
    const preview = extractIncomingPreview(msg);
    if (!preview.text) return null;
    const rawRemoteJid = preview.destinationJid || msg.key.remoteJid;
    if (!rawRemoteJid || rawRemoteJid === 'status@broadcast') return null;

    const fromMe = Boolean(msg.key.fromMe);
    // IMPORTANT: In Baileys v7, key.remoteJidAlt is senderAlt (OUR OWN phone) when fromMe === true!
    const safeAltJid = !fromMe && msg.key.remoteJidAlt?.endsWith('@s.whatsapp.net')
      ? msg.key.remoteJidAlt
      : null;
    if (rawRemoteJid.endsWith('@lid') && safeAltJid && !this._isWrongSelfMapping(rawRemoteJid, safeAltJid)) {
      this.chatStore.recordLidMapping(rawRemoteJid, safeAltJid);
    }
    const canonicalJid =
      (rawRemoteJid.endsWith('@lid') && safeAltJid && !this._isWrongSelfMapping(rawRemoteJid, safeAltJid))
        ? safeAltJid
        : this.chatStore.resolveAlias(rawRemoteJid);

    const rawParticipant = msg.key.participantAlt || msg.key.participant || msg.participant || canonicalJid;
    const resolvedSenderJid = rawParticipant ? this.chatStore.resolveAlias(String(rawParticipant).replace(/:\d+@/, '@')) : canonicalJid;

    const recorded = this._recordIngestedMessage({
      msg,
      canonicalJid,
      rawRemoteJid,
      senderJid: resolvedSenderJid,
      preview,
      incrementUnread: false,
    });
    if (
      historyMediaToDownload &&
      recorded &&
      !recorded.mediaId &&
      msg.key.id &&
      ['image', 'video', 'document', 'audio', 'sticker'].includes(preview.mediaType)
    ) {
      historyMediaToDownload.push({
        jid: canonicalJid,
        rawMsg: msg,
        mediaType: preview.mediaType,
        mimetype: preview.mimetype,
        fileName: preview.fileName,
        thumbDataUrl: preview.thumbDataUrl,
        timestamp: recorded.timestamp || parseTimestampMsOrNull(msg.messageTimestamp) || Date.now(),
      });
    }
    return { recorded, canonicalJid, preview };
  }

  async _ingestWaMessageAsync(msg, { isLiveNotify = false, allowUpdate = false } = {}) {
    if (!msg?.key) return null;
    const preview = extractIncomingPreview(msg);
    if (!preview.text) {
      return null;
    }

    const rawRemoteJid = preview.destinationJid || msg.key.remoteJid || '';
    if (!rawRemoteJid || rawRemoteJid === 'status@broadcast') return null;

    const fromMe = Boolean(msg.key.fromMe);
    const canonicalJid = await this._resolveCanonicalJid(
      rawRemoteJid,
      !fromMe ? (msg.key.remoteJidAlt || null) : null,
      { fromMe },
    );
    if (!canonicalJid || canonicalJid === 'status@broadcast') return null;

    const rawSenderJid = msg.key.participantAlt || msg.key.participant || msg.participant || canonicalJid;
    const senderJid = rawSenderJid.endsWith('@lid')
      ? await this._resolveCanonicalJid(rawSenderJid, msg.key.participantAlt || null, { fromMe: false })
      : rawSenderJid;

    const recorded = this._recordIngestedMessage({
      msg,
      canonicalJid,
      rawRemoteJid,
      senderJid,
      preview,
      incrementUnread: !fromMe && isLiveNotify,
      allowUpdate,
    });
    this._emitUpdate('chat');

    const isDownloadable = ['image', 'video', 'document', 'audio', 'sticker'].includes(preview.mediaType);
    if (isDownloadable && this.sock && msg.key.id) {
      void this._downloadAndAttachMedia(canonicalJid, msg, {
        mediaType: preview.mediaType,
        mimetype: preview.mimetype,
        fileName: preview.fileName,
        thumbDataUrl: preview.thumbDataUrl,
      });
    }
    return { recorded, canonicalJid, preview, fromMe };
  }

  async _downloadAndAttachMedia(canonicalJid, rawMsg, { mediaType, mimetype, fileName, thumbDataUrl = null } = {}) {
    const msgId = rawMsg?.key?.id;
    if (!msgId || !this.sock) return null;
    const lockKey = `${canonicalJid}:${msgId}`;
    if (this._mediaDownloadInFlight.has(lockKey)) return null;
    this._mediaDownloadInFlight.add(lockKey);
    try {
      const existing = this.chatStore.getMessageById(canonicalJid, msgId);
      if (existing?.mediaId) {
        this._forgetMediaRef(canonicalJid, msgId, existing.rawRemoteJid);
        return existing;
      }

      // Ensure downloadMediaMessage receives the unwrapped inner media if wrapped in deviceSentMessage/associatedChildMessage
      const unwrapped = unwrapMessagePayload(rawMsg.message);
      const targetMsg = unwrapped.content && unwrapped.content !== rawMsg.message
        ? { ...rawMsg, message: unwrapped.content }
        : rawMsg;

      let buf = null;
      let lastErr = null;
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          buf = await downloadMediaMessage(
            targetMsg,
            'buffer',
            {},
            {
              logger: createBaileysLogger(this.waLogLevel),
              reuploadRequest: (m) => this.sock?.updateMediaMessage?.(m),
            },
          );
          if (Buffer.isBuffer(buf) && buf.length > 0) break;
        } catch (err) {
          lastErr = err;
          if (attempt === 0 && !this.stopped) {
            await new Promise((r) => setTimeout(r, 1000));
          }
        }
      }
      if (!Buffer.isBuffer(buf) || buf.length === 0) {
        if (lastErr) {
          console.warn(`[Media] Failed to download ${mediaType || 'media'} (${msgId}): ${lastErr?.message || lastErr}`);
        }
        return null;
      }
      const savedMedia = await this.chatStore.saveMediaBuffer({
        buffer: buf,
        mimetype: mimetype || 'application/octet-stream',
        fileName: fileName || `${mediaType || 'file'}.bin`,
        mediaType: mediaType || 'document',
      });
      if (!savedMedia?.id) return null;
      const updated = this.chatStore.updateMessageMedia(canonicalJid, msgId, {
        mediaId: savedMedia.id,
        mimetype: savedMedia.mimetype,
        sizeBytes: savedMedia.sizeBytes,
        fileName: savedMedia.fileName,
        thumbDataUrl,
      });
      this._forgetMediaRef(canonicalJid, msgId, existing?.rawRemoteJid);
      this._emitUpdate('chat');
      return updated;
    } catch (err) {
      console.warn(`[Media] Failed to download ${mediaType || 'media'} (${msgId}): ${err?.message || err}`);
      return null;
    } finally {
      this._mediaDownloadInFlight.delete(lockKey);
    }
  }

  async _downloadHistoryMediaBatch(items) {
    let idx = 0;
    const worker = async () => {
      while (idx < items.length && !this.stopped && this.isConnected()) {
        const item = items[idx];
        idx += 1;
        await this._downloadAndAttachMedia(item.jid, item.rawMsg, item);
        await new Promise((r) => setTimeout(r, 60));
      }
    };
    await Promise.all([worker(), worker()]);
  }

  async downloadChatMedia(jid, messageId) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const canonicalJid = await this._resolveCanonicalJid(jid);
    const stored = this.chatStore.getMessageById(canonicalJid, messageId);
    if (!stored) {
      throw new Error('Message not found in chat history.');
    }
    if (stored.mediaId) {
      return { downloaded: true, alreadyCached: true, message: stored };
    }
    const rawMsg =
      this.rawMessagesCache.get(`${canonicalJid}:${messageId}`) ||
      this.mediaRefs.get(`${canonicalJid}:${messageId}`) ||
      (stored.rawRemoteJid ? (this.rawMessagesCache.get(`${stored.rawRemoteJid}:${messageId}`) || this.mediaRefs.get(`${stored.rawRemoteJid}:${messageId}`)) : null);
    if (!rawMsg) {
      return {
        downloaded: false,
        unavailable: true,
        message: stored,
        info: 'This media is no longer stored.',
      };
    }
    const updated = await this._downloadAndAttachMedia(canonicalJid, rawMsg, {
      mediaType: stored.mediaType,
      mimetype: stored.mimetype,
      fileName: stored.fileName,
      thumbDataUrl: stored.thumbDataUrl,
    });
    if (!updated?.mediaId) {
      return {
        downloaded: false,
        message: stored,
        info: 'Could not download this media from WhatsApp (too old or larger than 35 MB).',
      };
    }
    return { downloaded: true, message: updated };
  }

  async _handleMessagesUpsert(event) {
    if (event?.type !== 'notify' && event?.type !== 'append') return;
    const isLiveNotify = event?.type === 'notify';
    const messages = Array.isArray(event.messages) ? event.messages : [];
    for (const msg of messages) {
      const res = await this._ingestWaMessageAsync(msg, { isLiveNotify });
      if (!res) continue;

      const { canonicalJid, preview, fromMe } = res;
      if (fromMe || !isLiveNotify) {
        continue;
      }

      const entry = {
        id: msg.key.id || null,
        from: canonicalJid,
        fromPhone: canonicalJid.split('@')[0],
        isGroup: canonicalJid.endsWith('@g.us'),
        pushName: msg.pushName || null,
        text: preview.text,
        mediaType: preview.mediaType,
        timestamp: parseTimestampMsOrNull(msg.messageTimestamp),
        receivedAt: new Date().toISOString(),
      };
      this.recentMessages.unshift(entry);
      if (this.recentMessages.length > 100) {
        this.recentMessages.length = 100;
      }
      this._emitUpdate('inbox');

      if (!this.webhookUrl || !this.fetchFn) continue;
      try {
        await this.fetchFn(this.webhookUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            event: 'message.received',
            from: entry.from,
            pushName: entry.pushName,
            text: entry.text,
            mediaType: entry.mediaType,
            messageId: entry.id,
            timestamp: entry.timestamp,
          }),
          signal: AbortSignal.timeout(5000),
        });
      } catch {
        // Webhook failure must never interrupt gateway operations.
      }
    }
  }

  getInbox(limit = 30) {
    const safeLimit = Math.min(100, Math.max(1, Number(limit) || 30));
    return this.recentMessages.slice(0, safeLimit);
  }

  isConnected() {
    return this.status === 'connected' && Boolean(this.sock);
  }

  async waitForConnected(timeoutMs = 5000) {
    if (this.isConnected()) return true;
    if (this.stopped || !this.hadRegisteredSession || this.status === 'logged_out' || this.status === 'qr') {
      return false;
    }
    const deadline = Date.now() + Math.max(0, Number(timeoutMs) || 0);
    while (Date.now() < deadline && !this.stopped) {
      if (this.isConnected()) return true;
      if (this.status === 'logged_out' || this.status === 'qr') return false;
      await new Promise((resolve) => setTimeout(resolve, 150));
    }
    return this.isConnected();
  }

  getStatus() {
    return {
      status: this.status,
      connected: this.isConnected(),
      user: this.user,
      hasQr: Boolean(this.qr),
      lastError: this.lastError,
    };
  }

  getQr() {
    return {
      status: this.status,
      qr: this.qr,
      qrDataUrl: this.qrDataUrl,
      qrBuffer: this.qrBuffer,
    };
  }

  async requestPairingCode(phoneDigits) {
    if (this.isConnected()) {
      throw new Error('WhatsApp is already connected.');
    }
    if (!this.sock) {
      throw new Error('WhatsApp socket is not ready yet. Wait a few seconds and try again.');
    }
    if (this.sock.authState?.creds?.registered) {
      throw new Error('Session already has credentials. Click "Logout Session" first to pair a new number.');
    }
    const cleanPhone = String(phoneDigits || '').replace(/\D/g, '');
    if (cleanPhone.length < 8 || cleanPhone.length > 15) {
      throw new Error('Invalid phone number for pairing code.');
    }
    const code = await this.sock.requestPairingCode(cleanPhone);
    const formattedCode = code && code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
    return { code, formattedCode };
  }

  async sendContent(jid, content, { replyToMessageId = null, forwarded = false } = {}) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const targetJid = (await this._resolveCanonicalJid(jid)) || jid;
    const sendOptions = {};
    let quotedMeta = null;
    if (replyToMessageId) {
      const rawQuoted =
        this.rawMessagesCache.get(`${targetJid}:${replyToMessageId}`) ||
        this.rawMessagesCache.get(`${jid}:${replyToMessageId}`);
      if (rawQuoted) {
        sendOptions.quoted = rawQuoted;
      }
      const storedQuoted = this.chatStore.getMessageById(targetJid, replyToMessageId);
      if (storedQuoted) {
        quotedMeta = {
          id: storedQuoted.id,
          senderName: storedQuoted.senderName,
          senderPhone: storedQuoted.senderPhone,
          text: storedQuoted.text,
          mediaType: storedQuoted.mediaType,
          mediaId: storedQuoted.mediaId || null,
        };
      }
    }

    const result = Object.keys(sendOptions).length > 0
      ? await this.sock.sendMessage(targetJid, content, sendOptions)
      : await this.sock.sendMessage(targetJid, content);

    if (result?.key?.id && result?.message) {
      this.sentMessagesCache.set(result.key.id, result.message);
      this.rawMessagesCache.set(`${targetJid}:${result.key.id}`, result);
    }
    const preview = extractOutgoingPreview(content);
    let savedMedia = null;
    if (preview.buffer && preview.mediaType !== 'text') {
      savedMedia = await this.chatStore.saveMediaBuffer({
        buffer: preview.buffer,
        mimetype: preview.mimetype || 'application/octet-stream',
        fileName: preview.fileName || 'file',
        mediaType: preview.mediaType,
      }).catch(() => null);
    }
    this.chatStore.recordMessage({
      jid: targetJid,
      id: result?.key?.id || null,
      fromMe: true,
      text: preview.text,
      mediaType: preview.mediaType,
      mediaId: savedMedia?.id || null,
      mimetype: savedMedia?.mimetype || preview.mimetype || null,
      sizeBytes: savedMedia?.sizeBytes ?? null,
      fileName: savedMedia?.fileName || preview.fileName || null,
      quoted: quotedMeta,
      forwarded: Boolean(forwarded),
      timestamp: Date.now(),
      incrementUnread: false,
    });
    this._emitUpdate('chat');
    return { messageId: result?.key?.id ?? null };
  }

  async sendText(jid, text, options = {}) {
    return this.sendContent(jid, { text }, options);
  }

  async sendReaction(jid, messageId, emoji = '') {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const targetJid = (await this._resolveCanonicalJid(jid)) || jid;
    const rawMsg =
      this.rawMessagesCache.get(`${targetJid}:${messageId}`) ||
      this.rawMessagesCache.get(`${jid}:${messageId}`);
    const storedMsg = this.chatStore.getMessageById(targetJid, messageId);
    const key = rawMsg?.key || {
      remoteJid: targetJid,
      id: messageId,
      fromMe: Boolean(storedMsg?.fromMe),
      ...(targetJid.endsWith('@g.us') && storedMsg?.senderJid && !storedMsg.fromMe ? { participant: storedMsg.senderJid } : {}),
    };
    await this.sock.sendMessage(targetJid, { react: { text: String(emoji || ''), key } });
    const updated = this.chatStore.recordReaction({
      jid: targetJid,
      messageId,
      emoji: String(emoji || ''),
      senderJid: this.user?.id || 'me',
    });
    this._emitUpdate('chat');
    return updated;
  }

  async forwardChatMessage({ fromJid, messageId, toJids }) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const orig = this.chatStore.getMessageById(fromJid, messageId);
    if (!orig) {
      throw new Error('Original message not found in chat history.');
    }
    let mediaData = null;
    if (orig.mediaId) {
      mediaData = await this.chatStore.readMediaBuffer(orig.mediaId);
    }

    const results = [];
    for (const targetJid of toJids) {
      let content;
      if (mediaData && mediaData.buffer) {
        const caption = orig.text && !orig.text.startsWith('[') ? orig.text : '';
        if (orig.mediaType === 'image') {
          content = { image: mediaData.buffer, mimetype: mediaData.mimetype, caption };
        } else if (orig.mediaType === 'video') {
          content = { video: mediaData.buffer, mimetype: mediaData.mimetype, caption };
        } else if (orig.mediaType === 'audio') {
          content = { audio: mediaData.buffer, mimetype: mediaData.mimetype, ptt: orig.text === '[Voice Note]' };
        } else {
          content = {
            document: mediaData.buffer,
            mimetype: mediaData.mimetype,
            fileName: orig.fileName || mediaData.fileName || 'file',
            caption,
          };
        }
      } else if (orig.mediaType === 'contact' && Array.isArray(orig.contacts) && orig.contacts.length > 0) {
        const cards = orig.contacts.map((c) => {
          const safeName = String(c?.name || 'Contact').replace(/[\r\n]+/g, ' ').trim() || 'Contact';
          const telLines = (Array.isArray(c?.phones) ? c.phones : [])
            .map((p) => {
              const clean = String(p || '').replace(/[^\d+]/g, '');
              const digits = clean.replace(/\D/g, '');
              return clean
                ? `TEL;type=CELL;type=VOICE${digits ? `;waid=${digits}` : ''}:${clean}`
                : '';
            })
            .filter(Boolean);
          return {
            displayName: safeName,
            vcard: ['BEGIN:VCARD', 'VERSION:3.0', `FN:${safeName}`, ...telLines, 'END:VCARD'].join('\n'),
          };
        });
        content = {
          contacts: {
            displayName: cards.length === 1 ? cards[0].displayName : `${cards.length} Contacts`,
            contacts: cards,
          },
        };
      } else if (orig.mediaType === 'location' && orig.location) {
        content = {
          location: {
            degreesLatitude: orig.location.lat,
            degreesLongitude: orig.location.lng,
            ...(orig.location.name ? { name: orig.location.name } : {}),
            ...(orig.location.address ? { address: orig.location.address } : {}),
          },
        };
      } else {
        content = { text: orig.text || '' };
      }
      const sent = await this.sendContent(targetJid, content, { forwarded: true });
      results.push({ jid: targetJid, messageId: sent.messageId });
    }
    return results;
  }

  async getChatMedia(mediaId) {
    return this.chatStore.readMediaBuffer(mediaId);
  }

  async _acquireAvatarSlot() {
    if (this._avatarActiveCount < 4) {
      this._avatarActiveCount += 1;
      return;
    }
    await new Promise((resolve) => this._avatarWaitQueue.push(resolve));
    this._avatarActiveCount += 1;
  }

  _releaseAvatarSlot() {
    this._avatarActiveCount = Math.max(0, this._avatarActiveCount - 1);
    const next = this._avatarWaitQueue.shift();
    if (next) next();
  }

  async getProfilePicture(jid) {
    if (!jid || typeof jid !== 'string' || !this.isConnected()) return null;
    if (typeof this.sock?.profilePictureUrl !== 'function' || !this.fetchFn) return null;
    const canonical = this.chatStore.resolveAlias(jid.trim());
    if (!canonical || canonical === 'status@broadcast') return null;

    const cached = this.profilePicCache.get(canonical);
    if (cached) return cached;
    if (this.profilePicMissCache.get(canonical)) return null;

    if (this._avatarInFlight.has(canonical)) {
      return this._avatarInFlight.get(canonical);
    }

    const promise = (async () => {
      await this._acquireAvatarSlot();
      try {
        let url = null;
        try {
          url = await this.sock.profilePictureUrl(canonical, 'preview', 5000);
        } catch {
          url = null;
        }
        if (!url || typeof url !== 'string' || !url.startsWith('http')) {
          this.profilePicMissCache.set(canonical, true);
          return null;
        }
        const resp = await this.fetchFn(url, { signal: AbortSignal.timeout(8000) });
        if (!resp || !resp.ok) {
          this.profilePicMissCache.set(canonical, true);
          return null;
        }
        const arrayBuf = await resp.arrayBuffer();
        const buffer = Buffer.from(arrayBuf);
        if (buffer.length === 0 || buffer.length > 2 * 1024 * 1024) {
          this.profilePicMissCache.set(canonical, true);
          return null;
        }
        const contentType = resp.headers?.get?.('content-type') || 'image/jpeg';
        const entry = { buffer, contentType };
        this.profilePicCache.set(canonical, entry);
        return entry;
      } catch {
        this.profilePicMissCache.set(canonical, true);
        return null;
      } finally {
        this._releaseAvatarSlot();
        this._avatarInFlight.delete(canonical);
      }
    })();

    this._avatarInFlight.set(canonical, promise);
    return promise;
  }

  async getMyProfilePicture() {
    const rawId = this.user?.id || this.sock?.user?.id || '';
    if (!rawId) return null;
    const phone = rawId.split(':')[0].split('@')[0];
    if (!phone) return null;
    return this.getProfilePicture(`${phone}@s.whatsapp.net`);
  }

  getChatSummary() {
    return {
      ...this.chatStore.getSummary(),
      syncing: this.isSyncingData,
    };
  }

  getChatMessages(jid, options = {}) {
    return this.chatStore.getMessages(jid, options);
  }

  getChatMessage(jid, messageId) {
    return this.chatStore.getMessageById(jid, messageId);
  }

  /** Group subject or contact name, from what is already known locally. */
  getChatName(jid) {
    const group = this.lastGroupsSnapshot?.find?.((g) => g.id === jid);
    return group?.subject || this.chatStore.chats.get(this.chatStore.resolveAlias(jid))?.name || '';
  }

  markChatRead(jid) {
    const ok = this.chatStore.markRead(jid);
    if (ok) this._emitUpdate('chat');
    return ok;
  }

  listChats({ groups = [], limit = 250 } = {}) {
    return this.chatStore.listChats({
      groups,
      lists: this.getLists(),
      limit,
    });
  }

  listContacts(options = {}) {
    return this.chatStore.listContacts(options);
  }

  async syncChatHistory(jid, count = 50, { targetMessageId = null, force = false } = {}) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const safeCount = Math.min(200, Math.max(10, Number(count) || 50));
    const canonicalJid = await this._resolveCanonicalJid(jid);
    const anchor = targetMessageId && typeof this.chatStore.getSyncAnchorForMessage === 'function'
      ? this.chatStore.getSyncAnchorForMessage(canonicalJid, targetMessageId)
      : this.chatStore.getOldestMessage(canonicalJid);
    if (!anchor) {
      return {
        requested: false,
        needsAnchor: true,
        jid: canonicalJid,
        message: 'No message to load history from.',
      };
    }
    if (typeof this.sock?.fetchMessageHistory !== 'function') {
      return {
        requested: false,
        unsupported: true,
        jid: canonicalJid,
        message: 'On-demand history fetch is not supported by this socket.',
      };
    }
    const cooldownKey = `${canonicalJid}:${anchor.id}`;
    const lastReqAt = this._historySyncCooldowns.get(cooldownKey) || 0;
    if (!force && !targetMessageId && Date.now() - lastReqAt < 6000) {
      return {
        requested: true,
        deduped: true,
        jid: canonicalJid,
        count: safeCount,
        anchorId: anchor.id,
        requestId: null,
      };
    }
    this._historySyncCooldowns.set(cooldownKey, Date.now());
    this.chatStore.makeRoom?.(canonicalJid, safeCount);
    while (this._historySyncCooldowns.size > 500) {
      const oldestKey = this._historySyncCooldowns.keys().next().value;
      this._historySyncCooldowns.delete(oldestKey);
    }
    const key = {
      remoteJid: anchor.rawRemoteJid || canonicalJid,
      fromMe: Boolean(anchor.fromMe),
      id: anchor.id,
    };
    const anchorTsMs = Number(anchor.timestamp) || Date.now();
    const requestId = await this.sock.fetchMessageHistory(safeCount, key, anchorTsMs);
    this._emitUpdate('chat');
    return {
      requested: true,
      jid: canonicalJid,
      count: safeCount,
      anchorId: anchor.id,
      requestId: requestId || null,
    };
  }

  async _backfillSparseChats({
    groups = [],
    maxChats = 30,
    maxLocalMessages = 35,
    count = 60,
    concurrency = 4,
    force = false,
    progressOut = null,
  } = {}) {
    if (!this.isConnected() || typeof this.sock?.fetchMessageHistory !== 'function') {
      return 0;
    }
    const allListed = this.listChats({ groups, limit: 150 });
    const sparse = allListed
      .filter((c) => {
        if (!c?.jid || (c.lastMessageAt || 0) <= 0) return false;
        const existingMsgs = this.chatStore.getMessages(c.jid, { limit: maxLocalMessages + 1 });
        return existingMsgs.length > 0 && existingMsgs.length < maxLocalMessages;
      })
      .slice(0, maxChats)
      .map((c) => ({ jid: c.jid, targetMessageId: null }));

    // Also re-pull from newest anchor once for groups with pre-v1.2.13 missing senders below the newest message
    this._repairedSenderGroups = this._repairedSenderGroups || new Set();
    const seenJids = new Set(sparse.map((x) => x.jid));
    for (const c of allListed) {
      if (sparse.length >= maxChats + 15) break;
      if (!c?.isGroup || !c.jid || seenJids.has(c.jid)) continue;
      if (!force && this._repairedSenderGroups.has(c.jid)) continue;
      const msgs = this.chatStore.getMessages(c.jid, { limit: 60 });
      if (msgs.length >= 2 && msgs.slice(0, -1).some((m) => !m.fromMe && (!m.senderJid || m.senderJid.endsWith('@g.us')))) {
        this._repairedSenderGroups.add(c.jid);
        sparse.push({ jid: c.jid, targetMessageId: msgs[0].id });
        seenJids.add(c.jid);
      }
    }
    if (sparse.length === 0) return 0;

    let idx = 0;
    let requested = 0;
    const worker = async () => {
      while (idx < sparse.length && !this.stopped && this.isConnected()) {
        const item = sparse[idx];
        idx += 1;
        try {
          const res = await this.syncChatHistory(item.jid, count, {
            targetMessageId: item.targetMessageId,
            force,
          });
          if (res.requested && !res.deduped) {
            requested += 1;
            if (progressOut) progressOut.requested = requested;
          }
        } catch {
          // Skip individual chat history fetch errors cleanly
        }
      }
    };
    const workers = Array.from({ length: Math.min(concurrency, sparse.length) }, () => worker());
    await Promise.all(workers);
    return requested;
  }

  async syncAllData() {
    if (!this.isConnected()) {
      await this.waitForConnected(8000);
    }
    if (!this.isConnected()) {
      const err = new Error('WhatsApp is not connected. Scan QR code first.');
      err.statusCode = 503;
      throw err;
    }
    if (this._syncingDataPromise) {
      return this._syncingDataPromise;
    }

    const run = async () => {
      this.isSyncingData = true;
      this._emitUpdate('chat');
      try {
        await this.chatStore.flush();
        if (this.chatStore.chats.size === 0) {
          await this.chatStore.load();
        }
        await this.listsStore.load();

        // 1. Refresh groups + start sparse-chat history pull immediately without stalling on slow app-state snapshots
        let groups = [];
        try {
          groups = await this.listGroups({ force: true });
        } catch (err) {
          const cached = this.getCachedGroups();
          if (cached.length > 0 && !this.stopped && this.status !== 'logged_out') {
            groups = cached;
          } else {
            throw err;
          }
        }
        const backfillProgress = { requested: 0 };
        const backfillPromise = this._backfillSparseChats({
          groups,
          maxChats: 15,
          maxLocalMessages: 30,
          count: 50,
          concurrency: 3,
          force: true,
          progressOut: backfillProgress,
        });

        // 2. Resync WhatsApp Custom Lists & Labels with a tight 3.5s ceiling so full sync feels instant
        let lists = this.getLists();
        try {
          const needFullSnapshot = lists.length === 0;
          const timedLists = await Promise.race([
            this.syncLists({ forceSnapshot: needFullSnapshot }),
            new Promise((resolve) => setTimeout(() => resolve(null), 3500)),
          ]);
          if (Array.isArray(timedLists)) lists = timedLists;
        } catch {
          // Keep existing cached lists if app-state sync times out
        }

        // 3. Resolve stored @lid chats & message senders to real phone numbers
        const resolvedLids = await this._resolveStoredLids();
        let backfillTimer = null;
        const historyRequested = await Promise.race([
          backfillPromise,
          new Promise((resolve) => {
            backfillTimer = setTimeout(() => resolve(backfillProgress.requested), 4000);
            backfillTimer.unref?.();
          }),
        ]);
        if (backfillTimer) clearTimeout(backfillTimer);

        await this.chatStore.flush();
        const summary = this.chatStore.getSummary();
        return {
          groupsCount: groups.length,
          listsCount: lists.length,
          resolvedLids,
          historyRequested,
          chatCount: summary.chatCount,
          totalMessages: summary.totalMessages,
          syncMeta: summary.syncMeta,
        };
      } finally {
        this.isSyncingData = false;
        this._emitUpdate('chat');
      }
    };

    this._syncingDataPromise = run().finally(() => {
      this._syncingDataPromise = null;
    });
    return this._syncingDataPromise;
  }

  async checkNumber(jid, { useCache = false } = {}) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    if (useCache) {
      const cached = this.numberCheckCache.get(jid);
      if (cached) return cached;
    }
    const results = await this.sock.onWhatsApp(jid);
    const first = Array.isArray(results) ? results[0] : null;
    const outcome = first ? { jid: first.jid, exists: Boolean(first.exists) } : { jid, exists: false };
    this.numberCheckCache.set(jid, outcome);
    return outcome;
  }

  getLists() {
    return this.listsStore.getLists();
  }

  async syncLists({ forceSnapshot = false } = {}) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    if (this._syncingListsPromise) {
      return this._syncingListsPromise;
    }

    const run = async () => {
      await this.listsStore.load();
      const targetSock = this.sock;
      if (targetSock && typeof targetSock.resyncAppState === 'function') {
        const collections = ['regular', 'regular_high', 'regular_low'];
        if (forceSnapshot && typeof targetSock.authState?.keys?.set === 'function') {
          await targetSock.authState.keys.set({
            'app-state-sync-version': {
              regular: null,
              regular_high: null,
              regular_low: null,
            },
          });
        }
        await targetSock.resyncAppState(collections, true);
      }
      await this.listsStore.markSyncedOnce();
      return this.listsStore.getLists();
    };

    this._syncingListsPromise = run().finally(() => {
      this._syncingListsPromise = null;
    });
    return this._syncingListsPromise;
  }

  getCachedGroups() {
    if (Array.isArray(this.lastGroupsSnapshot) && this.lastGroupsSnapshot.length > 0) {
      return this.lastGroupsSnapshot;
    }
    if (typeof this.chatStore?.listChats !== 'function') return [];
    return this.chatStore.listChats({ limit: 500 })
      .filter((c) => c?.isGroup && c.jid)
      .map((c) => ({
        id: c.jid,
        subject: c.name || c.jid,
        size: c.size ?? null,
        announce: Boolean(c.announce),
        restrict: Boolean(c.restrict),
        memberAddMode: Boolean(c.memberAddMode),
        joinApprovalMode: false,
        isCommunity: Boolean(c.isCommunity),
        isCommunityAnnounce: Boolean(c.isCommunityAnnounce),
        linkedParent: null,
        isAdmin: Boolean(c.isAdmin),
        canAddMembers: Boolean(c.canAddMembers),
        creation: null,
      }))
      .sort((a, b) => a.subject.localeCompare(b.subject));
  }

  async listGroups({ force = false } = {}) {
    if (!this.isConnected()) {
      await this.waitForConnected(4000);
    }
    if (!this.isConnected()) {
      const cached = this.getCachedGroups();
      if (this.hadRegisteredSession && !this.stopped && this.status !== 'logged_out' && this.status !== 'qr' && cached.length > 0) {
        return cached;
      }
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const CACHE_TTL_MS = 60_000;
    if (
      !force
      && Array.isArray(this.lastGroupsSnapshot)
      && this.lastGroupsSnapshot.length > 0
      && Date.now() - (this.lastGroupsFetchedAt || 0) < CACHE_TTL_MS
    ) {
      return this.lastGroupsSnapshot;
    }
    if (this._listGroupsInFlight) {
      return this._listGroupsInFlight;
    }

    const sock = this.sock;
    const fetchGroups = async () => {
      await this.listsStore.load();
      let participating;
      let timeoutTimer = null;
      try {
        participating = await Promise.race([
          this.sock.groupFetchAllParticipating(),
          new Promise((_, reject) => {
            timeoutTimer = setTimeout(() => reject(new Error('groupFetchAllParticipating timeout')), 12_000);
            timeoutTimer.unref?.();
          }),
        ]);
      } catch (err) {
        const msg = String(err?.message || err || '');
        const cached = this.getCachedGroups();
        if (cached.length > 0 && (
          /rate-overlimit|429|timeout|closed|not connected|terminated|stream/i.test(msg)
          || (this.hadRegisteredSession && !this.stopped && this.status !== 'logged_out' && this.status !== 'qr')
        )) {
          this.lastGroupsSnapshot = cached;
          this.lastGroupsFetchedAt = Date.now() - CACHE_TTL_MS + 15_000;
          return cached;
        }
        throw err;
      } finally {
        if (timeoutTimer) clearTimeout(timeoutTimer);
      }
      let communityParticipating = null;
      if (typeof this.sock?.communityFetchAllParticipating === 'function') {
        let commTimer = null;
        try {
          communityParticipating = await Promise.race([
            this.sock.communityFetchAllParticipating(),
            new Promise((resolve) => {
              commTimer = setTimeout(() => resolve(null), 6_000);
              commTimer.unref?.();
            }),
          ]);
        } catch {
          // Ignore optional community fetch failure when account has no communities or mock omits it.
        } finally {
          if (commTimer) clearTimeout(commTimer);
        }
      }
      const mergedParticipating = {
        ...(communityParticipating && typeof communityParticipating === 'object' ? communityParticipating : {}),
        ...(participating && typeof participating === 'object' ? participating : {}),
      };

      const myPhone = this.sock?.user?.id ? this.sock.user.id.split(':')[0].split('@')[0] : null;
      const myLid = this.sock?.user?.lid ? this.sock.user.lid.split(':')[0].split('@')[0] : null;

      const mapped = Object.values(mergedParticipating)
        .map((group) => {
          if (group?.id) {
            this.groupMetadataCache.set(group.id, group);
          }
          const participants = Array.isArray(group.participants) ? group.participants : [];
          for (const p of participants) {
            const pid = p?.id || '';
            const pPn = p?.phoneNumber || '';
            if (pid.endsWith('@lid') && pPn.endsWith('@s.whatsapp.net')) {
              this.chatStore.recordLidMapping(pid, pPn);
            }
            const contactJid = pPn.endsWith('@s.whatsapp.net') ? pPn : (pid.endsWith('@s.whatsapp.net') ? pid : null);
            if (contactJid) {
              this.chatStore.upsertContact({
                jid: contactJid,
                name: p?.name || p?.notify || null,
                phone: contactJid.split('@')[0].split(':')[0],
              });
            }
          }
          const myParticipant = participants.find((p) => {
            const pid = (p.id || '').split(':')[0].split('@')[0];
            const pPn = (p.phoneNumber || '').split(':')[0].split('@')[0];
            return (myPhone && (pid === myPhone || pPn === myPhone)) || (myLid && pid === myLid);
          });
          const isAdmin = myParticipant?.admin === 'admin' || myParticipant?.admin === 'superadmin';

          return {
            id: group.id,
            subject: group.subject || group.id,
            size: group.size ?? participants.length,
            announce: Boolean(group.announce),
            restrict: Boolean(group.restrict),
            memberAddMode: Boolean(group.memberAddMode),
            joinApprovalMode: Boolean(group.joinApprovalMode),
            isCommunity: Boolean(group.isCommunity),
            isCommunityAnnounce: Boolean(group.isCommunityAnnounce),
            linkedParent: group.linkedParent || null,
            isAdmin,
            canAddMembers: Boolean(isAdmin || group.memberAddMode),
            creation: group.creation ?? null,
          };
        })
        .sort((a, b) => a.subject.localeCompare(b.subject));
      // The account may have been unlinked while this was loading.
      if (this.sock !== sock) return mapped;
      this.lastGroupsSnapshot = mapped;
      this.lastGroupsFetchedAt = Date.now();
      return mapped;
    };

    this._listGroupsInFlight = fetchGroups().finally(() => {
      this._listGroupsInFlight = null;
    });
    return this._listGroupsInFlight;
  }

  async _getGroupMetadataSafe(groupJid) {
    const cached = this.groupMetadataCache.get(groupJid);
    if (cached) return cached;
    try {
      const meta = await this.sock.groupMetadata(groupJid);
      if (meta?.id) {
        this.groupMetadataCache.set(groupJid, meta);
      }
      return meta;
    } catch {
      return null;
    }
  }

  async addSingleGroupMember(
    groupJid,
    participantJid,
    { groupSubject = '', sendInviteOn403 = false, skipOnWhatsAppCheck = false } = {},
  ) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }

    let resolvedJid = participantJid;
    const rawDigits = String(participantJid).split('@')[0].split(':')[0];

    if (!skipOnWhatsAppCheck) {
      try {
        const waCheck = await this.checkNumber(participantJid, { useCache: true });
        if (!waCheck.exists) {
          return {
            jid: participantJid,
            phone: rawDigits,
            status: '404',
            ok: false,
            skipped: true,
            waActionSent: false,
            message: PARTICIPANT_STATUS_LABELS[404],
          };
        }
        if (waCheck.jid) {
          resolvedJid = waCheck.jid;
        }
      } catch {
        // Ignore transient USync lookup failures and attempt add directly.
      }
    }

    const targetDigits = String(resolvedJid).split('@')[0].split(':')[0];
    const meta = await this._getGroupMetadataSafe(groupJid);
    const subject = groupSubject || meta?.subject || 'WhatsApp Group';

    if (meta && Array.isArray(meta.participants)) {
      const alreadyIn = meta.participants.some((p) => {
        const pid = (p.id || '').split(':')[0].split('@')[0];
        const pPn = (p.phoneNumber || '').split(':')[0].split('@')[0];
        return (
          pid === targetDigits
          || pPn === targetDigits
          || p.id === resolvedJid
          || p.phoneNumber === resolvedJid
        );
      });
      if (alreadyIn) {
        return {
          jid: resolvedJid,
          phone: targetDigits,
          status: '409',
          ok: false,
          skipped: true,
          waActionSent: false,
          message: PARTICIPANT_STATUS_LABELS[409],
        };
      }

      if (!meta.memberAddMode) {
        const myPhone = this.sock?.user?.id ? this.sock.user.id.split(':')[0].split('@')[0] : null;
        const myLid = this.sock?.user?.lid ? this.sock.user.lid.split(':')[0].split('@')[0] : null;
        const me = meta.participants.find((p) => {
          const pid = (p.id || '').split(':')[0].split('@')[0];
          const pPn = (p.phoneNumber || '').split(':')[0].split('@')[0];
          return (myPhone && (pid === myPhone || pPn === myPhone)) || (myLid && pid === myLid);
        });
        if (me && me.admin !== 'admin' && me.admin !== 'superadmin') {
          return {
            jid: resolvedJid,
            phone: targetDigits,
            status: '401',
            ok: false,
            skipped: true,
            groupDenied: true,
            waActionSent: false,
            message: PARTICIPANT_STATUS_LABELS[401],
          };
        }
      }
    }

    let response;
    try {
      response = await this.sock.groupParticipantsUpdate(groupJid, [resolvedJid], 'add');
    } catch (err) {
      const code = String(err?.output?.statusCode || err?.data?.attrs?.code || '');
      const msg = err instanceof Error ? err.message : String(err);
      if (code === '429' || /rate|overlimit|too many/i.test(msg)) {
        return {
          jid: resolvedJid,
          phone: targetDigits,
          status: '429',
          ok: false,
          rateLimited: true,
          waActionSent: true,
          message: PARTICIPANT_STATUS_LABELS[429],
        };
      }
      if (code === '401' || /not-authorized|forbidden|admin/i.test(msg)) {
        return {
          jid: resolvedJid,
          phone: targetDigits,
          status: '401',
          ok: false,
          groupDenied: true,
          waActionSent: true,
          message: PARTICIPANT_STATUS_LABELS[401],
        };
      }
      throw err;
    }

    const items = Array.isArray(response) ? response : [];
    const entry = items[0] || { jid: resolvedJid, status: '200' };
    const status = String(entry.status || '200');

    if (status === '200') {
      this.groupMetadataCache.del(groupJid);
      return {
        jid: resolvedJid,
        phone: targetDigits,
        status: '200',
        ok: true,
        waActionSent: true,
        message: PARTICIPANT_STATUS_LABELS[200],
      };
    }

    if (status === '429') {
      return {
        jid: resolvedJid,
        phone: targetDigits,
        status: '429',
        ok: false,
        rateLimited: true,
        waActionSent: true,
        message: PARTICIPANT_STATUS_LABELS[429],
      };
    }

    if (status === '401') {
      return {
        jid: resolvedJid,
        phone: targetDigits,
        status: '401',
        ok: false,
        groupDenied: true,
        waActionSent: true,
        message: PARTICIPANT_STATUS_LABELS[401],
      };
    }

    if (status === '403') {
      const children = Array.isArray(entry.content?.content) ? entry.content.content : [];
      const addReq = children.find((c) => c?.tag === 'add_request');
      const addRequestCode = addReq?.attrs?.code || null;
      const addRequestExp = addReq?.attrs?.expiration ? Number(addReq.attrs.expiration) : null;

      let invited = false;
      if (sendInviteOn403) {
        try {
          if (addRequestCode) {
            await this.sock.sendMessage(resolvedJid, {
              groupInvite: {
                jid: groupJid,
                inviteCode: addRequestCode,
                inviteExpiration: addRequestExp || Math.floor(Date.now() / 1000) + 3 * 86400,
                subject,
                text: `আপনাকে "${subject}" WhatsApp গ্রুপে যুক্ত হওয়ার আমন্ত্রণ জানানো হয়েছে। Join বাটনে চাপ দিয়ে যুক্ত হতে পারেন।`,
              },
            });
            invited = true;
          } else {
            const invite = await this.getGroupInviteLink(groupJid).catch(() => null);
            if (invite?.url) {
              await this.sendText(
                resolvedJid,
                `আপনাকে "${subject}" WhatsApp গ্রুপে যুক্ত হওয়ার আমন্ত্রণ জানানো হয়েছে:\n${invite.url}`,
              );
              invited = true;
            }
          }
        } catch {
          invited = false;
        }
      }

      return {
        jid: resolvedJid,
        phone: targetDigits,
        status: invited ? '403-invited' : '403',
        ok: false,
        invited,
        privacyRestricted: true,
        waActionSent: true,
        message: invited ? PARTICIPANT_STATUS_LABELS['403-invited'] : PARTICIPANT_STATUS_LABELS[403],
      };
    }

    return {
      jid: resolvedJid,
      phone: targetDigits,
      status,
      ok: false,
      waActionSent: true,
      message: PARTICIPANT_STATUS_LABELS[status] || `Status ${status}`,
    };
  }

  async addGroupMembers(groupJid, participantJids, { chunkSize = 1, delayMs = 2000, sendInviteOn403 = false } = {}) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const uniqueJids = Array.from(new Set(participantJids.filter(Boolean)));
    if (uniqueJids.length === 0) {
      throw new Error('At least one participant JID is required.');
    }

    const members = [];
    if (chunkSize <= 1) {
      for (let i = 0; i < uniqueJids.length; i += 1) {
        const res = await this.addSingleGroupMember(groupJid, uniqueJids[i], { sendInviteOn403 });
        members.push(res);

        if (res.rateLimited || res.groupDenied) {
          for (let k = i + 1; k < uniqueJids.length; k += 1) {
            members.push({
              jid: uniqueJids[k],
              phone: uniqueJids[k].split('@')[0],
              status: res.status,
              ok: false,
              skipped: true,
              message: res.rateLimited
                ? 'Skipped due to WhatsApp rate limit'
                : 'Skipped (not group admin)',
            });
          }
          break;
        }

        if (delayMs > 0 && res.waActionSent && i + 1 < uniqueJids.length) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    } else {
      for (let i = 0; i < uniqueJids.length; i += chunkSize) {
        const chunk = uniqueJids.slice(i, i + chunkSize);
        const response = await this.sock.groupParticipantsUpdate(groupJid, chunk, 'add');
        const items = Array.isArray(response) ? response : [];

        for (let j = 0; j < chunk.length; j += 1) {
          const entry = items[j] || items.find((r) => r?.jid === chunk[j]) || { jid: chunk[j], status: '200' };
          const status = String(entry.status || '200');
          const targetJid = entry.jid || chunk[j];
          members.push({
            jid: targetJid,
            phone: targetJid.split('@')[0],
            status,
            ok: status === '200',
            message: PARTICIPANT_STATUS_LABELS[status] || `Status ${status}`,
          });
        }

        if (delayMs > 0 && i + chunkSize < uniqueJids.length) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    }

    this.groupMetadataCache.del(groupJid);
    return {
      groupId: groupJid,
      addedCount: members.filter((m) => m.status === '200').length,
      alreadyInGroupCount: members.filter((m) => m.status === '409').length,
      invitedCount: members.filter((m) => m.status === '403-invited').length,
      failedCount: members.filter((m) => m.status !== '200' && m.status !== '409' && m.status !== '403-invited').length,
      rateLimited: members.some((m) => m.status === '429'),
      members,
    };
  }

  async getGroupInviteLink(groupJid) {
    if (!this.isConnected()) {
      throw new Error('WhatsApp is not connected. Scan QR code first.');
    }
    const code = await this.sock.groupInviteCode(groupJid);
    return {
      groupId: groupJid,
      code: code || null,
      url: code ? `https://chat.whatsapp.com/${code}` : null,
    };
  }

  /** Drop everything that belongs to the linked account, in memory and on disk. */
  async _forgetAccount() {
    this.msgRetryCounterCache.flushAll();
    this.groupMetadataCache.flushAll();
    this.sentMessagesCache.flushAll();
    this.rawMessagesCache.flushAll();
    this.numberCheckCache.flushAll();
    this.profilePicCache.flushAll();
    this.profilePicMissCache.flushAll();
    this.recentMessages = [];
    this.lastGroupsSnapshot = [];
    this.lastGroupsFetchedAt = 0;
    this.mediaRefs.clear();
    if (this._mediaRefsSaveTimer) {
      clearTimeout(this._mediaRefsSaveTimer);
      this._mediaRefsSaveTimer = null;
    }
    if (this.mediaRefsFile) {
      await fs.rm(this.mediaRefsFile, { force: true }).catch(() => {});
    }
    await this.listsStore.clear();
    await this.chatStore.clear();
    this._emitUpdate('account_removed');
  }

  async logout({ restart = true } = {}) {
    this._clearReconnectTimer();
    this._clearListSyncTimer();
    this._clearQr();
    // Detach the socket first, so nothing it still delivers is stored again.
    const currentSock = this.sock;
    this.sock = null;
    this.user = null;
    this.status = 'logged_out';
    await this._forgetAccount();

    if (currentSock) {
      try {
        await currentSock.logout();
      } catch {
        // Ignore errors if socket is already closed.
      }
      try {
        await currentSock.end(undefined);
      } catch {
        // Ignore close errors.
      }
    }

    await fs.rm(this.authDir, { recursive: true, force: true });
    if (restart && !this.stopped) {
      await this.start();
    }
  }

  async stop() {
    this.stopped = true;
    this._clearReconnectTimer();
    this._clearListSyncTimer();
    this._clearQr();
    await this._flushMediaRefs();
    await this.chatStore.flush();
    const currentSock = this.sock;
    this.sock = null;
    this.status = 'disconnected';
    if (currentSock) {
      try {
        await currentSock.end(undefined);
      } catch {
        // Ignore shutdown errors.
      }
    }
    await this.chatStore.close?.();
  }
}
