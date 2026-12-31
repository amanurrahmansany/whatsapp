import net from 'node:net';
import path from 'node:path';

export const MAX_MEDIA_BYTES = 50 * 1024 * 1024; // 50 MB
export const MAX_MEDIA_ITEMS = 20;
const ALLOWED_KINDS = new Set(['image', 'video', 'document', 'audio']);

function isPrivateOrReservedIpv4(ip) {
  const parts = ip.split('.').map((n) => Number.parseInt(n, 10));
  if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) return false;
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true;
  if (a === 169 && b === 254) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function isDisallowedHost(hostname, allowPrivate = false) {
  if (allowPrivate) return false;
  const clean = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!clean) return true;
  if (clean === 'localhost' || clean.endsWith('.localhost') || clean.endsWith('.local') || clean.endsWith('.internal')) {
    return true;
  }
  const ipVer = net.isIP(clean);
  if (ipVer === 4) {
    return isPrivateOrReservedIpv4(clean);
  }
  if (ipVer === 6) {
    if (clean === '::' || clean === '::1') return true;
    if (clean.startsWith('fe80:') || clean.startsWith('fc') || clean.startsWith('fd')) return true;
    const mappedV4 = clean.startsWith('::ffff:') ? clean.slice(7) : '';
    if (mappedV4 && net.isIP(mappedV4) === 4 && isPrivateOrReservedIpv4(mappedV4)) return true;
  }
  return false;
}

const EXTENSION_MIMETYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.mkv': 'video/x-matroska',
  '.webm': 'video/webm',
  '.avi': 'video/x-msvideo',
  '.pdf': 'application/pdf',
  '.doc': 'application/msword',
  '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xls': 'application/vnd.ms-excel',
  '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.csv': 'text/csv',
  '.txt': 'text/plain',
  '.zip': 'application/zip',
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg; codecs=opus',
  '.opus': 'audio/ogg; codecs=opus',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};

const DEFAULT_MIMETYPE_BY_KIND = {
  image: 'image/jpeg',
  video: 'video/mp4',
  audio: 'audio/mpeg',
  document: 'application/octet-stream',
};

const DEFAULT_FILENAME_BY_KIND = {
  image: 'image.jpg',
  video: 'video.mp4',
  audio: 'audio.mp3',
  document: 'document.pdf',
};

function inferKindFromMimetype(mimetype) {
  const lower = (mimetype || '').toLowerCase();
  if (lower.startsWith('image/')) return 'image';
  if (lower.startsWith('video/')) return 'video';
  if (lower.startsWith('audio/')) return 'audio';
  return 'document';
}

function inferMimetypeFromFilename(fileName) {
  if (!fileName) return '';
  const ext = path.extname(fileName).toLowerCase();
  return EXTENSION_MIMETYPES[ext] || '';
}

function decodeDataUrlOrBase64(media) {
  const rawDataUrl = typeof media.dataUrl === 'string' ? media.dataUrl.trim() : '';
  const rawBase64 = typeof media.base64 === 'string'
    ? media.base64.trim()
    : typeof media.data === 'string'
      ? media.data.trim()
      : '';

  if (rawDataUrl) {
    const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.+)$/is.exec(rawDataUrl);
    if (!match) {
      throw new Error('Invalid media dataUrl format. Expected base64 data URL.');
    }
    const headerMime = (match[1] || '').trim().toLowerCase();
    const buffer = Buffer.from(match[2].replace(/\s+/g, ''), 'base64');
    return { buffer, headerMime };
  }

  if (rawBase64) {
    const cleaned = rawBase64.replace(/\s+/g, '');
    if (!/^[A-Za-z0-9+/=]+$/.test(cleaned)) {
      throw new Error('Invalid base64 media payload.');
    }
    const buffer = Buffer.from(cleaned, 'base64');
    return { buffer, headerMime: '' };
  }

  return null;
}

/**
 * Parse and validate an inbound API media attachment object.
 * Supports `dataUrl` / `base64` / `data` or `http(s)://` `url`.
 *
 * @param {object} media
 * @returns {{ kind: 'image' | 'video' | 'document' | 'audio', buffer: Buffer | null, url: string | null, mimetype: string, fileName: string, ptt: boolean, sizeBytes: number | null }}
 */
export function parseMediaPayload(media, { allowPrivateUrls = false } = {}) {
  if (!media || typeof media !== 'object') {
    throw new Error('Field "media" must be an object.');
  }

  const fileNameRaw = typeof media.fileName === 'string' ? media.fileName.trim() : '';
  const safeFileName = fileNameRaw ? path.basename(fileNameRaw) : '';

  const decoded = decodeDataUrlOrBase64(media);
  let url = null;

  if (!decoded) {
    const rawUrl = typeof media.url === 'string' ? media.url.trim() : '';
    if (!rawUrl) {
      throw new Error('Media requires "dataUrl", "base64", or an HTTP(S) "url".');
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(rawUrl);
    } catch {
      throw new Error('Invalid media URL.');
    }
    if (parsedUrl.protocol !== 'http:' && parsedUrl.protocol !== 'https:') {
      throw new Error('Media URL must use http:// or https:// protocol.');
    }
    if (isDisallowedHost(parsedUrl.hostname, allowPrivateUrls)) {
      throw new Error('Media URL cannot target localhost or private/internal network addresses.');
    }
    url = parsedUrl.toString();
  }

  if (decoded) {
    if (decoded.buffer.length === 0) {
      throw new Error('Media payload cannot be empty.');
    }
    if (decoded.buffer.length > MAX_MEDIA_BYTES) {
      throw new Error(`Media exceeds maximum size of ${MAX_MEDIA_BYTES / (1024 * 1024)} MB.`);
    }
  }

  const explicitMime = typeof media.mimetype === 'string' ? media.mimetype.trim().toLowerCase() : '';
  const inferredExtMime = inferMimetypeFromFilename(safeFileName);
  let mimetype = explicitMime || decoded?.headerMime || inferredExtMime || '';

  let kind = typeof media.type === 'string' ? media.type.trim().toLowerCase() : '';
  if (kind) {
    if (!ALLOWED_KINDS.has(kind)) {
      throw new Error(`Unsupported media type "${kind}". Use image, video, document, or audio.`);
    }
  } else {
    kind = mimetype ? inferKindFromMimetype(mimetype) : 'document';
  }

  if (!mimetype) {
    mimetype = DEFAULT_MIMETYPE_BY_KIND[kind] || 'application/octet-stream';
  }

  const fileName = safeFileName || DEFAULT_FILENAME_BY_KIND[kind] || 'attachment';

  return {
    kind,
    buffer: decoded ? decoded.buffer : null,
    url,
    mimetype,
    fileName,
    ptt: Boolean(media.ptt),
    sizeBytes: decoded ? decoded.buffer.length : null,
  };
}

/**
 * Convert a parsed media descriptor and optional caption into a Baileys `sendMessage` payload.
 * @param {ReturnType<typeof parseMediaPayload>} parsedMedia
 * @param {string} [caption='']
 */
export function toBaileysMessageContent(parsedMedia, caption = '') {
  const source = parsedMedia.buffer ? parsedMedia.buffer : { url: parsedMedia.url };
  const cleanCaption = typeof caption === 'string' ? caption.trim() : '';

  switch (parsedMedia.kind) {
    case 'image':
      return {
        image: source,
        mimetype: parsedMedia.mimetype,
        ...(cleanCaption ? { caption: cleanCaption } : {}),
      };
    case 'video':
      return {
        video: source,
        mimetype: parsedMedia.mimetype,
        ...(cleanCaption ? { caption: cleanCaption } : {}),
      };
    case 'audio':
      return {
        audio: source,
        mimetype: parsedMedia.mimetype,
        ptt: parsedMedia.ptt,
      };
    case 'document':
    default:
      return {
        document: source,
        mimetype: parsedMedia.mimetype,
        fileName: parsedMedia.fileName,
        ...(cleanCaption ? { caption: cleanCaption } : {}),
      };
  }
}

/**
 * Parse single (`media`) or multi-file (`media: [...]`, `attachments: [...]`, `mediaList: [...]`)
 * attachments from a request body into an array of validated media descriptors.
 *
 * @param {object} body
 * @returns {Array<ReturnType<typeof parseMediaPayload>>}
 */
export function parseMediaListPayload(body, options = {}) {
  if (!body || typeof body !== 'object') return [];

  let rawList = null;
  if (Array.isArray(body.attachments)) {
    rawList = body.attachments;
  } else if (Array.isArray(body.mediaList)) {
    rawList = body.mediaList;
  } else if (Array.isArray(body.media)) {
    rawList = body.media;
  } else if (body.media !== null && body.media !== undefined) {
    rawList = [body.media];
  } else if (body.attachments !== null && body.attachments !== undefined) {
    throw new Error('Field "attachments" must be an array of media objects.');
  } else if (body.mediaList !== null && body.mediaList !== undefined) {
    throw new Error('Field "mediaList" must be an array of media objects.');
  }

  if (!rawList || rawList.length === 0) return [];
  if (rawList.length > MAX_MEDIA_ITEMS) {
    throw new Error(`Maximum ${MAX_MEDIA_ITEMS} media attachments per send request.`);
  }

  return rawList.map((item, idx) => {
    try {
      return parseMediaPayload(item, options);
    } catch (err) {
      throw new Error(rawList.length > 1 ? `Attachment #${idx + 1}: ${err.message}` : err.message, { cause: err });
    }
  });
}
