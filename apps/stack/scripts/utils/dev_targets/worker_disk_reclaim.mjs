import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reclaimSourceBundles } from '../../build/build_source_runtime.mjs';
import { revisionInstallDir, withBaseLock } from '../../build/source_revision_install.mjs';
import { JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE } from '../proc/jsonOwnerFileLock.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';
import { reapHistoricalTempRoots } from './historical_temp_roots.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';
import { observeWorkerFilesystem, WORKER_DISK_RECLAIM_TARGET_BYTES } from './worker_disk_budget.mjs';

// P03 ruling 2026-12-23. The runners' own 48-hour retention keeps databases and
// agent logs, and mirror sync ignores `.project/logs`, so nothing else ends these.
const WORKER_RUN_LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

function reclaimRunLogs(repoDir) {
  const root = join(repoDir, '.project', 'logs', 'e2e');
  // `ui-playwright` holds one folder per run; it is not a run itself.
  const container = join(root, 'ui-playwright');
  let removed = 0;
  for (const parent of [root, container]) {
    if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) continue;
    const candidateNames = readdirSync(parent, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && join(parent, entry.name) !== container).map(entry => entry.name);
    removed += reapHistoricalTempRoots(parent, '/proc', { candidateNames, minimumAgeMs: WORKER_RUN_LOG_RETENTION_MS }).reclaimedRoots;
  }
  return removed;
}

/** One sweep of this worker, started by an admission that found it short of space. */
async function reclaimWorkerDisk({ repoDir, cacheBaseDir, revisionInstall }) {
  const hostRoot = resolveStacksStorageRoot({});
  // The admitted job has not pinned its published installation yet.
  const retainedPaths = revisionInstall?.identity ? [revisionInstallDir(revisionInstall.scratchRoot, revisionInstall.identity)] : [];
  const run = async () => {
    const free = () => observeWorkerFilesystem(cacheBaseDir).availableBytes;
    const before = free();
    let roots = reclaimRunLogs(repoDir);
    for (const stacksRoot of [resolveRemoteStackStorageDir(dirname(cacheBaseDir)), hostRoot]) {
      if (!existsSync(stacksRoot)) continue;
      const satisfied = () => observeWorkerFilesystem(stacksRoot).availableBytes >= WORKER_DISK_RECLAIM_TARGET_BYTES;
      if (satisfied()) continue;
      const { sharedRoots = [], revisions } = await reclaimSourceBundles({ stacksRoot, dryRun: false, retainedPaths, satisfied });
      roots += sharedRoots.length + (revisions?.bases.length ?? 0) + (revisions?.guestPayloads?.length ?? 0)
        + (revisions?.installs?.roots.length ?? 0);
    }
    const after = free();
    console.error(`[worker-disk] reclaimed roots=${roots} bytesFreed=${Math.max(0, after - before)} freeBytes=${after}`);
  };
  try { await withBaseLock(join(hostRoot, 'worker-disk-reclaim'), undefined, run, { wait: false }); }
  catch (error) { if (error.code !== JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE) throw error; }
}

await reclaimWorkerDisk(JSON.parse(process.argv[2]));
