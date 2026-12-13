import { lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

/** A directory timestamp alone does not reflect writes to its existing children.
 * Never follow symlinks: retention owns the named tree, not linked data. */
export async function isDirectoryTreeOlderThan(path, cutoff) {
  const info = await lstat(path).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!info?.isDirectory() || info.mtimeMs > cutoff) return false;
  const entries = await readdir(path, { withFileTypes: true }).catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
  if (!entries) return false;
  for (const entry of entries) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) {
      if (!await isDirectoryTreeOlderThan(child, cutoff)) return false;
    } else {
      const childInfo = await lstat(child).catch(error => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (!childInfo || childInfo.mtimeMs > cutoff) return false;
    }
  }
  return true;
}
