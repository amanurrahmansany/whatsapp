import fs from 'node:fs';
import readline from 'node:readline';
import { inTransaction, openDatabase } from './sqlite.js';

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS imports (name TEXT PRIMARY KEY, at INTEGER NOT NULL);
  CREATE TABLE IF NOT EXISTS users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, data TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS templates (
    id TEXT PRIMARY KEY, account TEXT NOT NULL, name TEXT NOT NULL, text TEXT NOT NULL, updated_at INTEGER NOT NULL, updated_by TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS templates_by_account ON templates (account);
  CREATE TABLE IF NOT EXISTS sent (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, account TEXT, user TEXT NOT NULL, source TEXT NOT NULL, recipient TEXT NOT NULL,
    name TEXT NOT NULL, text TEXT NOT NULL, media_kind TEXT, media_name TEXT, ok INTEGER NOT NULL, error TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sent_by_time ON sent (at, account, source, ok, user, recipient);
  CREATE INDEX IF NOT EXISTS sent_by_account ON sent (account, at, source, ok, user, recipient);
  CREATE TABLE IF NOT EXISTS audit (
    id INTEGER PRIMARY KEY, at INTEGER NOT NULL, actor TEXT NOT NULL, action TEXT NOT NULL, detail TEXT NOT NULL, ip TEXT NOT NULL, ok INTEGER NOT NULL
  );
`;

/**
 * The database shared by all accounts: users, message templates, the sent log and the audit log.
 * Without a file it lives in memory only.
 */
export class AppDb {
  constructor(file = ':memory:') {
    this.file = file;
    this.db = openDatabase(file, SCHEMA);
    this.statements = new Map();
    this.closed = false;
  }

  /** A prepared statement, reused when the same text is asked for again. */
  sql(text) {
    if (!this.statements.has(text)) this.statements.set(text, this.db.prepare(text));
    return this.statements.get(text);
  }

  transaction(work) {
    return inTransaction(this.db, work);
  }

  hasImported(name) {
    return Boolean(this.sql('SELECT 1 FROM imports WHERE name = ?').get(name));
  }

  /** Take over data of an earlier version, once. */
  importOnce(name, work) {
    this.transaction(() => {
      if (this.hasImported(name)) return;
      work();
      this.sql('INSERT INTO imports (name, at) VALUES (?, ?)').run(name, Date.now());
    });
  }

  /** Take over a log file with one JSON entry per line, once. The file stays as a backup. */
  async importLines(name, file, insert) {
    if (!file || this.hasImported(name)) return;
    const entries = [];
    if (fs.existsSync(file)) {
      for await (const line of readline.createInterface({ input: fs.createReadStream(file, 'utf8'), crlfDelay: Infinity })) {
        try {
          const entry = JSON.parse(line);
          if (Number.isFinite(Date.parse(entry.at))) entries.push(entry);
        } catch {
          // Skip a line cut short by a crash.
        }
      }
    }
    this.importOnce(name, () => entries.forEach(insert));
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.db.close();
  }
}
