import fs from 'node:fs/promises';
import path from 'node:path';

const MAX_RECENT = 5000;
const TAIL_BYTES = 4 * 1024 * 1024;

function count(value) {
  return Array.isArray(value) ? value.length : 0;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Names for state-changing API routes. `detail` never includes message text or secrets.
 * `null` marks background or read-like calls that the dashboard makes by itself.
 */
const ROUTES = [
  ['POST', /^\/api\/send$/, 'Message sent', (b) => b.phone || b.groupId || b.jid],
  ['POST', /^\/api\/send-bulk$/, 'Bulk messages queued', (b) => plural(count(b.messages), 'message')],
  ['POST', /^\/api\/send-groups$/, 'Broadcast queued', (b) => plural(count(b.groupIds), 'group')],
  ['POST', /^\/api\/chats\/forward$/, 'Message forwarded', (b) => plural(count(b.toJids), 'chat')],
  ['POST', /^\/api\/chats\/sync$/, 'WhatsApp data synced'],
  ['POST', /^\/api\/chats\/([^/]+)\/send$/, 'Chat message sent', (_b, m) => m[1]],
  ['POST', /^\/api\/chats\/([^/]+)\/react$/, 'Reaction sent', (_b, m) => m[1]],
  ['POST', /^\/api\/chats\/[^/]+\/(sync|read)$/, null],
  ['POST', /^\/api\/chats\/[^/]+\/messages\/[^/]+\/download$/, null],
  ['POST', /^\/api\/check-number$/, null],
  ['POST', /^\/api\/update\/check$/, null],
  ['POST', /^\/api\/queue\/pause$/, 'Queue paused'],
  ['POST', /^\/api\/queue\/resume$/, 'Queue resumed'],
  ['POST', /^\/api\/schedules$/, 'Schedule created', (b) => (count(b.groupIds) ? plural(count(b.groupIds), 'group') : b.phone)],
  ['POST', /^\/api\/schedules\/([^/]+)\/run$/, 'Schedule run', (_b, m) => m[1]],
  ['DELETE', /^\/api\/schedules\/([^/]+)$/, 'Schedule deleted', (_b, m) => m[1]],
  ['POST', /^\/api\/group-notes$/, 'Note created', (b) => b.name],
  ['PUT', /^\/api\/group-notes\/([^/]+)$/, 'Note updated', (b, m) => b.name || m[1]],
  ['DELETE', /^\/api\/group-notes\/([^/]+)$/, 'Note deleted', (_b, m) => m[1]],
  ['POST', /^\/api\/groups\/sync-lists$/, 'WhatsApp lists synced'],
  ['*', /^\/api\/groups\/add-members\/settings$/, 'Member add settings changed'],
  ['POST', /^\/api\/groups\/add-members\/stop$/, 'Member add stopped'],
  ['POST', /^\/api\/groups\/add-members\/resume$/, 'Member add resumed'],
  ['POST', /^\/api\/groups\/add-members(\/start)?$/, 'Member add started', (b) => plural(count(b.groupIds) || 1, 'group')],
  ['*', /^\/api\/settings$/, 'Sending limits changed', (b) => (
    ['minDelaySeconds', 'maxDelaySeconds', 'dailyLimit']
      .filter((key) => b[key] !== undefined)
      .map((key) => `${key}: ${b[key]}`)
      .join(', ')
  )],
  ['POST', /^\/api\/pair-code$/, 'WhatsApp pairing code requested', (b) => b.phone],
  ['POST', /^\/api\/logout$/, 'WhatsApp account unlinked'],
  ['POST', /^\/api\/update\/apply$/, 'Update installed'],
];

/**
 * @returns {{ action: string, detail: string } | null}
 */
export function describeRequest(method, pathname, body) {
  const safeBody = body && typeof body === 'object' ? body : {};
  for (const [routeMethod, pattern, action, detail] of ROUTES) {
    if (routeMethod !== '*' && routeMethod !== method) continue;
    const match = pattern.exec(pathname);
    if (!match) continue;
    if (!action) return null;
    let decoded = match;
    try {
      decoded = match.map((part) => (part ? decodeURIComponent(part) : part));
    } catch {
      // Keep the raw path when it is not valid URL encoding.
    }
    return { action, detail: String(detail?.(safeBody, decoded) || '') };
  }
  return { action: `${method} ${pathname}`, detail: '' };
}

/** Append-only JSON Lines log, with the newest entries kept in memory for the dashboard. */
export class AuditLog {
  constructor({ file }) {
    this.file = file;
    this.recent = [];
    this.writes = Promise.resolve();
  }

  async load() {
    let handle;
    try {
      handle = await fs.open(this.file, 'r');
    } catch (err) {
      if (err.code === 'ENOENT') return;
      throw err;
    }
    try {
      const { size } = await handle.stat();
      const length = Math.min(size, TAIL_BYTES);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split('\n');
      if (length < size) lines.shift();
      for (const line of lines) {
        try {
          if (line) this.recent.push(JSON.parse(line));
        } catch {
          // Skip a line cut short by a crash.
        }
      }
      this.recent = this.recent.slice(-MAX_RECENT);
    } finally {
      await handle.close();
    }
  }

  record({ actor = 'unknown', action, detail = '', ip = '', ok = true }) {
    const entry = {
      at: new Date().toISOString(),
      actor: String(actor).slice(0, 64),
      action: String(action).slice(0, 200),
      detail: String(detail).slice(0, 300),
      ip: String(ip).replace(/^::ffff:/, ''),
      ok: Boolean(ok),
    };
    this.recent.push(entry);
    if (this.recent.length > MAX_RECENT) this.recent.shift();
    this.writes = this.writes
      .then(async () => {
        await fs.mkdir(path.dirname(this.file), { recursive: true });
        await fs.appendFile(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      })
      .catch((err) => console.error('[Audit] Could not write audit log:', err.message));
    return entry;
  }

  /** Newest first. */
  list({ query = '', result = 'all', offset = 0, limit = 50 } = {}) {
    const needle = String(query).trim().toLowerCase();
    const matches = this.recent.filter((entry) => {
      if (result === 'ok' && !entry.ok) return false;
      if (result === 'failed' && entry.ok) return false;
      return !needle
        || [entry.actor, entry.action, entry.detail, entry.ip].some((v) => String(v).toLowerCase().includes(needle));
    });
    matches.reverse();
    return { total: matches.length, entries: matches.slice(offset, offset + limit) };
  }

  flush() {
    return this.writes;
  }
}
