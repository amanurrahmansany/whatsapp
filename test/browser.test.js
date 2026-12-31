import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { buildOpenCommand, listenWithPortFallback, resolveDashboardUrl } from '../src/browser.js';

test('resolveDashboardUrl maps wildcard bind hosts to 127.0.0.1', () => {
  assert.equal(resolveDashboardUrl({ host: '0.0.0.0', port: 3847 }), 'http://127.0.0.1:3847');
  assert.equal(resolveDashboardUrl({ host: '::', port: 4500 }), 'http://127.0.0.1:4500');
  assert.equal(resolveDashboardUrl({ host: '127.0.0.1', port: 3847 }), 'http://127.0.0.1:3847');
  assert.equal(resolveDashboardUrl({ host: 'localhost', port: 8080 }), 'http://localhost:8080');
});

test('buildOpenCommand returns OS-appropriate browser launch commands', () => {
  assert.deepEqual(buildOpenCommand('http://127.0.0.1:3847', 'win32'), {
    command: 'cmd.exe',
    args: ['/c', 'start', '', 'http://127.0.0.1:3847'],
  });
  assert.deepEqual(buildOpenCommand('http://127.0.0.1:3847', 'darwin'), {
    command: 'open',
    args: ['http://127.0.0.1:3847'],
  });
  assert.deepEqual(buildOpenCommand('http://127.0.0.1:3847', 'linux'), {
    command: 'xdg-open',
    args: ['http://127.0.0.1:3847'],
  });
});

test('listenWithPortFallback skips busy port and binds next available port cleanly', async () => {
  const blocker = http.createServer((_, res) => res.end('busy'));
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const busyPort = blocker.address().port;

  const app = http.createServer((_, res) => res.end('ok'));
  let fallbackSrv = null;
  try {
    const bound = await listenWithPortFallback(app, { port: busyPort, host: '127.0.0.1', maxAttempts: 10 });
    fallbackSrv = bound.server;
    assert.ok(bound.port > busyPort);
  } finally {
    await Promise.all([
      new Promise((resolve) => blocker.close(resolve)),
      fallbackSrv ? new Promise((resolve) => fallbackSrv.close(resolve)) : Promise.resolve(),
    ]);
  }
});
