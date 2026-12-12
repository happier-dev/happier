import { resolve } from 'node:path';

/** Metro's file-map change batches contain iterable [relativePath, metadata] pairs. */
export function readMetroFileChanges({ rootDir, changes }) {
  const files = [];
  for (const [type, entries] of [
    ['add', changes.addedFiles],
    ['change', changes.modifiedFiles],
    ['delete', changes.removedFiles],
  ]) {
    for (const [path] of entries) files.push({ filePath: resolve(rootDir, path), type });
  }
  return files;
}
