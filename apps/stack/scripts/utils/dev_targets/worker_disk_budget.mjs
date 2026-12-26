import { lstatSync, readdirSync, readFileSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { reapHistoricalTempRoots } from './historical_temp_roots.mjs';
import { getHappierTempRootForUid, prepareHappierTempDirOwnerCleanup, readHappierTempDirOwnerForDirectory,
  readHappierTempDirOwnerLiveness } from '../../../../../packages/cli-common/tempDirOwnership.mjs';

// P03 ruling 2026-12-23: a sweep reclaims until 200 GB is free.
export const WORKER_DISK_RECLAIM_TARGET_BYTES = 200e9;

const writeRootsByClass = {
  'dependency-install': ['repoDir', 'cacheBaseDir'],
  'package-dist': ['repoDir'],
  'runtime-build': ['repoDir', 'cacheBaseDir', 'scratchRoot'],
  'source-bundle': ['cacheBaseDir'],
};

function directory(path) {
  try { return lstatSync(path).isDirectory(); }
  catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

function existingParent(path) {
  while (!directory(path)) {
    const parent = dirname(path);
    if (path === parent) throw new Error('worker filesystem unavailable');
    path = parent;
  }
  return path;
}

// A WSL2 guest's ext4 lives in a vhdx that grows inside a Windows drive, so
// the guest's own free space overstates what it can write (windows2-linux
// 2026-12-13: 681 GB guest, 16.7 GB on C:\\). WSL places distributions on the
// system drive C: by default; the guest cannot see the vhdx path without
// Windows interop. A distribution moved to another drive (`wsl --manage
// --move`) would need that drive here. Other drives (removable, network) are
// never observed, so they cannot fail or stall admission.
const WSL_VIRTUAL_DISK_DRIVE = 'C:\\';

function readLinuxMounts() {
  if (process.platform !== 'linux') return [];
  let mounts;
  try { mounts = readFileSync('/proc/self/mounts', 'utf8'); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const unescape = value => value.replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8)));
  return mounts.trimEnd().split('\n').map(line => {
    const [device = '', mount = '', type, options = ''] = line.split(' ');
    return { device: unescape(device), mount: unescape(mount), type, options };
  });
}

function readWslVirtualDiskMount(mounts) {
  return mounts.find(({ device, type, options }) => {
    const drvfs = type === 'drvfs' || (type === '9p' && /(?:^|,)aname=drvfs(?:[;,]|$)/.test(options));
    return drvfs && [WSL_VIRTUAL_DISK_DRIVE, WSL_VIRTUAL_DISK_DRIVE.slice(0, -1)].includes(device.toUpperCase());
  })?.mount;
}

function observeFilesystemSpace(parent, path) {
  const result = spawnSync('df', ['-Pk', parent], { encoding: 'utf8' });
  let totalBytes;
  let availableBytes;
  let filesystem;
  if (result.error?.code === 'ENOENT') {
    const { bsize, blocks, bavail } = statfsSync(parent);
    totalBytes = bsize * blocks;
    availableBytes = bsize * bavail;
  } else if (result.status === 0) {
    const fields = result.stdout?.trim().split('\n').at(-1)?.trim().split(/\s+/);
    totalBytes = Number(fields?.[1]) * 1024;
    availableBytes = Number(fields?.[3]) * 1024;
    filesystem = fields?.slice(5).join(' ');
  }
  if (!Number.isSafeInteger(totalBytes) || !Number.isSafeInteger(availableBytes) || totalBytes <= 0 || availableBytes < 0) {
    throw new Error(`worker free-space observation unavailable for ${path}`);
  }
  return { totalBytes, availableBytes, ...(filesystem ? { filesystem } : {}) };
}

function inspectFilesystem(path, drive, observeSpace) {
  const parent = existingParent(path);
  const device = String(statSync(parent).dev);
  const observation = { device, ...observeSpace(parent, path, device) };
  if (!drive || parent === drive || parent.startsWith(drive + '/')) return observation;
  const host = observeSpace(drive, drive, drive);
  if (host.availableBytes < observation.availableBytes) {
    observation.availableBytes = host.availableBytes;
    observation.hostFilesystem = drive;
  }
  return observation;
}

export function observeWorkerFilesystem(path) {
  return inspectFilesystem(path, readWslVirtualDiskMount(readLinuxMounts()), observeFilesystemSpace);
}

export function createWorkerFilesystemSweep() {
  const mounts = readLinuxMounts();
  const drive = readWslVirtualDiskMount(mounts);
  const mountPaths = new Set(mounts.map(({ mount }) => mount));
  const observations = new Map();
  if (!mountPaths.size) return path => inspectFilesystem(path, drive, observeFilesystemSpace);
  return path => inspectFilesystem(path, drive, (parent, requested, device) => {
    let mount = mountPaths.has(parent) ? parent : realpathSync(parent);
    while (!mountPaths.has(mount) && dirname(mount) !== mount) mount = dirname(mount);
    const key = JSON.stringify([device, mount]);
    if (!observations.has(key)) {
      try { observations.set(key, { value: observeFilesystemSpace(parent, requested) }); }
      catch (error) { observations.set(key, { error }); }
    }
    const observation = observations.get(key);
    if ('error' in observation) throw observation.error;
    return observation.value;
  });
}

async function reapRetiredRuntimeBuildRoots(cacheBaseDir, procRoot, ownerUid) {
  // The former remote runtime producer wrote per-stack source generations and
  // private artifact stores here. Current builds use custody-owned temporary
  // roots and import final artifacts into the controller's retained store.
  // Retire only that known old layout; custody owns age, inode and live-use proof.
  const parent = join(dirname(cacheBaseDir), 'runtime-build');
  const result = { reclaimedBytes: 0, reclaimedRoots: 0, retainedRoots: 0, observationUnavailable: null };
  try {
    if (!directory(parent) || lstatSync(parent).uid !== ownerUid) return result;
    for (const scope of readdirSync(parent)) {
      const generationParent = join(parent, scope);
      if (!directory(generationParent) || lstatSync(generationParent).uid !== ownerUid) continue;
      const candidateNames = readdirSync(generationParent).filter(name =>
        /^(?:linux|darwin|win32)-(?:x64|arm64)$/.test(name)
        || name === 'store' || name.startsWith('.incoming-happier-runtime-build-'));
      const sweep = await reapHistoricalTempRoots(generationParent, procRoot, { ownerUid, candidateNames });
      for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots']) result[key] += sweep[key];
      result.observationUnavailable ??= sweep.observationUnavailable;
    }
  } catch (error) {
    result.observationUnavailable = `retired runtime-build observation unavailable (${error.code ?? error.name})`;
  }
  return result;
}

async function reapRuntimeBuildStaging(cacheBaseDir, scratchRoot, procRoot, ownerUid) {
  const result = await reapRetiredRuntimeBuildRoots(cacheBaseDir, procRoot, ownerUid);
  const namespace = getHappierTempRootForUid(scratchRoot, ownerUid);
  if (!directory(namespace) || lstatSync(namespace).uid !== ownerUid) return result;
  const candidates = readdirSync(namespace).filter(name => {
    const path = join(namespace, name);
    if (!directory(path)) return false;
    const owner = readHappierTempDirOwnerForDirectory(path, ownerUid);
    return owner?.purpose === 'runtime-build' && readHappierTempDirOwnerLiveness(owner) === 'gone';
  });
  const cleanups = candidates.map(name => prepareHappierTempDirOwnerCleanup(join(namespace, name), ownerUid));
  const sweep = await reapHistoricalTempRoots(namespace, procRoot, { ownerUid, candidateNames: candidates });
  // The SDK removes only the captured unchanged sidecar after its directory
  // is absent; directory eligibility and removal remain the canonical reaper's.
  for (const cleanup of cleanups) await cleanup();
  for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots']) result[key] += sweep[key];
  result.observationUnavailable ??= sweep.observationUnavailable;
  return result;
}

// Refuse exhaustion and measured additional writes. Resident
// dependencies, caches and other jobs' outputs are not additional demand.
export async function inspectWorkerDiskBudget({ repoDir, cacheBaseDir, commandClass = 'runtime-build', scratchRoot,
  additionalWriteRoots = [], requiredAdditionalBytes = 0, minimumFreeBytes = 0, observeFilesystem = createWorkerFilesystemSweep() }) {
  if (!Number.isSafeInteger(requiredAdditionalBytes) || requiredAdditionalBytes < 0) {
    throw new Error('worker additional-write measurement must be a nonnegative safe integer');
  }
  if (!Number.isSafeInteger(minimumFreeBytes) || minimumFreeBytes < 0) {
    throw new Error('worker host disk floor must be a nonnegative safe integer');
  }
  if (!Object.hasOwn(writeRootsByClass, commandClass)) throw new Error(`unknown worker disk class: ${commandClass}`);
  const roots = { repoDir, cacheBaseDir, scratchRoot: scratchRoot ?? tmpdir() };
  const observations = new Map();
  for (const path of new Set([...writeRootsByClass[commandClass].map(root => roots[root]), ...additionalWriteRoots])) {
    const fs = observeFilesystem(path);
    observations.set(fs.device, { ...fs, path });
  }
  const filesystems = [...observations.values()].map(fs => ({ ...fs,
    fits: fs.availableBytes > 0 && fs.availableBytes - requiredAdditionalBytes >= minimumFreeBytes }));
  const belowFloor = filesystems.some(fs => fs.availableBytes < minimumFreeBytes);
  const capacityExceeded = filesystems.some(fs => Number.isSafeInteger(fs.totalBytes) && fs.totalBytes > 0
    && fs.totalBytes - requiredAdditionalBytes < minimumFreeBytes);
  const admitted = !capacityExceeded && filesystems.every(fs => fs.fits);
  return { admitted, commandClass, filesystems, requiredAdditionalBytes,
    ...(capacityExceeded ? { capacityExceeded: true } : {}),
    ...(belowFloor ? { code: 'WORKER_DISK_FLOOR_NOT_MET', minimumFreeBytes } : {}),
    reason: admitted ? 'ready'
    : capacityExceeded ? 'worker disk floor plus additional writes exceeds filesystem total capacity'
    : filesystems.some(fs => fs.availableBytes === 0) ? 'worker write filesystem exhausted'
      : belowFloor ? `worker disk headroom below configured host floor (${minimumFreeBytes} bytes free required)`
      : `worker disk headroom below host floor after measured additional writes (${minimumFreeBytes} + ${requiredAdditionalBytes} bytes)` };
}

// The hourly clean-up. Age and a missing process do not prove that nobody
// synchronizes into a checkout any more, so this never removes a whole checkout.
export async function maintainWorkerDisk({ additionalScratchRoots = [], procRoot = '/proc', ownerUid = process.getuid(), ...options }) {
  const { cacheBaseDir, scratchRoot = tmpdir() } = options;
  const reclamation = [];
  if (process.platform === 'linux') {
    reclamation.push({ kind: 'runtime-build', ...await reapRuntimeBuildStaging(cacheBaseDir, scratchRoot, procRoot, ownerUid) });
    const scratch = { reclaimedBytes: 0, reclaimedRoots: 0, retainedRoots: 0, observationUnavailable: null };
    // Keep sweeping the former CLI-home scratch parent alongside the
    // persistent system temp root, even with an explicit TMPDIR.
    for (const parent of new Set([scratchRoot, join(dirname(cacheBaseDir), 'tmp'), ...additionalScratchRoots])) {
      if (!directory(parent)) continue;
      const sweep = await reapHistoricalTempRoots(parent, procRoot, { ownerUid });
      for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots']) scratch[key] += sweep[key];
      scratch.observationUnavailable ??= sweep.observationUnavailable;
    }
    reclamation.push({ kind: 'scratch', ...scratch });
  }
  return { ...await inspectWorkerDiskBudget(options),
    reclaimedBytes: reclamation.reduce((sum, step) => sum + step.reclaimedBytes, 0), reclamation };
}

export async function runWorkerDiskBudgetCommand(args = process.argv.slice(2)) {
  const value = key => args.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
  try {
    const options = { repoDir: value('repo') ?? process.cwd(), cacheBaseDir: value('cache') ?? process.env.HAPPIER_STACK_PM_CACHE_BASE_DIR,
      commandClass: value('class') ?? 'runtime-build',
      requiredAdditionalBytes: Number(value('required-additional-bytes') ?? 0),
      minimumFreeBytes: Number(value('minimum-free-bytes') ?? process.env.HAPPIER_WORKER_DISK_FLOOR_BYTES ?? 0),
      // Linux command scratch and historical source-runtime jobs use this
      // persistent system temp root under the same custody policy.
      additionalScratchRoots: process.platform === 'linux' ? ['/var/tmp'] : [],
      ...(value('owner-uid') ? { ownerUid: Number(value('owner-uid')) } : {}) };
    if (!options.cacheBaseDir) throw new Error('configured worker cache owner unavailable');
    const result = args.includes('--maintenance') ? await maintainWorkerDisk(options) : await inspectWorkerDiskBudget(options);
    process.stdout.write(JSON.stringify(result) + '\n');
    if (args.includes('--check')) {
      for (const fs of result.filesystems.filter(fs => !fs.fits)) {
        process.stderr.write(`HSTACK_WORKER_DISK_REFUSED filesystem=${fs.hostFilesystem ?? fs.filesystem ?? fs.path} freeBytes=${fs.availableBytes} floorBytes=${options.minimumFreeBytes} requiredAdditionalBytes=${result.requiredAdditionalBytes}\n`);
      }
      process.exitCode = result.admitted ? 0 : 76;
    }
    return result;
  } catch (error) {
    process.stderr.write(`[hstack-exec] worker disk observation unavailable: ${error.message}\n`);
    process.exitCode = 76;
    return { observationUnavailable: error.message };
  }
}

async function main() {
  await runWorkerDiskBudgetCommand();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
