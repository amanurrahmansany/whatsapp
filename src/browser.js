import { execFile } from 'node:child_process';

/**
 * Compute a browser-navigable localhost URL from server host and port.
 * Maps wildcard bind addresses (0.0.0.0, ::) to 127.0.0.1.
 * @param {{ host: string, port: number }} config
 * @returns {string}
 */
export function resolveDashboardUrl({ host, port }) {
  const normalizedHost = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return `http://${normalizedHost}:${port}`;
}

/**
 * Build the OS-specific command and arguments to open a URL in the default browser.
 * @param {string} url
 * @param {NodeJS.Platform} [platform=process.platform]
 * @returns {{ command: string, args: string[] }}
 */
export function buildOpenCommand(url, platform = process.platform) {
  if (platform === 'win32') {
    return { command: 'cmd.exe', args: ['/c', 'start', '', url] };
  }
  if (platform === 'darwin') {
    return { command: 'open', args: [url] };
  }
  return { command: 'xdg-open', args: [url] };
}

/**
 * Best-effort open of the given URL in the user's default browser.
 * Never throws or rejects if no GUI/browser is available.
 * @param {string} url
 */
export function openInBrowser(url) {
  const { command, args } = buildOpenCommand(url);
  try {
    const child = execFile(command, args, { windowsHide: true }, () => {});
    child.unref?.();
  } catch {
    // Ignore browser launch errors in headless environments.
  }
}

/**
 * Listen on preferred port and automatically fall back to the next free port
 * up to `maxAttempts` if `EADDRINUSE` occurs so sibling projects never conflict.
 * @param {import('express').Express} app
 * @param {{ port: number, host: string, maxAttempts?: number }} options
 * @returns {Promise<{ server: import('node:http').Server, port: number }>}
 */
export async function listenWithPortFallback(app, { port, host, maxAttempts = 20 }) {
  for (let offset = 0; offset < maxAttempts; offset += 1) {
    const candidatePort = port + offset;
    try {
      const server = await new Promise((resolve, reject) => {
        const srv = app.listen(candidatePort, host, () => resolve(srv));
        srv.once('error', reject);
      });
      const address = server.address();
      const boundPort = typeof address === 'object' && address?.port ? address.port : candidatePort;
      return { server, port: boundPort };
    } catch (err) {
      if (err?.code === 'EADDRINUSE' && offset + 1 < maxAttempts) {
        continue;
      }
      throw err;
    }
  }
  throw new Error(`No available port found starting at ${port}.`);
}
