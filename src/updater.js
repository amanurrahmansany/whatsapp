import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_PATH = path.join(ROOT_DIR, 'package.json');

/**
 * Parse a GitHub repository slug or HTTPS/SSH URL into normalized `owner/repo` format.
 * @param {string} input
 * @returns {string}
 */
export function parseGitHubRepo(input) {
  const raw = String(input || '').trim();
  if (!raw) return '';
  if (/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(raw)) {
    return raw.replace(/\.git$/i, '');
  }
  const urlMatch = /github\.com[:/]([A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/i.exec(raw);
  return urlMatch ? urlMatch[1] : '';
}

/**
 * Compare two semantic version strings (e.g., `1.0.1` vs `v1.0.0`).
 * Returns `1` if `a > b`, `-1` if `a < b`, or `0` if equal.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function compareSemver(a, b) {
  const clean = (val) => String(val || '').trim().replace(/^v/i, '').split('-')[0].split('.').map((n) => Number.parseInt(n, 10) || 0);
  const pa = clean(a);
  const pb = clean(b);
  const len = Math.max(pa.length, pb.length, 3);
  for (let i = 0; i < len; i += 1) {
    const va = pa[i] || 0;
    const vb = pb[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

/**
 * Read package metadata from `package.json`.
 * @param {string} [pkgPath=PKG_PATH]
 */
export function readPackageMeta(pkgPath = PKG_PATH) {
  try {
    const raw = fs.readFileSync(pkgPath, 'utf8');
    const pkg = JSON.parse(raw);
    const repoUrl = typeof pkg.repository === 'string' ? pkg.repository : pkg.repository?.url || '';
    return {
      name: String(pkg.name || 'rabopnik-whatsapp-gateway'),
      version: String(pkg.version || '1.0.0'),
      description: String(pkg.description || ''),
      repositoryRepo: parseGitHubRepo(repoUrl),
    };
  } catch {
    return {
      name: 'rabopnik-whatsapp-gateway',
      version: '1.0.0',
      description: '',
      repositoryRepo: '',
    };
  }
}

/**
 * Check GitHub Releases (with fallback to `package.json` on default branch)
 * or a custom `UPDATE_MANIFEST_URL` for newer versions.
 * @param {object} options
 * @param {string} options.currentVersion
 * @param {string} [options.githubRepo]
 * @param {string} [options.githubToken]
 * @param {string} [options.updateManifestUrl]
 * @param {typeof fetch} [options.fetchFn]
 */
export async function checkForUpdates({
  currentVersion,
  githubRepo = '',
  githubToken = '',
  updateManifestUrl = '',
  fetchFn = globalThis.fetch,
} = {}) {
  const pkgMeta = readPackageMeta();
  const baseVersion = currentVersion || pkgMeta.version;
  const repoSlug = parseGitHubRepo(githubRepo || pkgMeta.repositoryRepo);

  if (updateManifestUrl) {
    const res = await fetchFn(updateManifestUrl, {
      headers: { Accept: 'application/json', 'User-Agent': 'RABOPNIK-WhatsApp-Gateway' },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) {
      throw new Error(`Manifest check failed (HTTP ${res.status})`);
    }
    const manifest = await res.json();
    const latestVersion = String(manifest?.version || baseVersion).replace(/^v/i, '');
    return {
      configured: true,
      source: 'manifest',
      githubRepo: repoSlug || null,
      currentVersion: baseVersion,
      latestVersion,
      updateAvailable: compareSemver(latestVersion, baseVersion) > 0,
      releaseNotes: String(manifest?.notes || manifest?.releaseNotes || ''),
      publishedAt: manifest?.publishedAt || null,
      downloadUrl: manifest?.zipUrl || manifest?.downloadUrl || null,
      htmlUrl: manifest?.htmlUrl || null,
    };
  }

  if (!repoSlug) {
    return {
      configured: false,
      source: null,
      githubRepo: null,
      currentVersion: baseVersion,
      latestVersion: baseVersion,
      updateAvailable: false,
      releaseNotes: '',
      publishedAt: null,
      downloadUrl: null,
      htmlUrl: null,
    };
  }

  const headers = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'RABOPNIK-WhatsApp-Gateway',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  if (githubToken) {
    headers.Authorization = `Bearer ${githubToken}`;
  }

  const releaseUrl = `https://api.github.com/repos/${repoSlug}/releases/latest`;
  const relRes = await fetchFn(releaseUrl, {
    headers,
    signal: AbortSignal.timeout(10_000),
  });

  if (relRes.ok) {
    const rel = await relRes.json();
    const latestVersion = String(rel.tag_name || rel.name || baseVersion).replace(/^v/i, '');
    const assets = Array.isArray(rel.assets) ? rel.assets : [];
    const zipAsset = assets.find((a) => String(a.name || '').toLowerCase().endsWith('.zip'));
    return {
      configured: true,
      source: 'github_release',
      githubRepo: repoSlug,
      currentVersion: baseVersion,
      latestVersion,
      updateAvailable: compareSemver(latestVersion, baseVersion) > 0,
      releaseNotes: String(rel.body || ''),
      publishedAt: rel.published_at || null,
      downloadUrl: zipAsset ? zipAsset.url : rel.zipball_url,
      isApiAsset: Boolean(zipAsset),
      htmlUrl: rel.html_url || `https://github.com/${repoSlug}/releases`,
    };
  }

  if (relRes.status === 404) {
    // Fallback: inspect default branch package.json if repo exists without GitHub Releases yet.
    const pkgRes = await fetchFn(`https://api.github.com/repos/${repoSlug}/contents/package.json`, {
      headers: { ...headers, Accept: 'application/vnd.github.raw+json' },
      signal: AbortSignal.timeout(10_000),
    });
    if (pkgRes.ok) {
      const remotePkg = await pkgRes.json();
      const latestVersion = String(remotePkg?.version || baseVersion).replace(/^v/i, '');
      return {
        configured: true,
        source: 'github_branch',
        githubRepo: repoSlug,
        currentVersion: baseVersion,
        latestVersion,
        updateAvailable: compareSemver(latestVersion, baseVersion) > 0,
        releaseNotes: 'GitHub branch update available',
        publishedAt: null,
        downloadUrl: `https://api.github.com/repos/${repoSlug}/zipball`,
        isApiAsset: false,
        htmlUrl: `https://github.com/${repoSlug}`,
      };
    }
    throw new Error(`GitHub repository "${repoSlug}" not found or requires GITHUB_UPDATE_TOKEN (HTTP 404).`);
  }

  throw new Error(`GitHub update check failed (HTTP ${relRes.status}).`);
}
