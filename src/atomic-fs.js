import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';

/**
 * Write a file atomically by writing to a temp sibling file and renaming into place,
 * preventing partial/corrupted JSON/state files if the process exits mid-write.
 * @param {string} filePath
 * @param {string | Buffer | Uint8Array} content
 * @param {BufferEncoding} [encoding='utf8']
 */
export async function atomicWriteFile(filePath, content, encoding = 'utf8') {
  const dir = path.dirname(filePath);
  await fs.mkdir(dir, { recursive: true });
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `.${base}.${process.pid}.${crypto.randomUUID().slice(0, 8)}.tmp`);

  try {
    if (typeof content === 'string') {
      await fs.writeFile(tmpPath, content, encoding);
    } else {
      await fs.writeFile(tmpPath, content);
    }
    await fs.rename(tmpPath, filePath);
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
}

/**
 * Atomically serialize a JSON value with trailing newline.
 * @param {string} filePath
 * @param {unknown} value
 * @param {number} [space=2]
 */
export async function atomicWriteJson(filePath, value, space = 2) {
  const text = space > 0 ? `${JSON.stringify(value, null, space)}\n` : `${JSON.stringify(value)}\n`;
  await atomicWriteFile(filePath, text, 'utf8');
}
