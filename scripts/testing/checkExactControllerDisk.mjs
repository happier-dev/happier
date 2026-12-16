import { tmpdir } from 'node:os';
import { resolve } from 'node:path';
import { observeWorkerFilesystem } from '../../apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs';

const emergencyFloorBytes = 8_600_000_000;
const [writeBytesArg, directory = tmpdir(), ...extra] = process.argv.slice(2);
const writeBytes = Number(writeBytesArg);
const requiredBytes = emergencyFloorBytes + writeBytes;
if (!/^\d+$/.test(writeBytesArg ?? '') || !Number.isSafeInteger(requiredBytes) || extra.length) {
  console.error('Usage: node scripts/testing/checkExactControllerDisk.mjs <controller-write-bytes> [write-directory]');
  process.exitCode = 64;
} else {
  const path = resolve(directory);
  const { availableBytes } = observeWorkerFilesystem(path);
  if (availableBytes < requiredBytes) {
    console.error(`Exact launch requires ${requiredBytes} free bytes at ${path} for ${writeBytes} bytes of writes; ${availableBytes} bytes are available.`);
    process.exitCode = 75;
  }
}
