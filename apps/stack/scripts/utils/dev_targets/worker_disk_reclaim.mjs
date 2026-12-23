import { existsSync, lstatSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reclaimSourceBundles } from '../../build/build_source_runtime.mjs';
import { withBaseLock } from '../../build/source_revision_install.mjs';
import { JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE } from '../proc/jsonOwnerFileLock.mjs';
import { RETAINED_QA_CUTS_ENV } from '../../stack/qa_green.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';
import { reapHistoricalTempRoots } from './historical_temp_roots.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';
import { observeWorkerFilesystem, WORKER_DISK_RECLAIM_TARGET_BYTES } from './worker_disk_budget.mjs';

// P03 ruling 2026-12-23. The runners' own 48-hour retention keeps databases and
// agent logs, and mirror sync ignores `.project/logs`, so nothing else ends these.
const WORKER_RUN_LOG_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

async function reclaimRunLogs(repoDir) {
  const root = join(repoDir, '.project', 'logs', 'e2e');
  // `ui-playwright` holds one folder per run; it is not a run itself.
  const container = join(root, 'ui-playwright');
  let removed = 0;
  for (const parent of [root, container]) {
    if (!lstatSync(parent, { throwIfNoEntry: false })?.isDirectory()) continue;
    const candidateNames = readdirSync(parent, { withFileTypes: true })
      .filter(entry => entry.isDirectory() && join(parent, entry.name) !== container).map(entry => entry.name);
    removed += (await reapHistoricalTempRoots(parent, '/proc', { candidateNames, minimumAgeMs: WORKER_RUN_LOG_RETENTION_MS })).reclaimedRoots;
  }
  return removed;
}

/** One sweep of this worker, started by the hourly clean-up. */
async function reclaimWorkerDisk({ repoDir, cacheBaseDir }) {
  // A worker's mirror has no naming authority. Without the controller's list,
  // named cuts would look removable.
  if (!process.env[RETAINED_QA_CUTS_ENV]) throw new Error(`${RETAINED_QA_CUTS_ENV} is required`);
  const hostRoot = resolveStacksStorageRoot({});
  const run = async () => {
    const free = () => observeWorkerFilesystem(cacheBaseDir).availableBytes;
    const before = free();
    let roots = await reclaimRunLogs(repoDir);
    for (const stacksRoot of [resolveRemoteStackStorageDir(dirname(cacheBaseDir)), hostRoot]) {
      if (!existsSync(stacksRoot)) continue;
      const satisfied = () => observeWorkerFilesystem(stacksRoot).availableBytes >= WORKER_DISK_RECLAIM_TARGET_BYTES;
      if (satisfied()) continue;
      const { sharedRoots = [], revisions } = await reclaimSourceBundles({ stacksRoot, dryRun: false, satisfied });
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
