function count(value) {
  return Array.isArray(value) ? value.length : 0;
}

function plural(n, word) {
  return `${n} ${word}${n === 1 ? '' : 's'}`;
}

/**
 * Names for state-changing API routes. `detail` never includes message text, secrets or who somebody chats with.
 * `null` marks background or read-like calls that the dashboard makes by itself.
 */
const ROUTES = [
  ['POST', /^\/api\/send$/, 'Message sent'],
  ['POST', /^\/api\/send-bulk$/, 'Bulk messages queued', (b) => plural(count(b.messages), 'message')],
  ['POST', /^\/api\/send-groups$/, 'Broadcast queued', (b) => plural(count(b.groupIds), 'group')],
  ['POST', /^\/api\/chats\/forward$/, 'Message forwarded', (b) => plural(count(b.toJids), 'chat')],
  ['POST', /^\/api\/chats\/sync$/, 'WhatsApp data synced'],
  ['POST', /^\/api\/chats\/([^/]+)\/send$/, 'Chat message sent'],
  ['POST', /^\/api\/chats\/([^/]+)\/react$/, 'Reaction sent'],
  ['POST', /^\/api\/chats\/[^/]+\/(sync|read)$/, null],
  ['POST', /^\/api\/chats\/[^/]+\/messages\/[^/]+\/download$/, null],
  ['POST', /^\/api\/check-number$/, null],
  ['POST', /^\/api\/update\/check$/, null],
  ['POST', /^\/api\/queue\/pause$/, 'Queue paused'],
  ['POST', /^\/api\/queue\/resume$/, 'Queue resumed'],
  ['POST', /^\/api\/schedules$/, 'Schedule created', (b) => (count(b.groupIds) ? plural(count(b.groupIds), 'group') : b.phone)],
  ['POST', /^\/api\/schedules\/([^/]+)\/run$/, 'Schedule run', (_b, m) => m[1]],
  ['PUT', /^\/api\/schedules\/([^/]+)$/, 'Schedule edited', (_b, m) => m[1]],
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

/** Who changed what, and when. Nothing is deleted. `file` is the log of earlier versions, taken over by `load`. */
export class AuditLog {
  constructor({ db, file = null }) {
    this.db = db;
    this.file = file;
  }

  load() {
    return this.db.importLines('audit', this.file, (entry) => this.#insert(entry));
  }

  #insert({ at, actor, action, detail, ip, ok }) {
    this.db.sql('INSERT INTO audit (at, actor, action, detail, ip, ok) VALUES (?, ?, ?, ?, ?, ?)')
      .run(Date.parse(at), String(actor || ''), String(action || ''), String(detail || ''), String(ip || ''), ok ? 1 : 0);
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
    try {
      this.#insert(entry);
    } catch (err) {
      console.error('[Audit] Could not write audit log:', err.message);
    }
    return entry;
  }

  /** Newest first. */
  list({ query = '', result = 'all', offset = 0, limit = 50 } = {}) {
    const conditions = ['1 = 1'];
    const values = [];
    if (result === 'ok' || result === 'failed') conditions.push(`ok = ${result === 'ok' ? 1 : 0}`);
    const needle = String(query).trim();
    if (needle) {
      conditions.push('instr(lower(actor || char(10) || action || char(10) || detail || char(10) || ip), lower(?)) > 0');
      values.push(needle);
    }
    const where = conditions.join(' AND ');
    return {
      total: this.db.sql(`SELECT count(*) AS n FROM audit WHERE ${where}`).get(...values).n,
      entries: this.db.sql(`SELECT * FROM audit WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...values, limit, offset)
        .map(({ id: _id, at, ok, ...rest }) => ({ at: new Date(at).toISOString(), ...rest, ok: Boolean(ok) })),
    };
  }
}
