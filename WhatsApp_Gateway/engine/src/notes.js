import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import { atomicWriteJson } from './atomic-fs.js';

/**
 * Parse a multiline group note body into unique trimmed group name/ID lines.
 * Blank lines and `#` comment lines are ignored.
 * @param {string} content
 * @returns {string[]}
 */
export function parseNoteLines(content) {
  if (typeof content !== 'string') return [];
  const seen = new Set();
  const lines = [];
  for (const rawLine of content.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const key = trimmed.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    lines.push(trimmed);
  }
  return lines;
}

function normalizeNoteInput(input) {
  const name = typeof input?.name === 'string' ? input.name.trim() : '';
  if (!name) {
    throw new Error('Note name is required.');
  }
  if (name.length > 100) {
    throw new Error('Note name must be 100 characters or fewer.');
  }

  let content = typeof input?.content === 'string' ? input.content : '';
  const groupNames = Array.isArray(input?.groupNames)
    ? input.groupNames.map((v) => String(v || '').trim()).filter(Boolean)
    : parseNoteLines(content);

  if (!content.trim() && groupNames.length > 0) {
    content = groupNames.join('\n');
  }

  const groupIds = Array.isArray(input?.groupIds)
    ? Array.from(new Set(input.groupIds.map((v) => String(v || '').trim()).filter(Boolean)))
    : [];

  const matchMode = input?.matchMode === 'keyword' ? 'keyword' : 'exact';

  return {
    name,
    content,
    groupNames: parseNoteLines(content),
    groupIds,
    matchMode,
  };
}

/**
 * File-backed store for saved WhatsApp group notes/presets (`data/group-notes.json`).
 */
export class GroupNotesStore {
  /**
   * @param {string} filePath
   */
  constructor(filePath) {
    this.filePath = filePath;
    this._writeQueue = Promise.resolve();
  }

  async _readAllRaw() {
    if (!this.filePath) return [];
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  async _writeAllRaw(notes) {
    if (!this.filePath) return;
    await atomicWriteJson(this.filePath, notes, 2);
  }

  _enqueueWrite(fn) {
    const next = this._writeQueue.then(fn, fn);
    this._writeQueue = next.catch(() => {});
    return next;
  }

  async list() {
    return this._readAllRaw();
  }

  async create(input) {
    const normalized = normalizeNoteInput(input);
    return this._enqueueWrite(async () => {
      const notes = await this._readAllRaw();
      const now = new Date().toISOString();
      const note = {
        id: crypto.randomUUID(),
        ...normalized,
        createdAt: now,
        updatedAt: now,
      };
      notes.push(note);
      await this._writeAllRaw(notes);
      return note;
    });
  }

  async update(id, input) {
    const normalized = normalizeNoteInput(input);
    return this._enqueueWrite(async () => {
      const notes = await this._readAllRaw();
      const idx = notes.findIndex((n) => n.id === id);
      if (idx === -1) return null;
      const updated = {
        ...notes[idx],
        ...normalized,
        updatedAt: new Date().toISOString(),
      };
      notes[idx] = updated;
      await this._writeAllRaw(notes);
      return updated;
    });
  }

  async clear() {
    return this._enqueueWrite(() => this._writeAllRaw([]));
  }

  async remove(id) {
    return this._enqueueWrite(async () => {
      const notes = await this._readAllRaw();
      const filtered = notes.filter((n) => n.id !== id);
      if (filtered.length === notes.length) return false;
      await this._writeAllRaw(filtered);
      return true;
    });
  }
}
