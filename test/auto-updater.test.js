import test from 'node:test';
import assert from 'node:assert/strict';
import { createAutoUpdater } from '../src/auto-updater.js';

test('createAutoUpdater installs updates automatically when queues are idle', async () => {
  const seenStates = [];
  let applied = null;

  const updater = createAutoUpdater({
    config: { autoUpdate: true, githubRepo: 'nipun-roy/rabopnik-whatsapp-gateway' },
    currentVersion: '1.0.0',
    queue: { getStats: () => ({ pending: 0 }) },
    memberAddQueue: { getStatus: async () => ({ running: false }) },
    checkUpdatesFn: async () => ({
      configured: true,
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.0.1',
      downloadUrl: 'https://updates.example.com/download',
    }),
    applyUpdateFn: async (info) => {
      applied = info.latestVersion;
      return { pid: 999 };
    },
  });

  const unsub = updater.subscribe((st) => seenStates.push(st.state));
  const status = await updater.runOnce();
  unsub();

  assert.equal(status.state, 'installing');
  assert.equal(status.latestVersion, '1.0.1');
  assert.equal(status.pid, 999);
  assert.equal(applied, '1.0.1');
  assert.deepEqual(seenStates, ['checking', 'installing', 'installing']);
});

test('createAutoUpdater defers while queue or memberAdd is busy, then retries when idle', async () => {
  let pendingMsgs = 2;
  let memberAddRunning = true;
  let applyCalls = 0;

  const updater = createAutoUpdater({
    config: { autoUpdate: true, githubRepo: 'nipun-roy/rabopnik-whatsapp-gateway' },
    currentVersion: '1.0.0',
    queue: { getStats: () => ({ pending: pendingMsgs }) },
    memberAddQueue: { getStatus: async () => ({ running: memberAddRunning }) },
    busyRetryMs: 25,
    initialDelayMs: 5000,
    checkUpdatesFn: async () => ({
      configured: true,
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.0.2',
    }),
    applyUpdateFn: async () => {
      applyCalls += 1;
      return { pid: 777 };
    },
  });

  updater.start();
  const first = await updater.runOnce();
  assert.equal(first.state, 'deferred_busy');
  assert.equal(applyCalls, 0);

  pendingMsgs = 0;
  memberAddRunning = false;
  await new Promise((resolve) => setTimeout(resolve, 60));

  updater.stop();
  assert.equal(applyCalls, 1);
  assert.equal(updater.getStatus().state, 'installing');
});

test('createAutoUpdater only notifies when autoUpdate is disabled and isolates check errors', async () => {
  let applyCalls = 0;
  const manualOnly = createAutoUpdater({
    config: { autoUpdate: false, updateManifestUrl: 'https://updates.example.com/manifest.json' },
    currentVersion: '1.0.0',
    checkUpdatesFn: async () => ({
      configured: true,
      updateAvailable: true,
      currentVersion: '1.0.0',
      latestVersion: '1.1.0',
    }),
    applyUpdateFn: async () => {
      applyCalls += 1;
      return { pid: 1 };
    },
  });

  const st1 = await manualOnly.runOnce();
  assert.equal(st1.state, 'available');
  assert.equal(applyCalls, 0);

  const failing = createAutoUpdater({
    config: { autoUpdate: true, githubRepo: 'nipun-roy/rabopnik-whatsapp-gateway' },
    currentVersion: '1.0.0',
    checkUpdatesFn: async () => {
      throw new Error('Network offline');
    },
  });
  const st2 = await failing.runOnce();
  assert.equal(st2.state, 'error');
  assert.equal(st2.lastError, 'Network offline');
});
