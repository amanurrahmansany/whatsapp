import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.js';

test('loadConfig provides sensible defaults', () => {
  const cfg = loadConfig({});
  assert.equal(cfg.port, 3847);
  assert.equal(cfg.host, '127.0.0.1');
  assert.equal(cfg.defaultCountryCode, '880');
  assert.equal(cfg.minDelayMs, 3500);
  assert.equal(cfg.maxDelayMs, 7500);
  assert.equal(cfg.dailyLimit, 500);
  assert.equal(cfg.autoUpdate, true);
  assert.equal(cfg.waLogLevel, 'error');
});

test('loadConfig clamps maxDelayMs to at least minDelayMs', () => {
  const cfg = loadConfig({
    PORT: '4040',
    MIN_DELAY_MS: '6000',
    MAX_DELAY_MS: '2000',
    DAILY_LIMIT: '0',
    DEFAULT_COUNTRY_CODE: '+880',
    AUTO_UPDATE: 'false',
  });
  assert.equal(cfg.port, 4040);
  assert.equal(cfg.minDelayMs, 6000);
  assert.equal(cfg.maxDelayMs, 6000);
  assert.equal(cfg.dailyLimit, 0);
  assert.equal(cfg.defaultCountryCode, '880');
  assert.equal(cfg.autoUpdate, false);
});
