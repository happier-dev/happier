import { hostname } from 'node:os';
import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';
import { CONTROLLER_DISK_FLOOR_BYTES } from './controllerDiskFloorBytes.mjs';

export { CONTROLLER_DISK_FLOOR_BYTES };

export const COMMIT_GATE_DISK_LOW = 'COMMIT_GATE_DISK_LOW';

export function assertControllerDiskFloor(path) {
  const { availableBytes } = observeWorkerFilesystem(path);
  if (availableBytes < CONTROLLER_DISK_FLOOR_BYTES) {
    throw Object.assign(
      new Error(`${COMMIT_GATE_DISK_LOW}: ${path} has ${availableBytes} bytes available; requires ${CONTROLLER_DISK_FLOOR_BYTES}`
        + ` host=${hostname()} sampledAt=${new Date().toISOString()}`),
      { code: COMMIT_GATE_DISK_LOW, path, availableBytes, floorBytes: CONTROLLER_DISK_FLOOR_BYTES },
    );
  }
}
