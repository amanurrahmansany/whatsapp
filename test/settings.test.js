import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadRuntimeSettings, saveRuntimeSettings } from '../src/settings.js';

test('loadRuntimeSettings returns empty object for missing or invalid files', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-settings-test-'));
  try {
    assert.deepEqual(await loadRuntimeSettings(path.join(tmpDir, 'missing.json')), {});
    const badFile = path.join(tmpDir, 'bad.json');
    await fs.writeFile(badFile, '{not-json', 'utf8');
    assert.deepEqual(await loadRuntimeSettings(badFile), {});
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('saveRuntimeSettings persists settings and loadRuntimeSettings clamps maxDelayMs', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'wa-settings-test-'));
  const settingsFile = path.join(tmpDir, 'nested', 'settings.json');
  try {
    await saveRuntimeSettings(settingsFile, {
      minDelayMs: 5000,
      maxDelayMs: 8500,
      dailyLimit: 250,
    });
    const loaded = await loadRuntimeSettings(settingsFile);
    assert.deepEqual(loaded, {
      minDelayMs: 5000,
      maxDelayMs: 8500,
      dailyLimit: 250,
    });

    await fs.writeFile(settingsFile, JSON.stringify({ minDelayMs: 9000, maxDelayMs: 3000 }), 'utf8');
    const clamped = await loadRuntimeSettings(settingsFile);
    assert.equal(clamped.minDelayMs, 9000);
    assert.equal(clamped.maxDelayMs, 9000);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});
