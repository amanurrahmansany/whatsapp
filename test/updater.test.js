import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { checkForUpdates, compareSemver, parseGitHubRepo, readPackageMeta } from '../src/updater.js';

test('parseGitHubRepo normalizes slugs, HTTPS URLs, and SSH URLs', () => {
  assert.equal(parseGitHubRepo('nipun/rabopnik-whatsapp-gateway'), 'nipun/rabopnik-whatsapp-gateway');
  assert.equal(parseGitHubRepo('https://github.com/nipun/rabopnik-whatsapp-gateway.git'), 'nipun/rabopnik-whatsapp-gateway');
  assert.equal(parseGitHubRepo('https://github.com/nipun/rabopnik-whatsapp-gateway/'), 'nipun/rabopnik-whatsapp-gateway');
  assert.equal(parseGitHubRepo('git@github.com:nipun/rabopnik-whatsapp-gateway.git'), 'nipun/rabopnik-whatsapp-gateway');
  assert.equal(parseGitHubRepo('not-a-repo'), '');
  assert.equal(parseGitHubRepo(''), '');
});

test('compareSemver compares major/minor/patch versions accurately', () => {
  assert.equal(compareSemver('1.0.1', '1.0.0'), 1);
  assert.equal(compareSemver('v1.2.0', '1.1.9'), 1);
  assert.equal(compareSemver('1.0.0', 'v1.0.0'), 0);
  assert.equal(compareSemver('1.0.0-beta.1', '1.0.1'), -1);
});

test('readPackageMeta reads repository package.json and falls back safely', async () => {
  const meta = readPackageMeta();
  assert.equal(meta.name, 'rabopnik-whatsapp-gateway');
  assert.match(meta.version, /^\d+\.\d+\.\d+/);

  const missingMeta = readPackageMeta(path.join(os.tmpdir(), `nonexistent-${Date.now()}.json`));
  assert.equal(missingMeta.version, '1.0.0');

  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'rabopnik-pkg-'));
  try {
    const customPkg = path.join(tmpDir, 'package.json');
    await fs.writeFile(customPkg, JSON.stringify({
      name: 'custom-pkg',
      version: '2.3.4',
      repository: { url: 'git+https://github.com/acme/rabopnik-gw.git' },
    }));
    const parsed = readPackageMeta(customPkg);
    assert.equal(parsed.version, '2.3.4');
    assert.equal(parsed.repositoryRepo, 'acme/rabopnik-gw');
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('checkForUpdates handles unconfigured repo, custom manifest, GitHub releases, branch fallback, and errors', async () => {
  const unconfigured = await checkForUpdates({ currentVersion: '1.0.0', githubRepo: '' });
  assert.equal(unconfigured.configured, false);
  assert.equal(unconfigured.updateAvailable, false);

  const manifestResult = await checkForUpdates({
    currentVersion: '1.0.0',
    updateManifestUrl: 'https://updates.example.com/manifest.json',
    fetchFn: async () => new Response(JSON.stringify({
      version: 'v1.2.0',
      zipUrl: 'https://updates.example.com/rabopnik-v1.2.0.zip',
      notes: 'Bug fixes',
    }), { status: 200 }),
  });
  assert.equal(manifestResult.configured, true);
  assert.equal(manifestResult.source, 'manifest');
  assert.equal(manifestResult.latestVersion, '1.2.0');
  assert.equal(manifestResult.updateAvailable, true);
  assert.equal(manifestResult.downloadUrl, 'https://updates.example.com/rabopnik-v1.2.0.zip');

  const seenHeaders = [];
  const releaseResult = await checkForUpdates({
    currentVersion: '1.0.0',
    githubRepo: 'https://github.com/owner/repo.git',
    githubToken: 'ghp_secret',
    fetchFn: async (_url, opts) => {
      seenHeaders.push(opts.headers);
      return new Response(JSON.stringify({
        tag_name: 'v1.5.0',
        body: 'Added new controls',
        published_at: '2026-12-15T12:00:00Z',
        html_url: 'https://github.com/owner/repo/releases/tag/v1.5.0',
        assets: [
          { name: 'notes.txt', url: 'https://api.github.com/repos/owner/repo/releases/assets/1' },
          { name: 'RABOPNIK-WhatsApp-Gateway-Setup.zip', url: 'https://api.github.com/repos/owner/repo/releases/assets/2' },
        ],
      }), { status: 200 });
    },
  });
  assert.equal(seenHeaders[0].Authorization, 'Bearer ghp_secret');
  assert.equal(releaseResult.source, 'github_release');
  assert.equal(releaseResult.updateAvailable, true);
  assert.equal(releaseResult.isApiAsset, true);
  assert.equal(releaseResult.downloadUrl, 'https://api.github.com/repos/owner/repo/releases/assets/2');

  let calls = 0;
  const branchResult = await checkForUpdates({
    currentVersion: '1.0.0',
    githubRepo: 'owner/repo',
    fetchFn: async (url) => {
      calls += 1;
      if (url.endsWith('/releases/latest')) {
        return new Response('Not Found', { status: 404 });
      }
      return new Response(JSON.stringify({ version: '1.0.1' }), { status: 200 });
    },
  });
  assert.equal(calls, 2);
  assert.equal(branchResult.source, 'github_branch');
  assert.equal(branchResult.updateAvailable, true);
  assert.equal(branchResult.downloadUrl, 'https://api.github.com/repos/owner/repo/zipball');

  await assert.rejects(
    () => checkForUpdates({
      currentVersion: '1.0.0',
      githubRepo: 'owner/private-repo',
      fetchFn: async () => new Response('Not Found', { status: 404 }),
    }),
    /not found or requires GITHUB_UPDATE_TOKEN/i,
  );
});
