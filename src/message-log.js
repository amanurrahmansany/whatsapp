/** The user filter offers everybody who sent something in this period. */
const SENDER_DAYS = 31;
const MAX_TEXT = 2000;

/** Local midnight, `daysBack` days before the day that contains `ms`. */
function startOfDay(ms, daysBack = 0) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysBack).getTime();
}

const toEntry = (row) => ({
  at: new Date(row.at).toISOString(),
  account: row.account,
  user: row.user,
  source: row.source,
  to: row.recipient,
  name: row.name,
  text: row.text,
  media: row.media_kind ? { kind: row.media_kind, fileName: row.media_name || '' } : null,
  ok: Boolean(row.ok),
  error: row.error,
});

/**
 * Who sent what to whom: one row for every message sent through the dashboard or the API. Nothing is deleted.
 * `file` is the log of earlier versions, taken over by `load`.
 */
export class MessageLog {
  constructor({ db, file = null, now = Date.now }) {
    this.db = db;
    this.file = file;
    this.now = now;
  }

  load() {
    return this.db.importLines('sent', this.file, (entry) => this.#insert(entry));
  }

  #insert({ at, account, user, source, to, name, text, media, ok, error }) {
    this.db.sql(`INSERT INTO sent (at, account, user, source, recipient, name, text, media_kind, media_name, ok, error)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      Date.parse(at), account ?? null, String(user || 'Unknown'), String(source || ''), String(to || ''), String(name || ''), String(text || ''),
      media?.kind ?? null, media ? media.fileName || '' : null, ok ? 1 : 0, String(error || ''),
    );
  }

  record({ account = null, user, source, to, name = '', text = '', media = null, ok = true, error = '' }) {
    const entry = {
      at: new Date(this.now()).toISOString(),
      account,
      user: user || 'Unknown',
      source,
      to: String(to || '').split('@')[0],
      name: name || '',
      text: String(text || '').slice(0, MAX_TEXT),
      media: media ? { kind: media.kind, fileName: media.fileName || '' } : null,
      ok: Boolean(ok),
      error: ok ? '' : String(error || '').slice(0, 300),
    };
    try {
      this.#insert(entry);
    } catch (err) {
      console.error('[Messages] Could not write message log:', err.message);
    }
    return entry;
  }

  /** Record a finished queue job. */
  recordJob(job, name = '', account = null) {
    return this.record({
      account,
      user: job.sentBy,
      source: job.source || 'API',
      to: job.jid || job.phone,
      name,
      text: job.message,
      media: job.media,
      ok: job.status === 'sent',
      error: job.error,
    });
  }

  /**
   * `account` limits the result to one WhatsApp account, `sources` to certain kinds of messages.
   * @returns {[string, Array<string | number>]} The condition and its values
   */
  #where({ from = 0, to = null, account = null, sources = null }) {
    const conditions = ['at >= ?'];
    const values = [from];
    if (to !== null) {
      conditions.push('at < ?');
      values.push(to);
    }
    if (account) {
      conditions.push('account = ?');
      values.push(account);
    }
    if (sources) {
      conditions.push(`source IN (${sources.map(() => '?').join(', ')})`);
      values.push(...sources);
    }
    return [conditions.join(' AND '), values];
  }

  /** Newest first. */
  list({ user = '', source = '', result = 'all', query = '', days = 7, offset = 0, limit = 50, account, sources } = {}) {
    const [scope, values] = this.#where({ from: days ? startOfDay(this.now(), days - 1) : 0, account, sources });
    const conditions = [scope];
    for (const [column, value] of [['user', user], ['source', source]]) {
      if (!value) continue;
      conditions.push(`${column} = ?`);
      values.push(value);
    }
    if (result === 'sent' || result === 'failed') conditions.push(`ok = ${result === 'sent' ? 1 : 0}`);
    const needle = query.trim();
    if (needle) {
      conditions.push("instr(lower(recipient || char(10) || name || char(10) || text || char(10) || coalesce(media_name, '')), lower(?)) > 0");
      values.push(needle);
    }
    const where = conditions.join(' AND ');
    return {
      total: this.db.sql(`SELECT count(*) AS n FROM sent WHERE ${where}`).get(...values).n,
      entries: this.db.sql(`SELECT * FROM sent WHERE ${where} ORDER BY at DESC, id DESC LIMIT ? OFFSET ?`).all(...values, limit, offset).map(toEntry),
    };
  }

  /** Everyone who has sent something lately. */
  senders({ account, sources } = {}) {
    const [where, values] = this.#where({ from: startOfDay(this.now(), SENDER_DAYS - 1), account, sources });
    return this.db.sql(`SELECT DISTINCT user FROM sent WHERE ${where}`).all(...values).map((row) => row.user);
  }

  /** Totals, a bucket per day (per hour for a single day), and a row per sender. */
  overview({ days = 7, usernames = [], account, sources } = {}) {
    const today = startOfDay(this.now());
    const hourly = days === 1;
    const starts = Array.from({ length: hourly ? 24 : days }, (_, i) => (hourly
      ? new Date(today).setHours(i)
      : startOfDay(this.now(), days - 1 - i)));
    const end = startOfDay(this.now(), -1);
    const users = new Map(usernames.map((user) => [user, { user, sent: 0, failed: 0, bySource: {}, lastAt: null }]));
    const totals = { sent: 0, failed: 0 };

    const buckets = starts.map((start, i) => {
      const bucket = { at: new Date(start).toISOString(), sent: 0, failed: 0 };
      const [where, values] = this.#where({ from: start, to: starts[i + 1] ?? end, account, sources });
      const rows = this.db.sql(`SELECT user, source, ok, count(*) AS n, max(at) AS last FROM sent WHERE ${where} GROUP BY user, source, ok`).all(...values);
      for (const { user, source, ok, n, last } of rows) {
        const key = ok ? 'sent' : 'failed';
        bucket[key] += n;
        totals[key] += n;
        if (!users.has(user)) users.set(user, { user, sent: 0, failed: 0, bySource: {}, lastAt: null });
        const row = users.get(user);
        row[key] += n;
        const lastAt = new Date(last).toISOString();
        if (!row.lastAt || lastAt > row.lastAt) row.lastAt = lastAt;
        if (ok) row.bySource[source] = (row.bySource[source] || 0) + n;
      }
      return bucket;
    });
    const [where, values] = this.#where({ from: starts[0], to: end, account, sources });
    const { recipients } = this.db.sql(`SELECT count(DISTINCT recipient) AS recipients FROM sent WHERE ${where} AND ok = 1`).get(...values);
    return {
      days,
      totals: { ...totals, recipients },
      buckets,
      users: [...users.values()].sort((a, b) => b.sent - a.sent || a.user.localeCompare(b.user)),
    };
  }
}
