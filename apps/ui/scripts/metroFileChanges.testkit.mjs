import { relative } from 'node:path';

export function metroFileChangeEvent(rootDir, { added = [], modified = [], removed = [] }) {
  const entries = paths => paths.map(path => [relative(rootDir, path), {}]);
  return {
    rootDir,
    changes: {
      addedFiles: entries(added),
      modifiedFiles: entries(modified),
      removedFiles: entries(removed),
    },
  };
}
