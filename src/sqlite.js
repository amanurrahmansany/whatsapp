import fs from 'node:fs';
import path from 'node:path';

let DatabaseSync = null;

/** Built into Node.js. Loading it prints an "experimental" warning that says nothing to whoever runs the gateway. */
function loadSqlite() {
  if (DatabaseSync) return DatabaseSync;
  const { emitWarning } = process;
  process.emitWarning = (warning, ...rest) => {
    if (!String(warning).includes('SQLite')) emitWarning.call(process, warning, ...rest);
  };
  try {
    ({ DatabaseSync } = process.getBuiltinModule?.('node:sqlite') || {});
  } finally {
    process.emitWarning = emitWarning;
  }
  if (!DatabaseSync) throw new Error('Node.js 22.13 or newer is required.');
  return DatabaseSync;
}

/** Open or create a database that only the current system user can read. `schema` must be safe to run every time. */
export function openDatabase(file, schema) {
  const Database = loadSqlite();
  const inMemory = file === ':memory:';
  if (!inMemory) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.closeSync(fs.openSync(file, 'a', 0o600));
  }
  const db = new Database(file);
  try {
    db.exec(`PRAGMA busy_timeout = 3000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; ${schema}`);
  } catch (err) {
    db.close();
    throw err;
  }
  return db;
}

/** Run `work` completely or not at all. */
export function inTransaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // The failed statement already ended the transaction.
    }
    throw err;
  }
}
