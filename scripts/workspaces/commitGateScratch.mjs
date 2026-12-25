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
