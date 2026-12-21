import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../packages/cli-common/fileChangeObserver.mjs';
import { removeHappierTempDir } from '../../packages/cli-common/tempDirOwnership.mjs';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { assertControllerDiskFloor, COMMIT_GATE_DISK_LOW } from './commitGateDiskFloor.mjs';

export { COMMIT_GATE_DISK_LOW };

export function commitGateScratchRoot(env = process.env) {
  return resolve(env.P03_COMMIT_TREE_WORK_DIR || env.TMPDIR || tmpdir());
}

export function assertCommitGateDisk(env, ...paths) {
  for (const path of new Set([commitGateScratchRoot(env), ...paths.filter(Boolean).map(path => resolve(path))])) {
    assertControllerDiskFloor(path);
  }
}

// A filesystem does not signal when arbitrary writers free space. Only a
// refused writer polls, without retaining its capture or dependency admission.
export async function waitForCommitGateDisk(env, path) {
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, DEFAULT_FILE_CHANGE_CATCH_UP_MS));
    try {
      assertCommitGateDisk(env, path);
      return;
    } catch (error) {
      if (error?.code !== COMMIT_GATE_DISK_LOW) throw error;
    }
  }
}

// Publication indexes are read only by synchronous Git calls. A separate
// runtime check can have live consumers and retains its own cleanup scope.
export function registerCommitIndexScratch(directory) {
  const cleanOnExit = () => {
    try {
      removeHappierTempDir(directory);
    } catch (error) {
      console.error(`WARNING HSTACK_COMMIT_SCRATCH_CLEANUP_FAILED: ${error.message}`);
    }
  };
  process.once('exit', cleanOnExit);
  return () => {
    cleanOnExit();
    process.removeListener('exit', cleanOnExit);
  };
}

export function installCommitIndexExitSignals() {
  process.once('SIGHUP', () => process.exit(129));
  process.once('SIGINT', () => process.exit(130));
  process.once('SIGTERM', () => process.exit(143));
}
