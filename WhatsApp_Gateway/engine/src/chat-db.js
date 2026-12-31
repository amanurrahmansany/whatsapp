import fs from 'node:fs';
import { inTransaction, openDatabase } from './sqlite.js';

const upsert = (table, columns, key) => `INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
  ON CONFLICT (${key}) DO UPDATE SET ${columns.map((c) => `${c} = excluded.${c}`).join(', ')}`;

/**
 * The chat history of one WhatsApp account in an SQLite file. The file is created with the first write.
 * Messages are separate rows, so a new message writes one row and not the whole history.
 */
export class ChatDb {
  constructor(file) {
    this.file = file;
    this.db = null;
  }

  exists() {
    return Boolean(this.db) || fs.existsSync(this.file);
  }

  #open() {
    if (this.db) return this.db;
    const db = openDatabase(this.file, `
      CREATE TABLE IF NOT EXISTS chats (jid TEXT PRIMARY KEY, at INTEGER NOT NULL, data TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages (chat TEXT NOT NULL, id TEXT NOT NULL, at INTEGER NOT NULL, data TEXT NOT NULL, UNIQUE (chat, id));
      CREATE TABLE IF NOT EXISTS items (kind TEXT NOT NULL, key TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (kind, key));
    `);
    this.sql = {
      putChat: db.prepare(upsert('chats', ['jid', 'at', 'data'], 'jid')),
      deleteChat: db.prepare('DELETE FROM chats WHERE jid = ?'),
      deleteMessages: db.prepare('DELETE FROM messages WHERE chat = ?'),
      putMessage: db.prepare(upsert('messages', ['chat', 'id', 'at', 'data'], 'chat, id')),
      deleteMessage: db.prepare('DELETE FROM messages WHERE chat = ? AND id = ?'),
      putItem: db.prepare(upsert('items', ['kind', 'key', 'data'], 'kind, key')),
      deleteItem: db.prepare('DELETE FROM items WHERE kind = ? AND key = ?'),
    };
    this.db = db;
    return db;
  }

  /** @returns {{ items: Array<{ kind: string, key: string, value: any }>, chats: object[] }} Chats are newest first, with their last messages. */
  read({ maxChats, maxMessages }) {
    const db = this.#open();
    const items = db.prepare('SELECT kind, key, data FROM items ORDER BY rowid').all()
      .map(({ kind, key, data }) => ({ kind, key, value: JSON.parse(data) }));
    const last = db.prepare('SELECT data FROM messages WHERE chat = ? ORDER BY at DESC, rowid DESC LIMIT ?');
    const chats = db.prepare('SELECT jid, data FROM chats ORDER BY at DESC LIMIT ?').all(maxChats)
      .map(({ jid, data }) => ({
        ...JSON.parse(data),
        jid,
        messages: last.all(jid, maxMessages).reverse().map((row) => JSON.parse(row.data)),
      }));
    return { items, chats };
  }

  /** Delete the messages beyond the newest ones of each chat. */
  trim(maxMessages) {
    this.#open().prepare(`DELETE FROM messages WHERE rowid IN (
      SELECT rowid FROM (SELECT rowid, row_number() OVER (PARTITION BY chat ORDER BY at DESC, rowid DESC) AS n FROM messages) WHERE n > ?
    )`).run(maxMessages);
  }

  /**
   * Write one set of changes, all or nothing. `null` as value or message deletes it.
   * @param {{ dropped: string[], chats: Array<{ chat: object, messages: Array<[string, object | null]> }>, items: Array<[string, string, any]> }} changes
   */
  write({ dropped, chats, items }) {
    const db = this.#open();
    const { sql } = this;
    inTransaction(db, () => {
      for (const jid of dropped) {
        sql.deleteMessages.run(jid);
        sql.deleteChat.run(jid);
      }
      for (const { chat, messages } of chats) {
        sql.putChat.run(chat.jid, Math.trunc(chat.lastMessageAt) || 0, JSON.stringify(chat));
        for (const [id, message] of messages) {
          if (message) sql.putMessage.run(chat.jid, id, Math.trunc(message.timestamp) || 0, JSON.stringify(message));
          else sql.deleteMessage.run(chat.jid, id);
        }
      }
      for (const [kind, key, value] of items) {
        if (value === null) sql.deleteItem.run(kind, key);
        else sql.putItem.run(kind, key, JSON.stringify(value));
      }
    });
  }

  close() {
    this.db?.close();
    this.db = null;
  }

  #files() {
    return ['', '-wal', '-shm'].map((suffix) => this.file + suffix);
  }

  destroy() {
    this.close();
    for (const file of this.#files()) fs.rmSync(file, { force: true, maxRetries: 5, retryDelay: 50 });
  }

  /** Keep an unreadable file for inspection and make room for a new one. */
  setAside() {
    this.close();
    const suffix = `.broken-${Date.now()}`;
    for (const file of this.#files()) {
      if (fs.existsSync(file)) fs.renameSync(file, file + suffix);
    }
  }
}
