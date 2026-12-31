import fs from 'node:fs/promises';
import { atomicWriteJson } from './atomic-fs.js';

const PREDEFINED_WA_LABELS = {
  0: 'New customer',
  1: 'New order',
  2: 'Pending payment',
  3: 'Paid',
  4: 'Order complete',
};

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'from',
  'this',
  'that',
  'your',
  'our',
  'all',
  'new',
  'group',
  'groups',
  'grp',
  'chat',
  'chats',
  'list',
  'lists',
  'official',
  'whatsapp',
  'team',
  'club',
  'bd',
  'ltd',
  'pvt',
  'inc',
  'গ্রুপ',
  'এবং',
  'নতুন',
  'সব',
]);

/**
 * Normalize a group or chat JID consistently for comparisons.
 * @param {string} jid
 * @returns {string}
 */
export function normalizeChatJid(jid) {
  return String(jid || '').trim().toLowerCase();
}

/**
 * File-backed persistence store for synced WhatsApp Lists & Business Labels (`data/wa-lists.json`).
 */
export class WhatsAppListsStore {
  /**
   * @param {string | null} [filePath=null]
   */
  constructor(filePath = null) {
    this.filePath = filePath || null;
    this._syncedOnce = false;
    /** @type {Map<string, { id: string, name: string, color: number | null, predefinedId: string | null, deleted: boolean, chatIds: Set<string> }>} */
    this._lists = new Map();
    this._loaded = false;
    this._writeQueue = Promise.resolve();
  }

  async load() {
    if (this._loaded) return;
    this._loaded = true;
    if (!this.filePath) return;
    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      const parsed = JSON.parse(raw);
      this._syncedOnce = Boolean(parsed?.syncedOnce);
      const rows = Array.isArray(parsed?.lists) ? parsed.lists : [];
      for (const row of rows) {
        const id = String(row?.id || '').trim();
        if (!id) continue;
        this._lists.set(id, {
          id,
          name: String(row?.name || '').trim(),
          color: typeof row?.color === 'number' ? row.color : null,
          predefinedId: row?.predefinedId ? String(row.predefinedId) : null,
          deleted: Boolean(row?.deleted),
          chatIds: new Set(
            Array.isArray(row?.chatIds)
              ? row.chatIds.map((c) => String(c || '').trim()).filter(Boolean)
              : []
          ),
        });
      }
    } catch {
      // Missing or invalid file starts cleanly empty.
    }
  }

  _enqueuePersist() {
    if (!this.filePath) return Promise.resolve();
    const snapshot = {
      syncedOnce: this._syncedOnce,
      updatedAt: new Date().toISOString(),
      lists: Array.from(this._lists.values()).map((entry) => ({
        id: entry.id,
        name: entry.name,
        color: entry.color,
        predefinedId: entry.predefinedId,
        deleted: entry.deleted,
        chatIds: Array.from(entry.chatIds),
      })),
    };
    const next = this._writeQueue.then(async () => {
      await atomicWriteJson(this.filePath, snapshot, 2);
    });
    this._writeQueue = next.catch(() => {});
    return next;
  }

  isSyncedOnce() {
    return this._syncedOnce;
  }

  async markSyncedOnce() {
    await this.load();
    this._syncedOnce = true;
    await this._enqueuePersist();
  }

  /**
   * Apply a Baileys `labels.edit` event.
   * @param {{ id?: string, name?: string, color?: number, deleted?: boolean, predefinedId?: string | number }} label
   */
  applyLabelEdit(label) {
    const id = String(label?.id || '').trim();
    if (!id) return null;

    const existing = this._lists.get(id) || {
      id,
      name: '',
      color: null,
      predefinedId: null,
      deleted: false,
      chatIds: new Set(),
    };

    const predefinedId = label?.predefinedId !== undefined && label?.predefinedId !== null
      ? String(label.predefinedId)
      : existing.predefinedId;
    const rawName = typeof label?.name === 'string' ? label.name.trim() : '';
    const fallbackName = predefinedId && PREDEFINED_WA_LABELS[predefinedId]
      ? PREDEFINED_WA_LABELS[predefinedId]
      : '';
    const name = rawName || existing.name || fallbackName;
    const deleted = Boolean(label?.deleted);

    existing.name = name;
    existing.color = typeof label?.color === 'number' ? label.color : existing.color;
    existing.predefinedId = predefinedId;
    existing.deleted = deleted;

    this._lists.set(id, existing);
    void this._enqueuePersist();
    return existing;
  }

  /**
   * Apply a Baileys `labels.association` event.
   * @param {{ type?: 'add' | 'remove', association?: { type?: string, chatId?: string, labelId?: string, messageId?: string } }} event
   */
  applyLabelAssociation(event) {
    const assoc = event?.association;
    if (!assoc || assoc.messageId) return;
    const labelId = String(assoc.labelId || '').trim();
    const chatId = String(assoc.chatId || '').trim();
    if (!labelId || !chatId) return;

    let entry = this._lists.get(labelId);
    if (!entry) {
      entry = {
        id: labelId,
        name: '',
        color: null,
        predefinedId: null,
        deleted: false,
        chatIds: new Set(),
      };
      this._lists.set(labelId, entry);
    }

    if (event.type === 'remove') {
      for (const existingChat of entry.chatIds) {
        if (normalizeChatJid(existingChat) === normalizeChatJid(chatId)) {
          entry.chatIds.delete(existingChat);
        }
      }
    } else {
      const normalizedNew = normalizeChatJid(chatId);
      const alreadyExists = Array.from(entry.chatIds).some((c) => normalizeChatJid(c) === normalizedNew);
      if (!alreadyExists) {
        entry.chatIds.add(chatId);
      }
    }

    void this._enqueuePersist();
  }

  /**
   * Return all active non-deleted WhatsApp Lists / Business Labels.
   */
  getLists() {
    const out = [];
    for (const entry of this._lists.values()) {
      if (entry.deleted) continue;
      if (!entry.name) continue;
      out.push({
        id: entry.id,
        name: entry.name,
        color: entry.color,
        predefinedId: entry.predefinedId,
        chatIds: Array.from(entry.chatIds),
      });
    }
    return out.sort((a, b) => a.name.localeCompare(b.name));
  }

  async clear() {
    this._syncedOnce = false;
    this._lists.clear();
    this._loaded = true;
    await this._enqueuePersist();
  }
}

function tokenizeSubject(subject) {
  const clean = String(subject || '').trim();
  if (!clean) return { tokens: [], prefixPhrase: '' };

  const wordRe = /[\p{L}\p{N}][\p{L}\p{M}\p{N}]*/gu;
  const words = clean.match(wordRe) || [];
  const validWords = [];
  for (const raw of words) {
    const lower = raw.toLowerCase();
    if (/^\p{N}+$/u.test(lower)) continue;
    if (STOP_WORDS.has(lower)) continue;
    const isShortAcronym = raw.length === 2 && /^[A-Z]{2}$/.test(raw);
    if (lower.length < 3 && !isShortAcronym) continue;
    validWords.push(raw);
  }

  // Extract separator-bounded leading phrase (e.g. "Corporate VIP - Dhaka" -> "Corporate VIP")
  let prefixPhrase = '';
  const leadSegment = clean.split(/\s*[-|:/•—–()[\]]\s*/)[0]?.trim() || '';
  const leadWords = leadSegment.match(wordRe) || [];
  if (leadWords.length === 2) {
    const a = leadWords[0].toLowerCase();
    const b = leadWords[1].toLowerCase();
    if (!STOP_WORDS.has(a) && !STOP_WORDS.has(b) && !/^\p{N}+$/u.test(a) && !/^\p{N}+$/u.test(b)) {
      prefixPhrase = `${leadWords[0]} ${leadWords[1]}`;
    }
  }

  return { tokens: validWords, prefixPhrase };
}

function chooseDisplayLabel(variants) {
  let best = '';
  let bestCount = -1;
  for (const [display, count] of variants.entries()) {
    if (count > bestCount) {
      best = display;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Build automatic group lists from WhatsApp Lists/Labels, Communities, and shared group-name patterns.
 * @param {Array<{ id: string, subject?: string, isCommunity?: boolean, isCommunityAnnounce?: boolean, linkedParent?: string | null, isAdmin?: boolean }>} groups
 * @param {Array<{ id: string, name: string, color?: number | null, predefinedId?: string | null, chatIds?: string[] }>} [waLists=[]]
 */
export function buildAutoGroups(groups = [], waLists = []) {
  const safeGroups = Array.isArray(groups) ? groups : [];
  const groupByNormId = new Map();
  for (const g of safeGroups) {
    if (g?.id) {
      groupByNormId.set(normalizeChatJid(g.id), g);
    }
  }

  const autoGroups = [];
  const seenSignatures = new Set();

  // 1. WhatsApp Custom Lists & Business Labels (e.g. "corporate", "Favourites")
  for (const list of Array.isArray(waLists) ? waLists : []) {
    if (!list?.name) continue;
    const matchedGroupIds = [];
    const seenIds = new Set();
    for (const chatId of Array.isArray(list.chatIds) ? list.chatIds : []) {
      const matched = groupByNormId.get(normalizeChatJid(chatId));
      if (matched && !seenIds.has(matched.id)) {
        seenIds.add(matched.id);
        matchedGroupIds.push(matched.id);
      }
    }

    const totalChats = Array.isArray(list.chatIds) ? list.chatIds.length : 0;
    // Skip empty predefined WhatsApp Business system labels unless chats/groups are assigned.
    if (matchedGroupIds.length === 0 && (list.predefinedId || totalChats === 0)) {
      continue;
    }

    const sig = `${list.name.toLowerCase()}::${matchedGroupIds.slice().sort().join(',')}`;
    seenSignatures.add(sig);

    autoGroups.push({
      id: `walist:${list.id}`,
      name: list.name,
      source: 'whatsapp_list',
      color: typeof list.color === 'number' ? list.color : null,
      count: matchedGroupIds.length,
      totalChatCount: totalChats,
      groupIds: matchedGroupIds,
    });
  }

  // 2. WhatsApp Communities & Linked Subgroups
  const communityBuckets = new Map();
  for (const g of safeGroups) {
    const parentId = g.linkedParent || (g.isCommunity ? g.id : null);
    if (!parentId) continue;
    if (!communityBuckets.has(parentId)) {
      communityBuckets.set(parentId, new Set());
    }
    communityBuckets.get(parentId).add(g.id);
  }
  for (const [parentId, idSet] of communityBuckets.entries()) {
    if (idSet.size < 2 && !groupByNormId.get(normalizeChatJid(parentId))?.isCommunity) {
      continue;
    }
    const parentGroup = groupByNormId.get(normalizeChatJid(parentId));
    const name = parentGroup?.subject || 'Community';
    const groupIds = Array.from(idSet);
    const sig = `${name.toLowerCase()}::${groupIds.slice().sort().join(',')}`;
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);

    autoGroups.push({
      id: `community:${parentId}`,
      name,
      source: 'community',
      color: null,
      count: groupIds.length,
      totalChatCount: groupIds.length,
      groupIds,
    });
  }

  // 3. Name / Keyword Auto-Groups (shared meaningful words/prefixes across 2+ groups)
  /** @type {Map<string, { variants: Map<string, number>, groupIds: Set<string>, isPhrase: boolean }>} */
  const candidates = new Map();

  const registerCandidate = (rawTerm, groupId, isPhrase) => {
    const key = rawTerm.toLowerCase();
    let bucket = candidates.get(key);
    if (!bucket) {
      bucket = { variants: new Map(), groupIds: new Set(), isPhrase };
      candidates.set(key, bucket);
    }
    bucket.variants.set(rawTerm, (bucket.variants.get(rawTerm) || 0) + 1);
    bucket.groupIds.add(groupId);
  };

  for (const g of safeGroups) {
    if (!g?.id || !g?.subject) continue;
    const { tokens, prefixPhrase } = tokenizeSubject(g.subject);
    const seenTokensInGroup = new Set();
    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (seenTokensInGroup.has(lower)) continue;
      seenTokensInGroup.add(lower);
      registerCandidate(token, g.id, false);
    }
    if (prefixPhrase) {
      registerCandidate(prefixPhrase, g.id, true);
    }
  }

  // Deduplicate identical group sets (prefer multi-word phrase or longer keyword).
  const byGroupSet = new Map();
  for (const [key, bucket] of candidates.entries()) {
    const count = bucket.groupIds.size;
    if (count < 2) continue;

    const sortedIds = Array.from(bucket.groupIds).sort();
    const setKey = sortedIds.join(',');
    const display = chooseDisplayLabel(bucket.variants);
    const existing = byGroupSet.get(setKey);
    if (
      !existing ||
      (bucket.isPhrase && !existing.isPhrase) ||
      (bucket.isPhrase === existing.isPhrase && display.length > existing.name.length)
    ) {
      byGroupSet.set(setKey, {
        key,
        name: display,
        isPhrase: bucket.isPhrase,
        groupIds: sortedIds,
        count,
      });
    }
  }

  const nameGroups = Array.from(byGroupSet.values())
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, 15);

  for (const ng of nameGroups) {
    const sig = `${ng.name.toLowerCase()}::${ng.groupIds.join(',')}`;
    if (seenSignatures.has(sig)) continue;
    seenSignatures.add(sig);

    autoGroups.push({
      id: `name:${ng.key}`,
      name: ng.name,
      source: 'name',
      color: null,
      count: ng.count,
      totalChatCount: ng.count,
      groupIds: ng.groupIds,
    });
  }

  return autoGroups;
}
