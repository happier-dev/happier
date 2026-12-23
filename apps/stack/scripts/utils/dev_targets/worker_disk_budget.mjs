import { lstatSync, readdirSync, readFileSync, realpathSync, statfsSync, statSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { reapHistoricalTempRoots } from './historical_temp_roots.mjs';
import { focusedIdleDirectories } from './focused_worktree_pool.mjs';
import { measureColdDependencyBytes } from './dependency_materialization.mjs';
import { resolveAdmissionDiskClass, workerDiskAdditionalBytes } from './command_resources.mjs';
import { getHappierTempRootForUid, prepareHappierTempDirOwnerCleanup, readHappierTempDirOwnerForDirectory,
  readHappierTempDirOwnerLiveness } from '../../../../../packages/cli-common/tempDirOwnership.mjs';

export { workerDiskAdditionalBytes };

// P03 ruling 2026-12-23: below 100 GB free, a worker reclaims until 200 GB is free.
const WORKER_DISK_RECLAIM_BELOW_BYTES = 100e9;
export const WORKER_DISK_RECLAIM_TARGET_BYTES = 200e9;
// A host can stay short with nothing left to remove. An empty sweep took 25 s
// on nl3 and 259 s on nl2 (2026-12-23), so admissions repeat it at most hourly.
const WORKER_DISK_RECLAIM_REST_MS = 60 * 60 * 1000;

const writeRootsByClass = {
  validation: ['repoDir'],
  'gate-entry-loads': ['repoDir', 'scratchRoot'],
  'source-replica': ['repoDir'],
  'dependency-install': ['repoDir', 'cacheBaseDir'],
  'package-dist': ['repoDir'],
  'runtime-build': ['repoDir', 'cacheBaseDir', 'scratchRoot'],
  'source-bundle': ['cacheBaseDir'],
  'source-web-export': ['cacheBaseDir', 'scratchRoot'],
  compilation: ['repoDir'],
};

export function hasWorkerRotationalDisk(sysBlock = '/sys/block') {
  try {
    return readdirSync(sysBlock).some(name => {
      const disk = join(sysBlock, name);
      // Physical backing queues have a device link. The virtual loop, RAM
      // and device-mapper queues can also report a rotational flag.
      if (!lstatSync(join(disk, 'device'), { throwIfNoEntry: false })) return false;
      try { return readFileSync(join(disk, 'queue', 'rotational'), 'utf8').trim() === '1'; }
      catch (error) { if (['ENODEV', 'ENOENT'].includes(error.code)) return false; throw error; }
    });
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}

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

function reapRetiredRuntimeBuildRoots(cacheBaseDir, procRoot, ownerUid) {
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
      const sweep = reapHistoricalTempRoots(generationParent, procRoot, { ownerUid, candidateNames });
      for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots']) result[key] += sweep[key];
      result.observationUnavailable ??= sweep.observationUnavailable;
    }
  } catch (error) {
    result.observationUnavailable = `retired runtime-build observation unavailable (${error.code ?? error.name})`;
  }
  return result;
}

async function reapRuntimeBuildStaging(cacheBaseDir, scratchRoot, procRoot, ownerUid) {
  const result = reapRetiredRuntimeBuildRoots(cacheBaseDir, procRoot, ownerUid);
  const namespace = getHappierTempRootForUid(scratchRoot, ownerUid);
  if (!directory(namespace) || lstatSync(namespace).uid !== ownerUid) return result;
  const candidates = readdirSync(namespace).filter(name => {
    const path = join(namespace, name);
    if (!directory(path)) return false;
    const owner = readHappierTempDirOwnerForDirectory(path, ownerUid);
    return owner?.purpose === 'runtime-build' && readHappierTempDirOwnerLiveness(owner) === 'gone';
  });
  const cleanups = candidates.map(name => prepareHappierTempDirOwnerCleanup(join(namespace, name), ownerUid));
  const sweep = reapHistoricalTempRoots(namespace, procRoot, { ownerUid, candidateNames: candidates });
  // The SDK removes only the captured unchanged sidecar after its directory
  // is absent; directory eligibility and removal remain the canonical reaper's.
  for (const cleanup of cleanups) await cleanup();
  for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots']) result[key] += sweep[key];
  result.observationUnavailable ??= sweep.observationUnavailable;
  return result;
}

function workerWriteRoots(commandClass, { repoDir, cacheBaseDir, scratchRoot, outputRoot }) {
  const roots = { repoDir, cacheBaseDir, scratchRoot: scratchRoot ?? tmpdir() };
  const writes = writeRootsByClass[commandClass].map(root => roots[root]);
  if (commandClass === 'dependency-install' && scratchRoot) writes.push(scratchRoot);
  if (commandClass === 'source-web-export' && outputRoot) writes.push(outputRoot);
  return writes;
}

// Refuse exhaustion and measured additional writes. Resident
// dependencies, caches and other jobs' outputs are not additional demand.
export async function inspectWorkerDiskBudget({ repoDir, cacheBaseDir, commandClass = 'runtime-build', resourceClass, scratchRoot, outputRoot,
  additionalWriteRoots = [], requiredAdditionalBytes = 0, minimumFreeBytes = 0, diskScratch, revisionInstall,
  reservations = new Map(), observeFilesystem = createWorkerFilesystemSweep() }) {
  if (!Number.isSafeInteger(requiredAdditionalBytes) || requiredAdditionalBytes < 0) {
    throw new Error('worker additional-write measurement must be a nonnegative safe integer');
  }
  if (!Number.isSafeInteger(minimumFreeBytes) || minimumFreeBytes < 0) {
    throw new Error('worker host disk floor must be a nonnegative safe integer');
  }
  // The same catalog owns memory and disk demand.
  requiredAdditionalBytes = workerDiskAdditionalBytes(commandClass, requiredAdditionalBytes, resourceClass);
  commandClass = resolveAdmissionDiskClass(commandClass);
  if (!Object.hasOwn(writeRootsByClass, commandClass)) throw new Error(`unknown worker disk class: ${commandClass}`);
  const observations = new Map();
  const writes = workerWriteRoots(commandClass, { repoDir, cacheBaseDir, scratchRoot, outputRoot });
  if (diskScratch && requiredAdditionalBytes > 0) writes.push(diskScratch);
  for (const path of new Set([...writes, ...additionalWriteRoots])) {
    const fs = observeFilesystem(path);
    observations.set(fs.device, { ...fs, path });
  }
  // The install writes through its own checkout, store and staging root.
  // Charge each device once for each phase that actually writes there.
  // A sibling can publish a missing install while this offer is waiting.
  let publishedRevisionInstall = false;
  if (revisionInstall?.identity) {
    const { hasPublishedBasisInstall } = await import('../../build/source_revision_install_disk.mjs');
    publishedRevisionInstall = await hasPublishedBasisInstall(revisionInstall);
    if (publishedRevisionInstall) revisionInstall = undefined;
  }
  if (revisionInstall?.requirePublished) {
    return { admitted: false, refusal: 'HSTACK_REVISION_INSTALL_UNAVAILABLE', filesystems: [] };
  }
  if (revisionInstall) {
    const { requiredAdditionalBytes: installBytes } = revisionInstall;
    if (!Number.isSafeInteger(installBytes) || installBytes <= 0 || !diskScratch) throw new Error('invalid revision install demand');
    const installRoots = workerWriteRoots('dependency-install', { ...revisionInstall, repoDir: diskScratch });
    for (const path of new Set(installRoots)) {
      const fs = [...observations.values()].find(entry => entry.path === path) ?? observeFilesystem(path);
      const previous = observations.get(fs.device);
      if (previous?.installBytes) continue;
      observations.set(fs.device, { ...fs, path, installBytes, additionalBytes: installBytes + (previous ? requiredAdditionalBytes : 0) });
    }
  }
  const demand = fs => fs.additionalBytes ?? requiredAdditionalBytes;
  const fits = (fs, reservedBytes) => fs.availableBytes > 0
    && fs.availableBytes - reservedBytes - demand(fs) >= minimumFreeBytes;
  const filesystems = [...observations.values()].map(fs => ({ ...fs, fitsWithoutReservations: fits(fs, 0) }));
  const belowFloor = filesystems.some(fs => fs.availableBytes < minimumFreeBytes);
  const capacityExceeded = filesystems.some(fs => Number.isSafeInteger(fs.totalBytes) && fs.totalBytes > 0
    && fs.totalBytes - demand(fs) < minimumFreeBytes);
  const shortfall = filesystems.find(fs => !fs.fitsWithoutReservations);
  const fitsAlone = !capacityExceeded && !shortfall;
  const blockingFilesystem = fitsAlone && (requiredAdditionalBytes > 0 || revisionInstall)
    ? filesystems.find(fs => !fits(fs, reservations.get(fs.device) ?? 0)) : undefined;
  const admitted = fitsAlone && !blockingFilesystem;
  return { admitted, waitingForReservations: fitsAlone && !admitted, commandClass, filesystems,
    ...(publishedRevisionInstall ? { publishedRevisionInstall } : {}),
    requiredAdditionalBytes,
    ...(capacityExceeded ? { capacityExceeded: true } : {}),
    ...(blockingFilesystem ? { reservedCapacity: { device: blockingFilesystem.device,
      requiredBytes: minimumFreeBytes + demand(blockingFilesystem),
      availableBytes: Math.max(0, blockingFilesystem.availableBytes - (reservations.get(blockingFilesystem.device) ?? 0)) } } : {}),
    ...(belowFloor ? { code: 'WORKER_DISK_FLOOR_NOT_MET', minimumFreeBytes } : {}),
    reason: admitted ? 'ready'
    : capacityExceeded ? 'worker disk floor plus additional writes exceeds filesystem total capacity'
    : fitsAlone ? 'worker disk headroom reserved by live grants'
    : filesystems.some(fs => fs.availableBytes === 0) ? 'worker write filesystem exhausted'
      : belowFloor ? `worker disk headroom below configured host floor (${minimumFreeBytes} bytes free required)`
      : `worker disk headroom below host floor after measured additional writes (${minimumFreeBytes} + ${demand(shortfall)} bytes)` };
}

/** The controller's named cuts for a short worker, whose mirror has no naming
 * authority. Roomy workers get none. */
async function readShortWorkerRetainedCuts(freeBytes) {
  if (!(freeBytes < WORKER_DISK_RECLAIM_BELOW_BYTES)) return null;
  const { readRetainedNamedQaCuts } = await import('../../stack/qa_green.mjs');
  const { resolveStacksStorageRoot } = await import('../stack/repo_stack_identity.mjs');
  return [...await readRetainedNamedQaCuts({ repoDir: fileURLToPath(new URL('../../../../..', import.meta.url)), stacksRoot: resolveStacksStorageRoot() })];
}

let diskReclaimStartedAt = -Infinity;
/** Start the host's sweep beside the job being admitted, never ahead of it. */
function startWorkerDiskReclaim({ repoDir, retainedQaCuts }, { cacheBaseDir, revisionInstall }) {
  if (Date.now() - diskReclaimStartedAt < WORKER_DISK_RECLAIM_REST_MS) return;
  diskReclaimStartedAt = Date.now();
  try {
    const child = spawn('ionice', ['-c', '3', process.execPath, '--conditions=happier-source',
      '--import', join(repoDir, 'packages/cli-common/registerSourceRuntime.mjs'),
      join(repoDir, 'apps/stack/scripts/utils/dev_targets/worker_disk_reclaim.mjs'),
      JSON.stringify({ repoDir, cacheBaseDir, revisionInstall })], {
      cwd: repoDir, detached: true, stdio: ['ignore', 'ignore', 'inherit'],
      env: { ...process.env, HAPPIER_STACK_RETAINED_QA_CUTS: retainedQaCuts },
    });
    child.once('error', error => console.error(`[worker-disk] reclaim unavailable: ${error.message}`));
    child.unref();
  } catch (error) { console.error(`[worker-disk] reclaim unavailable: ${error.message}`); }
}

export async function admitWorkerDiskBudget({ repoDir, cacheBaseDir, commandClass, resourceClass, scratchRoot, outputRoot, additionalScratchRoots = [], requiredAdditionalBytes = 0, minimumFreeBytes = 0, diskScratch, revisionInstall, procRoot = '/proc', ownerUid = process.getuid(), observeFilesystem, maintenance = false, diskReclaim }) {
  const options = { repoDir, cacheBaseDir, commandClass, resourceClass, scratchRoot, outputRoot, diskScratch, revisionInstall, requiredAdditionalBytes, minimumFreeBytes, observeFilesystem };
  const initial = await inspectWorkerDiskBudget(options);
  if (initial.refusal) return initial;
  if (diskReclaim && process.platform === 'linux'
    && initial.filesystems.some(({ availableBytes }) => availableBytes < WORKER_DISK_RECLAIM_BELOW_BYTES)) {
    startWorkerDiskReclaim(diskReclaim, { cacheBaseDir, revisionInstall });
  }
  const reclamation = [];
  let current = initial;
  // Maintenance enforces age retention even on roomy workers. Admission only
  // spends time reclaiming when the measured containing filesystem is short.
  // A command-replica marker, age and process absence do not establish that
  // the controller-owned Mutagen session is inactive. This worker therefore
  // has no authority to reclaim command replicas, including in maintenance.
  if (!initial.admitted && !initial.capacityExceeded && process.platform === 'linux' && diskScratch) {
    const { device } = (observeFilesystem ?? observeWorkerFilesystem)(diskScratch);
    const scratchParent = dirname(diskScratch);
    if (initial.filesystems.some(filesystem => filesystem.device === device && !filesystem.fitsWithoutReservations)
      && directory(scratchParent)) {
      const parent = realpathSync(scratchParent);
      for (const ready of focusedIdleDirectories(parent, ownerUid)) {
        reclamation.push({ kind: 'focused-checkout', ...reapHistoricalTempRoots(parent, procRoot, {
          ownerUid, registeredDirectories: [ready], minimumAgeMs: null, singleDevice: true,
        }) });
        current = await inspectWorkerDiskBudget(options);
        if (!current.filesystems.some(filesystem => filesystem.device === device && !filesystem.fitsWithoutReservations)
          || current.capacityExceeded) break;
      }
    }
  }
  if ((maintenance || (!current.admitted && !current.capacityExceeded)) && process.platform === 'linux') {
    const steps = [
      ['runtime-build', () => reapRuntimeBuildStaging(cacheBaseDir, scratchRoot ?? tmpdir(), procRoot, ownerUid)],
      ['scratch', () => {
        const result = { reclaimedBytes: 0, reclaimedRoots: 0, retainedRoots: 0, observationUnavailable: null };
        // Keep sweeping the former CLI-home scratch parent alongside the
        // persistent system temp root, even with an explicit TMPDIR.
        for (const parent of new Set([scratchRoot ?? tmpdir(), join(dirname(cacheBaseDir), 'tmp'), ...additionalScratchRoots])) {
          if (!directory(parent)) continue;
          const sweep = reapHistoricalTempRoots(parent, procRoot, { ownerUid });
          for (const key of ['reclaimedBytes', 'reclaimedRoots', 'retainedRoots']) result[key] += sweep[key];
          result.observationUnavailable ??= sweep.observationUnavailable;
        }
        return result;
      }],
    ];
    for (const [kind, run] of steps) {
      reclamation.push({ kind, ...await run() });
      // Reobserve the same write filesystems after custody-safe reclamation.
      current = await inspectWorkerDiskBudget(options);
      if (!maintenance && (current.admitted || current.capacityExceeded)) break;
    }
  }
  return { ...current,
    reclaimedBytes: reclamation.reduce((sum, step) => sum + step.reclaimedBytes, 0), reclamation };
}

export async function runWorkerDiskBudgetCommand(args = process.argv.slice(2)) {
  const value = key => args.find(arg => arg.startsWith(`--${key}=`))?.slice(key.length + 3);
  try {
    if (args.includes('--retained-cuts')) {
      const cuts = await readShortWorkerRetainedCuts(Number(value('free-kib')) * 1024);
      if (cuts) process.stdout.write(JSON.stringify(cuts));
      return cuts;
    }
    const options = { repoDir: value('repo') ?? process.cwd(), cacheBaseDir: value('cache') ?? process.env.HAPPIER_STACK_PM_CACHE_BASE_DIR,
      commandClass: value('class') ?? 'runtime-build',
      requiredAdditionalBytes: Number(value('required-additional-bytes') ?? 0),
      minimumFreeBytes: Number(value('minimum-free-bytes') ?? process.env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES ?? 0),
      // Linux command scratch and historical source-runtime jobs use this
      // persistent system temp root under the same custody policy.
      additionalScratchRoots: process.platform === 'linux' ? ['/var/tmp'] : [],
      ...(value('owner-uid') ? { ownerUid: Number(value('owner-uid')) } : {}) };
    if (!options.cacheBaseDir) throw new Error('configured worker cache owner unavailable');
    // A failed first transition may already contain package.json. Reuse the
    // same source membership for its resident bytes; the difference is a
    // demonstrated minimum, not a replacement/staging/concurrency peak.
    if (args.includes('--source-materialization') && directory(options.repoDir)) {
      const replicaMeter = new URL('./replica_source_bytes.mjs', import.meta.url);
      const { measureReplicaSourceBytes } = await import(replicaMeter.href);
      options.requiredAdditionalBytes = Math.max(0, options.requiredAdditionalBytes
        - await measureReplicaSourceBytes(options.repoDir));
    }
    const footprint = args.includes('--cold-dependencies')
      ? await measureColdDependencyBytes({ repoDir: options.repoDir }) : null;
    if (footprint) {
      options.requiredAdditionalBytes = Math.max(options.requiredAdditionalBytes, footprint.requiredAdditionalBytes);
      for (const warning of footprint.warnings) {
        process.stderr.write(`[preferred-execution] warning ${JSON.stringify(warning)}\n`);
      }
      // This is an additional pre-bootstrap check. The containing command
      // already owns ordinary disk admission: no measured demand must not add
      // another filesystem gate for pnpm, a warm tree or an unmatched identity.
      if (options.requiredAdditionalBytes === 0 && options.minimumFreeBytes === 0) {
        process.stdout.write(JSON.stringify({ admitted: true, commandClass: options.commandClass,
          filesystems: [], reason: 'no measured additional dependency writes', reclaimedBytes: 0,
          reclamation: [], warnings: footprint.warnings }) + '\n');
        process.exitCode = 0;
        return;
      }
    }
    const result = args.includes('--admit') || args.includes('--maintenance')
      ? await admitWorkerDiskBudget({ ...options, maintenance: args.includes('--maintenance') }) : await inspectWorkerDiskBudget(options);
    if (footprint?.warnings.length) result.warnings = footprint.warnings;
    if (args.includes('--admit')) {
      process.stderr.write(`[preferred-execution] worker disk class=${result.commandClass}; ${result.filesystems.map(fs => `free=${fs.availableBytes}/${fs.totalBytes} path=${fs.path}`).join('; ')}; reclaimed=${result.reclaimedBytes} bytes; ${result.reason}\n`);
      process.stdout.write(JSON.stringify(result) + '\n');
      process.exitCode = result.admitted ? 0 : 76;
    } else {
      process.stdout.write(JSON.stringify(result) + '\n');
      // Placement consumes the same class decision without reclaiming or
      // entering admission. Status/diagnostic callers retain their JSON API.
      if (args.includes('--check')) {
        for (const fs of result.filesystems.filter(fs => !fs.fitsWithoutReservations)) {
          process.stderr.write(`HSTACK_WORKER_DISK_REFUSED filesystem=${fs.hostFilesystem ?? fs.filesystem ?? fs.path} freeBytes=${fs.availableBytes} floorBytes=${options.minimumFreeBytes} requiredAdditionalBytes=${result.requiredAdditionalBytes}\n`);
        }
        process.exitCode = result.admitted ? 0 : 76;
      }
    }
    return result;
  } catch (error) {
    process.stderr.write(`[preferred-execution] worker disk observation unavailable: ${error.message}\n`);
    process.exitCode = 76;
    return { observationUnavailable: error.message };
  }
}

async function main() {
  await runWorkerDiskBudgetCommand();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) void main();
