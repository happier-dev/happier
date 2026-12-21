import { hostname } from 'node:os';
import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';

// The controller keeps 5 GB of emergency headroom beyond measured gate scratch.
const controllerHostReserveBytes = 5_000_000_000;
// The controller sampler observed this allocated scratch peak on 2026-12-07.
// Apply the cold-memory sizing rule (1.5×) to the measured retained peak for
// each of the two speculative slots and one repair slot (17:07–17:08 UTC).
const peakRetainedPreparationBytes = 804_335_616;
const measuredPreparationSlots = 3;

export const CONTROLLER_DISK_FLOOR_BYTES = controllerHostReserveBytes
  + Math.ceil(peakRetainedPreparationBytes * 1.5) * measuredPreparationSlots;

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
