import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const RETAIN_DAYS = 31;
const MAX_RETAINED = 100_000;
const MAX_TEXT = 2000;

/** Local midnight, `daysBack` days before the day that contains `ms`. */
function startOfDay(ms, daysBack = 0) {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysBack).getTime();
}

/**
 * Who sent what to whom: one entry for every message sent through the dashboard or the API.
 * The file is append-only and keeps everything. The newest 31 days are held in memory for the reports.
 */
export class MessageLog {
  constructor({ file, now = Date.now }) {
    this.file = file;
    this.now = now;
    this.entries = [];
    this.writes = Promise.resolve();
  }

  async load() {
    if (!fs.existsSync(this.file)) return;
    const cutoff = startOfDay(this.now(), RETAIN_DAYS - 1);
    const lines = readline.createInterface({ input: fs.createReadStream(this.file, 'utf8'), crlfDelay: Infinity });
    for await (const line of lines) {
      try {
        const entry = JSON.parse(line);
        if (Date.parse(entry.at) >= cutoff) this.entries.push(entry);
      } catch {
        // Skip a line cut short by a crash.
      }
    }
    this.entries = this.entries.slice(-MAX_RETAINED);
  }

  record({ user, source, to, name = '', text = '', media = null, ok = true, error = '' }) {
    const entry = {
      at: new Date(this.now()).toISOString(),
      user: user || 'Unknown',
      source,
      to: String(to || '').split('@')[0],
      name: name || '',
      text: String(text || '').slice(0, MAX_TEXT),
      media: media ? { kind: media.kind, fileName: media.fileName || '' } : null,
      ok: Boolean(ok),
      error: ok ? '' : String(error || '').slice(0, 300),
    };
    this.entries.push(entry);
    const cutoff = startOfDay(this.now(), RETAIN_DAYS - 1);
    while (this.entries.length > MAX_RETAINED || Date.parse(this.entries[0]?.at) < cutoff) this.entries.shift();
    this.writes = this.writes
      .then(async () => {
        await fs.promises.mkdir(path.dirname(this.file), { recursive: true });
        await fs.promises.appendFile(this.file, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
      })
      .catch((err) => console.error('[Messages] Could not write message log:', err.message));
    return entry;
  }

  /** Record a finished queue job. */
  recordJob(job, name = '') {
    return this.record({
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

  #since(days) {
    const cutoff = startOfDay(this.now(), days - 1);
    return this.entries.filter((entry) => Date.parse(entry.at) >= cutoff);
  }

  /** Newest first. */
  list({ user = '', source = '', result = 'all', query = '', days = 7, offset = 0, limit = 50 } = {}) {
    const needle = query.trim().toLowerCase();
    const matches = this.#since(days).filter((entry) => {
      if (user && entry.user !== user) return false;
      if (source && entry.source !== source) return false;
      if (result === 'sent' && !entry.ok) return false;
      if (result === 'failed' && entry.ok) return false;
      return !needle
        || [entry.to, entry.name, entry.text, entry.media?.fileName].some((v) => String(v || '').toLowerCase().includes(needle));
    });
    matches.reverse();
    return { total: matches.length, entries: matches.slice(offset, offset + limit) };
  }

  /** Everyone who has sent something in the retained period. */
  senders() {
    return [...new Set(this.entries.map((entry) => entry.user))];
  }

  /** Totals, a bucket per day (per hour for a single day), and a row per sender. */
  overview({ days = 7, usernames = [] } = {}) {
    const today = startOfDay(this.now());
    const hourly = days === 1;
    const buckets = Array.from({ length: hourly ? 24 : days }, (_, i) => ({
      at: new Date(hourly
        ? new Date(today).setHours(i)
        : startOfDay(this.now(), days - 1 - i)).toISOString(),
      sent: 0,
      failed: 0,
    }));
    const bucketByDay = new Map(buckets.map((b) => [startOfDay(Date.parse(b.at)), b]));
    const users = new Map(usernames.map((user) => [user, { user, sent: 0, failed: 0, bySource: {}, lastAt: null }]));
    const recipients = new Set();
    const totals = { sent: 0, failed: 0 };

    for (const entry of this.#since(days)) {
      const key = entry.ok ? 'sent' : 'failed';
      const when = Date.parse(entry.at);
      const bucket = hourly ? buckets[new Date(when).getHours()] : bucketByDay.get(startOfDay(when));
      if (bucket) bucket[key] += 1;
      totals[key] += 1;
      if (!users.has(entry.user)) users.set(entry.user, { user: entry.user, sent: 0, failed: 0, bySource: {}, lastAt: null });
      const row = users.get(entry.user);
      row[key] += 1;
      row.lastAt = entry.at;
      if (entry.ok) {
        row.bySource[entry.source] = (row.bySource[entry.source] || 0) + 1;
        recipients.add(entry.to);
      }
    }
    return {
      days,
      totals: { ...totals, recipients: recipients.size },
      buckets,
      users: [...users.values()].sort((a, b) => b.sent - a.sent || a.user.localeCompare(b.user)),
    };
  }

  flush() {
    return this.writes;
  }
}
