import { lstat, mkdir, mkdtemp, rename, rm, rmdir } from 'node:fs/promises';
import { join } from 'node:path';

/** The caller holds dependency replacement custody. Originals are moved,
 * never copied or mutated, and survive a failed restoration in the holder. */
export async function withTemporaryDependencyModules({
  repoDir, scopeDirs, stage, replace = false, signal, log = message => console.error(message),
}, consume) {
  const entries = [];
  for (const dir of scopeDirs) {
    const target = join(repoDir, dir, 'node_modules');
    const existing = await lstat(target).catch(error => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    if (existing && !replace) return false;
    entries.push({ dir, target, existing, held: null, mounted: false });
  }
  const holding = join(repoDir, '.happier');
  await mkdir(holding, { recursive: true });
  const staging = await mkdtemp(join(holding, 'dependency-view-'));
  try {
    signal?.throwIfAborted();
    await stage(staging);
    for (const [index, entry] of entries.entries()) {
      signal?.throwIfAborted();
      if (entry.existing) {
        const held = join(staging, `.held-${index}`);
        await rename(entry.target, held);
        entry.held = held;
      }
      await rename(join(staging, entry.dir, 'node_modules'), entry.target);
      entry.mounted = true;
    }
    return await consume();
  } finally {
    let restored = true;
    for (const entry of entries.toReversed()) {
      try {
        if (entry.mounted) await rm(entry.target, { recursive: true, force: true });
        if (entry.held) await rename(entry.held, entry.target);
      } catch (error) {
        restored = false;
        log(`[dev-targets] dependency view cleanup failed for ${entry.target}; originals remain at ${entry.held ?? staging}: ${error.message}`);
      }
    }
    // Never recursively delete a holder whose original installation could
    // not be restored. Cleanup cannot replace the payload's result.
    try {
      if (restored) await rm(staging, { recursive: true, force: true });
      else await rmdir(staging);
    } catch (error) {
      log(`[dev-targets] dependency view holder remains at ${staging}: ${error.message}`);
    }
  }
}
