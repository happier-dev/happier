import { chmod, lstat, readdir } from 'node:fs/promises';
import { join } from 'node:path';

// Let the filesystem worker pool overlap metadata requests without enqueueing
// the entire payload. Directories are still made accessible before descent.
const METADATA_BATCH_SIZE = 16;

// Runtime code is shared with native execution users; private state and scratch
// stay outside this tree. Never follow links or grant non-owner writes.
export async function publishRuntimePayloadPermissions(root: string): Promise<void> {
  const pending = [root];
  while (pending.length > 0) {
    const batch = pending.splice(-METADATA_BATCH_SIZE);
    const results = await Promise.allSettled(batch.map(async path => {
      const entry = await lstat(path);
      if (entry.isDirectory()) {
        if ((entry.mode & 0o7777) !== 0o755) await chmod(path, 0o755);
        return { path, names: await readdir(path) };
      }
      if (entry.isFile()) {
        const mode = (entry.mode & 0o111) === 0 ? 0o644 : 0o755;
        if ((entry.mode & 0o7777) !== mode) await chmod(path, mode);
      }
      return null;
    }));
    // Drain in-flight writes before the caller can roll back the staging path.
    for (const result of results) {
      if (result.status === 'rejected') throw result.reason;
      if (result.value) {
        const { path, names } = result.value;
        for (const name of names) pending.push(join(path, name));
      }
    }
  }
}
