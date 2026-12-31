import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkForUpdates, readPackageMeta } from './updater.js';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const UPDATE_SCRIPT_PATH = path.join(ROOT_DIR, 'scripts', 'update-gateway.ps1');

/**
 * Spawn the safe Windows PowerShell updater script in detached non-interactive mode.
 */
export function spawnWindowsUpdater() {
  if (process.platform !== 'win32') {
    throw new Error('Automatic in-place update script currently supports Windows only. Run "git pull" and restart manually.');
  }
  const child = spawn(
    'powershell.exe',
    ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', UPDATE_SCRIPT_PATH, '-NonInteractive', '-Restart'],
    {
      cwd: ROOT_DIR,
      detached: true,
      stdio: 'ignore',
    },
  );
  child.unref();
  return { pid: child.pid || null };
}

/**
 * Background zero-click auto-updater that periodically checks for releases/manifest updates
 * and automatically installs & restarts only when send queues are idle.
 */
export function createAutoUpdater({
  config = {},
  currentVersion,
  queue = null,
  memberAddQueue = null,
  checkUpdatesFn = checkForUpdates,
  applyUpdateFn = spawnWindowsUpdater,
  initialDelayMs = 12_000,
  intervalMs = config.autoUpdateIntervalMs ?? 6 * 60 * 60 * 1000,
  busyRetryMs = 30_000,
} = {}) {
  const pkgMeta = readPackageMeta();
  const version = currentVersion || pkgMeta.version;
  const listeners = new Set();

  let timer = null;
  let initialTimer = null;
  let busyTimer = null;
  let started = false;
  let running = false;

  const status = {
    enabled: config.autoUpdate !== false,
    state: 'idle',
    currentVersion: version,
    latestVersion: version,
    updateAvailable: false,
    lastCheckedAt: null,
    lastError: null,
    pid: null,
  };

  const emit = () => {
    for (const listener of Array.from(listeners)) {
      try {
        listener(getStatus());
      } catch {
        // Ignore subscriber listener errors
      }
    }
  };

  const getStatus = () => ({ ...status });

  const scheduleBusyRetry = () => {
    if (!started || busyTimer) return;
    busyTimer = setTimeout(() => {
      busyTimer = null;
      void runOnce();
    }, busyRetryMs);
    busyTimer.unref?.();
  };

  async function isWorkloadBusy() {
    const pendingMsgs = Number(queue?.getStats?.().pending || 0);
    if (pendingMsgs > 0) return true;
    if (typeof memberAddQueue?.getStatus === 'function') {
      const addStatus = await memberAddQueue.getStatus();
      if (addStatus?.running) return true;
    }
    return false;
  }

  async function runOnce() {
    if (running || status.state === 'installing') return getStatus();
    running = true;
    status.state = 'checking';
    status.lastError = null;
    emit();

    try {
      const result = await checkUpdatesFn({
        currentVersion: version,
        githubRepo: config.githubRepo,
        githubToken: config.githubToken,
        updateManifestUrl: config.updateManifestUrl,
      });

      status.lastCheckedAt = new Date().toISOString();
      status.latestVersion = result.latestVersion || version;
      status.updateAvailable = Boolean(result.updateAvailable);

      if (!result.configured) {
        status.state = 'unconfigured';
        emit();
        return getStatus();
      }

      if (!result.updateAvailable) {
        status.state = 'up_to_date';
        emit();
        return getStatus();
      }

      if (config.autoUpdate === false) {
        status.state = 'available';
        emit();
        return getStatus();
      }

      if (await isWorkloadBusy()) {
        status.state = 'deferred_busy';
        emit();
        scheduleBusyRetry();
        return getStatus();
      }

      status.state = 'installing';
      emit();
      console.log(`[RABOPNIK Updater] New update v${status.latestVersion} detected. Installing automatically...`);
      const launched = await applyUpdateFn(result);
      status.pid = launched?.pid || null;
      emit();
      return getStatus();
    } catch (err) {
      status.lastCheckedAt = new Date().toISOString();
      status.state = 'error';
      status.lastError = err?.message || String(err);
      emit();
      return getStatus();
    } finally {
      running = false;
    }
  }

  function start() {
    if (started) return;
    started = true;
    if (config.autoUpdate === false) {
      status.state = 'disabled';
      return;
    }
    initialTimer = setTimeout(() => {
      initialTimer = null;
      void runOnce();
    }, initialDelayMs);
    initialTimer.unref?.();

    timer = setInterval(() => {
      void runOnce();
    }, intervalMs);
    timer.unref?.();
  }

  function stop() {
    started = false;
    if (initialTimer) {
      clearTimeout(initialTimer);
      initialTimer = null;
    }
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (busyTimer) {
      clearTimeout(busyTimer);
      busyTimer = null;
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return () => {};
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    start,
    stop,
    runOnce,
    getStatus,
    subscribe,
  };
}
