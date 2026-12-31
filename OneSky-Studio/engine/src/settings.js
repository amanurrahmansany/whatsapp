import fs from 'node:fs/promises';
import { atomicWriteJson } from './atomic-fs.js';

/**
 * Load persisted runtime gateway settings (delay and daily limit) if present.
 * Returns an empty object when the file does not exist or cannot be parsed.
 * @param {string | undefined} settingsFile
 * @returns {Promise<{ minDelayMs?: number, maxDelayMs?: number, dailyLimit?: number }>}
 */
export async function loadRuntimeSettings(settingsFile) {
  if (!settingsFile) return {};
  try {
    const raw = await fs.readFile(settingsFile, 'utf8');
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return {};
    const out = {};
    const numericKeys = [
      'minDelayMs',
      'maxDelayMs',
      'dailyLimit',
      'memberAddMinDelayMs',
      'memberAddMaxDelayMs',
      'memberAddDailyLimit',
      'memberAddCooldownEvery',
      'memberAddCooldownMs',
    ];
    for (const key of numericKeys) {
      if (typeof parsed[key] === 'number' && Number.isFinite(parsed[key]) && parsed[key] >= 0) {
        out[key] = Math.round(parsed[key]);
      }
    }
    if (out.minDelayMs !== undefined && out.maxDelayMs !== undefined && out.maxDelayMs < out.minDelayMs) {
      out.maxDelayMs = out.minDelayMs;
    }
    if (
      out.memberAddMinDelayMs !== undefined
      && out.memberAddMaxDelayMs !== undefined
      && out.memberAddMaxDelayMs < out.memberAddMinDelayMs
    ) {
      out.memberAddMaxDelayMs = out.memberAddMinDelayMs;
    }
    return out;
  } catch {
    return {};
  }
}

/**
 * Persist runtime gateway settings to disk so delay and quota changes survive restarts.
 * Merges with existing saved keys so message settings and member-add settings do not overwrite each other.
 * @param {string | undefined} settingsFile
 * @param {Record<string, any>} settings
 */
export async function saveRuntimeSettings(settingsFile, settings) {
  if (!settingsFile) return;
  const existing = await loadRuntimeSettings(settingsFile);
  const payload = {
    ...existing,
    ...settings,
    updatedAt: new Date().toISOString(),
  };
  await atomicWriteJson(settingsFile, payload, 2);
}
