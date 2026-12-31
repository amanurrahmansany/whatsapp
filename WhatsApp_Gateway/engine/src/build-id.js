import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT_DIR, 'src');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');

function hashDirFiles(hash, dir, extFilter) {
  if (!fs.existsSync(dir)) return;
  const files = fs
    .readdirSync(dir)
    .filter(extFilter)
    .sort();
  for (const name of files) {
    hash.update(dir);
    hash.update('\0');
    hash.update(name);
    hash.update('\0');
    hash.update(fs.readFileSync(path.join(dir, name)));
    hash.update('\0');
  }
}

/**
 * Compute a deterministic short SHA-256 fingerprint across `src/*.js` and `public/*`.
 * Used by `/api/health` and the launcher script to detect stale running servers.
 * @param {string} [srcDir=SRC_DIR]
 * @param {string} [publicDir]
 * @returns {string}
 */
export function computeBuildId(srcDir = SRC_DIR, publicDir = srcDir === SRC_DIR ? PUBLIC_DIR : null) {
  const hash = crypto.createHash('sha256');
  hashDirFiles(hash, srcDir, (name) => name.endsWith('.js'));
  if (publicDir) {
    hashDirFiles(hash, publicDir, (name) => /\.(html|css|js|svg|png)$/i.test(name));
  }
  return hash.digest('hex').slice(0, 12);
}
