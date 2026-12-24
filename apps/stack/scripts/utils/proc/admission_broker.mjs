import { randomUUID } from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import { appendFileSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, unlinkSync, watch, writeFileSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { dirname, isAbsolute, join, posix, relative } from 'node:path';
import { availableParallelism, hostname, loadavg } from 'node:os';
import { promisify } from 'node:util';
import { COLD_ADMISSION_CPU_CORES, COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, COMMIT_TYPE_COHERENCE_SCOPED_PROJECT, FOCUSED_TEST_ADMISSION_CLASSES, HEAVYWEIGHT_COMMAND_RESOURCES, LEGACY_VALIDATION_ADMISSION_CLASSES, PREPARATION_ADMISSION_CLASSES, QA_BROWSER_ADMISSION_CLASS, SOURCE_RELOAD_ADMISSION_CLASS, SOURCE_WEB_EXPORT_ADMISSION_CLASS, SOURCE_WEB_EXPORT_MEMORY, resolveSourceWebExportMemoryFloorKiB, resolveColdAdmissionCpuCost, requiresAdmissionDiskWrite, HEAD_RESERVATION_DELAY_MS, isAdmissionOverdue as overdue, isTypeScriptCompilationClass, usesElasticAdmissionWorkers } from '../dev_targets/command_resources.mjs';
import { createInterface } from 'node:readline';
import { appendExecutionProvenance, diagnosticRequester, DURATION_WINDOW, nearestRankP99 } from '../dev_targets/execution_provenance.mjs';
import { pathToFileURL } from 'node:url';
import { admitWorkerDiskBudget, createWorkerFilesystemSweep, hasWorkerRotationalDisk, inspectWorkerDiskBudget } from '../dev_targets/worker_disk_budget.mjs';
import { readLinuxWorkerProcesses } from './service_memory.mjs';
import { claimFocusedWorktree } from '../dev_targets/focused_worktree_pool.mjs';
import { createWorkspaceBuildResourceObservation, isWorkspaceBuildResourceRequest, workspaceBuildResourcePaths } from './workspace_build_admission.mjs';
import { DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { brokerAddress, HOST_ADMISSION_ROOT, readSlotAddress, slotAddress } from './admission_socket.mjs';
import { APP_SEAT_BINDING_SUFFIX, appSeatAdmissionBinding, appSeatProducerLock, isAppSeatAdmissionUnit, readAppSeatAdmissionUnit, readRetainedAppSeatAdmissionUnit } from './admission_app_seat.mjs';
import { createHostCpuObserver, createJobScopeCpuObserver, hostMemoryEmergencyKiB, readLinuxAdmissionMemory, readLinuxFullPressureAvg10, readLinuxHostMemory, readLinuxRamDiskUsage, readProcessJobScopeCpuUsageUsec, readProcessJobScopeMemoryPeakBytes, readProcessJobScopeOomKillCount, readProcessJobScopeWorkingSetKiB, readProcessWorkloadUnit } from './admission_memory.mjs';
import { STALL_CPU_SAMPLE_MS, STALL_CPU_USEC_PER_MS, STALL_CPU_WINDOW_MS } from './admission_stall_policy.mjs';
export { brokerAddress } from './admission_socket.mjs';
// An already-loaded placement caller may still resolve the projection here.
export { diagnosticRequester };

// Keep recursive scratch accounting off the one-second queue recovery path.
const DISK_SCRATCH_SCAN_INTERVAL_MS = 60_000;
// nl1, 2026-12-20: 52.11% full avg10 with 12 Git processes in D state on
// one PERC-backed rotating device. Hold new writes once stalls dominate.
const IO_FULL_PRESSURE_LIMIT_AVG10 = 50;
const RECENT_JUDGMENT_WINDOW_MS = 15 * 60 * 1000;
const OVERRUN_P99_MULTIPLIER = 4;
const STALL_CPU_BUDGET_USEC = STALL_CPU_WINDOW_MS * STALL_CPU_USEC_PER_MS;
const STALL_LEARNED_MAX_MULTIPLIER = 2;
const GIT_TREE_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const COMMAND_DIGEST = /^[0-9a-f]{64}$/;

function queueJudgment(value) {
  if (typeof value?.commandDigest !== 'string' || !COMMAND_DIGEST.test(value.commandDigest)) {
    return { treeIds: [], commandDigest: null };
  }
  const validTrees = Array.isArray(value.treeIds) && value.treeIds.every(id => typeof id === 'string' && GIT_TREE_ID.test(id));
  return { treeIds: validTrees ? [...new Set(value.treeIds)].sort() : [], commandDigest: value.commandDigest };
}

// Systemic 18:47Z: work that unblocks every lane is served before ordinary
// waiters: first the shared runtime producer (one build at a time under its
// lock), then the blocking commit compiler (every commit gate: whether a
// candidate repairs HEAD is only known after its gate). Derived from the admitted
// command identity, which the canonical client builds from the payload argv; a
// caller-supplied flag grants nothing.
// The rolling HEAD typecheck (P03, 2026-11-16) is the commit compiler for every
// commit packet since per-commit TS compiles moved to it. P03 ORCH 2026-11-17: it
// shares the focused-test rank, so arrival orders them and later focused runs
// cannot starve it (at rank 1 it slid behind them with 49 waiting).
// Owner ruling 2026-11-16 ("small suites local"): focused test runs (up to ten
// explicit files; the command-policy classifier names their class from argv)
// start at the next free slot, after the shared producers and ahead of the
// commit gate compiler (between ranks 2 and 1): they are small (1-3 GiB) and short.
const FOCUSED_TEST_PRIORITY_RANK = 1.5;
const DECLARATION_COMPARISON_ENTRY = 'compilation scripts/workspaces/commitGateTypecheck.mjs';
const HEAD_PRIORITY_RANKS = new Map([
  ['source-bundle apps/stack/scripts/build/build_source_runtime.mjs', 2],
  // The shared web export every stack's QA browsers consume (one per revision).
  ['source-web-export apps/stack/scripts/build/build_source_web_ui.mjs', 2],
  // A stack's Expo dev-startup web UI build: same producer script, admitted as validation;
  // every borrowed-UI lane waits on it (Systemic 2026-11-16 21:15Z, owner-approved).
  ['validation apps/stack/scripts/build/build_source_web_ui.mjs', 2],
  ['compilation scripts/workspaces/checkCommitTypeCoherence.mjs', 1],
  ['compilation scripts/workspaces/commitPackageTypecheck.mjs', FOCUSED_TEST_PRIORITY_RANK],
  // P03-GATE-TC 2026-11-18: the commit gate's typecheck delta (its worker compile) holds a committing lane and decides
  // whether a type error reaches every other lane's build, so it takes the top rank with the shared producers.
  [DECLARATION_COMPARISON_ENTRY, 2],
]);
const FOCUSED_TEST_CLASSES = new Set(FOCUSED_TEST_ADMISSION_CLASSES);
const PRODUCER_RANK = 2;
// P03 ORCH 2026-11-17: a preparation step is a prerequisite of every run waiting
// on its output, so it takes the highest class rank among the runs currently
// waiting on it (`preparesClass`; never a script rank), or its own rank when that
// is higher. Only these classes share preparation ranks.
function preparedRank(request) {
  return PREPARATION_ADMISSION_CLASSES.has(request.resourceClass ?? request.className) && typeof request.preparesClass === 'string'
    && !PREPARATION_ADMISSION_CLASSES.has(request.preparesClass) ? headPriorityRank({ className: request.preparesClass }) : 0;
}
// Requests for the same step share its output: the same class and publication
// locks, or (without locks) the same command identity.
function preparationStepKey(item) {
  const paths = item.locks.map(lock => workspaceBuildResourcePaths(lock).sort()).sort();
  return JSON.stringify([item.resourceClass ?? item.className, paths.length ? paths : identityKey(item) ?? item.arrivalOrder]);
}
const COMMIT_ENTRY_CPU_SHARE = HEAVYWEIGHT_COMMAND_RESOURCES['gate-entry-loads'].cpuCores;
const isCommitEntry = item => (item.resourceClass ?? item.className) === 'gate-entry-loads';

function headPriorityRank(request) {
  const classPriority = HEAVYWEIGHT_COMMAND_RESOURCES[request.resourceClass ?? request.className]?.headPriority;
  if (classPriority !== undefined) return classPriority;
  if (FOCUSED_TEST_CLASSES.has(request.resourceClass ?? request.className)) return FOCUSED_TEST_PRIORITY_RANK;
  return HEAD_PRIORITY_RANKS.get(admissionScriptClass(request)) ?? 0;
}
function admissionScriptClass(request) {
  const script = typeof request.entry === 'string' ? request.entry.split(' ')[1] : undefined;
  if (!script || (isAbsolute(script) && typeof request.repoDir !== 'string')) return null;
  const path = isAbsolute(script) ? relative(request.repoDir, script) : posix.normalize(script);
  return `${request.resourceClass ?? request.className} ${path}`;
}

// A 20-completion p95 retains the high end while allowing one isolated
// outlier to stop sizing future runs. Each run contributes its maximum sampled
// working set; scalar lifetime peaks from the page-cache era are ignored.
const IDENTITY_PEAK_WINDOW = 20;
const nearestRank = (values, percentile) => values.toSorted((a, b) => a - b)[Math.ceil(values.length * percentile) - 1];
const IDENTITY_FLOOR_ROUNDING_KIB = 512 * 1024;
const IDENTITY_PEAKS_FILENAME = 'identity-kernel-peaks.json';
// Per-scope peaks are working sets. Rows under the earlier 'memory.peak' prefix
// held kernel peaks with page cache (nl3 2026-12-23: compilation 15.4 GiB
// against an 8.6 GiB working set) and are dropped when the history loads.
const SCOPE_PEAK_PREFIX = 'working-set.peak';
const RETIRED_SCOPE_PEAK_PREFIX = 'memory.peak';
const EXACT_CLI_HOST_NATIVE_VITEST_ENTRY = 'vitest host-native';
// P03 ORCH 2026-11-18 (P03-BROKER-W2): a request without its run's duration (a
// preparation step or a producer inside a run) is projected by its own identity's
// successful admitted run times, with the same window and nearest-rank p99 as the
// controller's run history. Without a recorded success it has no duration.
// CPU uses the same tuple and integer-array history shape as working-set
// memory, under a reserved class prefix. Old brokers ignore these rows for
// memory sizing and preserve them when rewriting the shared host-local file.
const CPU_HISTORY_PREFIX = 'cpu-millicores/';
const cpuHistoryKey = key => key?.replace(/^\["/, `["${CPU_HISTORY_PREFIX}`) ?? null;
const MAX_COLD_CPU_CORES = Math.max(...Object.values(COLD_ADMISSION_CPU_CORES));

const IDENTITY_DURATIONS_FILENAME = 'identity-durations.json';
const IDENTITY_DURATION_CLASS = 'identity-history';
const isCoherence = item => (item.resourceClass ?? item.className) === COMMIT_TYPE_COHERENCE_ADMISSION_CLASS;
const isScopedCoherence = item => isCoherence(item) && item.projects?.includes(COMMIT_TYPE_COHERENCE_SCOPED_PROJECT);
const isFullCoherence = item => isCoherence(item) && !isScopedCoherence(item);
const identityProjects = item => isScopedCoherence(item)
  ? item.projects.filter(project => project !== COMMIT_TYPE_COHERENCE_SCOPED_PROJECT) : item.projects;

const retainsCompilerMemoryFloor = item =>
  isFullCoherence(item) || item.compilerMemoryMeasurement === true || Boolean(item.compilerBudget);

// All admission routes share the same live Linux MemAvailable observation.
const hostRoomKiB = memory => (memory.hostAvailableMemoryKiB ?? Infinity) - hostMemoryEmergencyKiB(memory.hostTotalMemoryKiB);

// A process can own an active slot and request another. Its existing
// pages cannot pay for the new payload before that payload starts.
function slotResidentKiB(slot, residentByRoot) {
  if (slot.floorKiB === 0 || slot.hasPayload === false) return 0;
  return slot.workingSetKiB ?? residentByRoot?.get(slot.pid) ?? 0;
}

// MemAvailable already accounts for resident pages. Owner 2026-12-21 (r277),
// amended by P03 2026-12-23 22:05: a running job owes max(booked, observed
// peak) minus what it uses until it exits. windows2-linux: a job that passed its
// peak fell back, owed nothing, and climbed again beside a new admission.
// An interactive browser stays open for hours between uses. While its CPU
// counter is idle it counts with what it uses (nl3 2026-12-23: idle browsers
// held 0.3 GiB each and reserved 8 GiB). It regains its peak once it works.
const growthKiB = (slot, residentKiB) => slot.idleBrowser ? 0
  : Math.max(0, Math.max(slot.floorKiB, slot.peakWorkingSetKiB ?? 0) - residentKiB);
const isQaBrowser = item => (item.resourceClass ?? item.className) === QA_BROWSER_ADMISSION_CLASS;

const EPHEMERAL_REPO_ANCHOR = /(?:^|\/)((?:apps|packages|scripts|node_modules)\/.+)$/;
const EPHEMERAL_TMP_PATH = /^(?:(?:\/private)?\/tmp|\/var\/tmp|\/dev\/shm|(?:\.\.\/)*(?:var\/)?tmp)\/(.+)$/;
const EMBEDDED_EPHEMERAL_TMP = /(?:file:\/\/)?(?:(?:\/private)?\/tmp|\/var\/tmp|\/dev\/shm)\/[^\s"\x27`)]+/g;
const EMBEDDED_PROJECT_TMP = /(?:file:\/\/)?(?:\/[^\s"\x27`)]*\/)?\.project\/tmp(?:\/[^\s"\x27`)]*)?/g;

const hasRawEphemeralPath = value =>
  value.includes('/tmp/') || value.includes('.project/tmp/') || value.includes('/dev/shm/')
  || value.includes('var/tmp/') || value.includes('../tmp/') || value.includes('"tmp/') || value.startsWith('tmp/');

function normalizeIdentityPath(value) {
  if (typeof value !== 'string' || !value || !hasRawEphemeralPath(value)) return value;
  const normalized = value.replaceAll('\\', '/');
  if (/(?:^|\/)\.project\/tmp(?:\/|$)/.test(normalized)) return '.project/tmp';
  const match = EPHEMERAL_TMP_PATH.exec(normalized);
  if (match) {
    const anchor = EPHEMERAL_REPO_ANCHOR.exec(match[1]);
    if (anchor) return anchor[1];
    const base = match[1].split('/').filter(Boolean).at(-1);
    return base ? `<tmp>/${base}` : '<tmp>';
  }
  return value;
}

function normalizeIdentityEntry(entry) {
  if (typeof entry !== 'string' || !entry || !hasRawEphemeralPath(entry)) return entry;
  const space = entry.indexOf(' ');
  if (space < 0) return normalizeIdentityPath(entry);
  const head = entry.slice(0, space);
  const tail = entry.slice(space + 1);
  if (!/[\s"\x27`]/.test(tail)) return `${head} ${normalizeIdentityPath(tail)}`;
  return `${head} ${tail
    .replace(EMBEDDED_PROJECT_TMP, '.project/tmp')
    .replace(EMBEDDED_EPHEMERAL_TMP, match => normalizeIdentityPath(match.replace(/^file:\/\//, '')))}`;
}

function normalizeIdentityProjects(projects) {
  return [...new Set((projects ?? []).map(normalizeIdentityPath))].sort();
}

function normalizeIdentityTuple(className, component, entry, projects) {
  return [className, normalizeIdentityPath(component), normalizeIdentityEntry(entry), normalizeIdentityProjects(projects)];
}

function identityEntry(item) {
  // The wire entry is unchanged for retained brokers. This broker owns the
  // preparation history key used for offers, grants, and completion samples.
  const scoped = item.exactPreparationScope === 'host-native' && item.entry === 'vitest'
    && typeof item.component === 'string' && item.component.replaceAll('\\', '/') === 'apps/cli';
  return scoped ? EXACT_CLI_HOST_NATIVE_VITEST_ENTRY : item.entry;
}

// Systemic 20:31Z: class + component + script/entry + sorted projects, never argv.
const identityKey = item => typeof item.entry === 'string' && item.entry && typeof item.component === 'string'
  ? JSON.stringify(normalizeIdentityTuple(item.resourceClass ?? item.className, item.component, identityEntry(item), identityProjects(item))) : null;

const socketGone = error => error.code === 'ECONNREFUSED' || error.code === 'ENOENT';
const validDuration = value => (value.p99DurationMs === undefined && value.durationClass === undefined)
  || (Number.isFinite(value.p99DurationMs) && value.p99DurationMs > 0
    && typeof value.durationClass === 'string' && /^[a-z][a-z0-9-]*$/.test(value.durationClass));

async function lockFile(fd, path) {
  // flock locks the inherited open-file description. Retaining the original
  // FD keeps the lock after this one-shot utility exits.
  await new Promise((resolveLocked, reject) => {
    const child = spawn('flock', ['--exclusive', '3'], { stdio: ['ignore', 'ignore', 'ignore', fd] });
    child.once('error', reject);
    child.once('exit', status => status === 0 ? resolveLocked()
      : reject(Object.assign(new Error('Admission lock unavailable'), { code: 'HSTACK_ADMISSION_UNAVAILABLE', path })));
  });
}

async function withStartupLock(root, run, inheritedFd) {
  const path = join(root, 'broker-start.lock');
  const fd = inheritedFd ?? openSync(path, 'a', 0o600);
  try {
    if (inheritedFd === undefined) await lockFile(fd, path);
    return await run();
  } finally { closeSync(fd); }
}

async function socketListening(address) {
  const peer = createConnection(address);
  try {
    await new Promise((resolveConnected, reject) => {
      peer.once('connect', resolveConnected);
      peer.once('error', reject);
    });
    return true;
  } catch (error) {
    if (socketGone(error)) return false;
    throw error;
  } finally { peer.destroy(); }
}

/** Physical availability already excludes resident pages. Charge only
 * the growth still possible within each grant. */
export async function readAdmissionMemorySample({ slots = [],
  readProcesses = () => readLinuxWorkerProcesses({ includeEnvironment: false }),
  readMemory = readLinuxAdmissionMemory } = {}) {
  const roots = new Set(slots.map(slot => slot.pid));
  const residentByRoot = new Map();
  const slotRssKiB = new Map();
  for (const { pid, scopeWorkingSetKiB } of slots) {
    if (scopeWorkingSetKiB === undefined) continue;
    residentByRoot.set(pid, scopeWorkingSetKiB);
  }
  // Unscoped jobs (for example without user systemd) retain tree accounting.
  // Their PID ancestry needs process metadata, never service discovery.
  const unscopedRoots = new Set(slots.filter(slot =>
    slot.hasPayload !== false && !residentByRoot.has(slot.pid)).map(slot => slot.pid));
  const processes = unscopedRoots.size ? await readProcesses() : new Map();
  for (const process of processes.values()) {
    let pid = process.pid;
    while (pid > 1 && !roots.has(pid)) {
      const parent = processes.get(pid)?.parentPid;
      if (!parent || parent === pid) { pid = 0; break; }
      pid = parent;
    }
    if (unscopedRoots.has(pid)) {
      if (Number.isSafeInteger(process.rssKiB) && process.rssKiB >= 0) {
        slotRssKiB.set(pid, (slotRssKiB.get(pid) ?? 0) + process.rssKiB);
      }
      const proportional = process.pssKiB;
      const exact = Number.isSafeInteger(proportional) && proportional >= 0;
      const resident = exact ? proportional : 0;
      residentByRoot.set(pid, (residentByRoot.get(pid) ?? 0) + resident);
    }
  }
  const memory = await readMemory();
  if (!Number.isSafeInteger(memory.availableMemoryKiB) || memory.availableMemoryKiB < 0
    || !Number.isSafeInteger(memory.totalMemoryKiB) || memory.totalMemoryKiB < 0) {
    throw Object.assign(new Error('Memory observation unavailable'), { code: 'HSTACK_MEMORY_UNAVAILABLE' });
  }
  const residentMemoryKiB = [...residentByRoot.values()].reduce((sum, value) => sum + value, 0);
  const creditedResidentMemoryKiB = residentMemoryKiB;
  const pendingKiB = slots.reduce((sum, slot) => sum + growthKiB(slot, slotResidentKiB(slot, residentByRoot)), 0);
  const reservedMemoryKiB = pendingKiB + residentMemoryKiB;
  const availableKiB = Math.min(memory.availableMemoryKiB, hostRoomKiB(memory));
  const achievableMemoryKiB = Math.max(0, Math.min(memory.totalMemoryKiB, availableKiB + residentMemoryKiB));
  const achievableHostAvailableMemoryKiB = memory.hostAvailableMemoryKiB === undefined ? undefined
    : Math.min(memory.hostTotalMemoryKiB ?? memory.totalMemoryKiB, memory.hostAvailableMemoryKiB + residentMemoryKiB);
  return { ...memory, slotRssKiB, residentByRoot, reservedMemoryKiB, residentMemoryKiB, creditedResidentMemoryKiB,
    unscopedCensusRoots: unscopedRoots.size,
    achievableMemoryKiB, ...(achievableHostAvailableMemoryKiB !== undefined ? { achievableHostAvailableMemoryKiB } : {}),
    unreservedMemoryKiB: Math.max(0, availableKiB - pendingKiB) };
}

/** One Linux host authority. The control connection carries the finite
 * admission handshake; a client-owned pathname listener carries job lifetime.
 * The existing private root's OS permissions are the sole peer boundary. */
const HOST_LEGACY_ROOT = '/tmp/happier-heavyweight-admission-v3';

function resolveOldLockPath(root, legacyRoot) {
  if (legacyRoot) {
    // Pre-broker launchers could only use the historical root owned by their
    // own UID. Keep their original flock inode for the account that owns it.
    let directory = lstatSync(legacyRoot, { throwIfNoEntry: false });
    if (!directory) {
      mkdirSync(legacyRoot, { recursive: true, mode: 0o700 });
      directory = lstatSync(legacyRoot);
    }
    if (directory.isDirectory() && directory.uid === process.getuid()) return join(legacyRoot, 'lock');
  }
  return join(root, 'old-admission.lock');
}

const diskClassFor = request => request.resourceClass === 'gate-entry-loads' ? request.resourceClass : request.className;
// A run that finished on its own measures its memory, test failures included
// (ITERATION 2026-12-23: whole-suite App runs exit 1). A signal, OOM kill or
// cancellation (>= 128, or no terminal status) may have stopped it early.
const measuredExit = code => Number.isSafeInteger(code) && code >= 0 && code < 128;
const requestsDiskWrite = request => Boolean(request.cacheBaseDir)
  && requiresAdmissionDiskWrite(diskClassFor(request), request.requiredAdditionalBytes, request.resourceClass);
const canClaimFocusedSource = item => item.noWait && !item.capacityHeadWatch && item.focusedWorktree
  && item.component === 'apps/cli' && item.resourceClass === 'focused-validation-cli'
  && item.focusedSourceRepo && item.revisionInstall?.identity && item.diskScratch;
// A conditional reader reserves bytes before READY but never the writer turn.
const holdsDiskWrite = slot => slot && !slot.diskIdle && (slot.admitted || !slot.writerWait)
  && (slot.recoveringDisk || slot.diskReservations?.length > 0);
const releasesDiskSpaceWhenIdle = slot => slot.diskRequest?.resourceClass === 'gate-entry-loads';
const heldDiskBytes = (slot, entry) => entry.bytes - (slot.diskIdle ? entry.installBytes ?? 0 : 0);

function coversRevisionInstall(slot, request) {
  const install = slot?.diskRequest?.revisionInstall;
  return install && !slot.diskIdle && request.className === 'dependency-install'
    && request.requiredAdditionalBytes === install.requiredAdditionalBytes
    && request.cacheBaseDir === install.cacheBaseDir && request.scratchRoot === install.scratchRoot
    && dirname(request.repoDir) === slot.diskRequest.diskScratch
    && (request.minimumFreeBytes ?? 0) <= (slot.diskRequest.minimumFreeBytes ?? 0)
    && slot.diskReservations.some(entry => entry.installBytes === install.requiredAdditionalBytes);
}
const execFileAsync = promisify(execFile);

function privateDiskScratch(path) {
  if (typeof path !== 'string' || !isAbsolute(path)) return;
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info?.isDirectory() && info.uid === process.getuid() && !(info.mode & 0o077)) return info;
}

function inheritedDiskScratch(pid) {
  try {
    const env = new Map(readFileSync(`/proc/${pid}/environ`, 'utf8').split('\0').map(entry => {
      const separator = entry.indexOf('=');
      return [entry.slice(0, separator), entry.slice(separator + 1)];
    }));
    const scratch = env.get('HAPPIER_REMOTE_EXEC_COMMAND_TEMP');
    if (scratch && (env.get('P03_COMMIT_TREE_WORK_DIR') || env.get('TMPDIR')) === scratch) return scratch;
  } catch (error) {
    if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error;
  }
}

function diskSlotRequest({ repoDir, cacheBaseDir, className, resourceClass, minimumFreeBytes, requiredAdditionalBytes, scratchRoot, diskScratch, outputRoot, revisionInstall }) {
  return { repoDir, cacheBaseDir, className, resourceClass, minimumFreeBytes, requiredAdditionalBytes, scratchRoot, diskScratch, outputRoot, revisionInstall };
}

function diskIdlePath(slot) {
  return join(slot.diskRequest.diskScratch, `.admission-disk-idle-${slot.pid}`);
}

function yieldDiskWriter(slot) {
  if (!slot.diskIdle) writeFileSync(diskIdlePath(slot), '', { flag: 'wx', mode: 0o600 });
  slot.diskIdle = true;
}

export function createAdmissionBroker({ root,
  legacyRoot = root === HOST_ADMISSION_ROOT ? HOST_LEGACY_ROOT : undefined,
  oldLockPath, oldLockFd, startupLockFd, sampleResources = readAdmissionMemorySample, readCpuCapacity = availableParallelism,
  readCpuPressure, readIoFullPressure, readRotationalDisk, readHostMemory = readLinuxHostMemory,
  readAdmittedCpuCores = createJobScopeCpuObserver({ windowMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS }),
  readHostLoad = () => loadavg()[0],
  readSlotWorkingSetKiB = readProcessJobScopeWorkingSetKiB, readSlotCpuUsageUsec = readProcessJobScopeCpuUsageUsec,
  readSlotMemoryPeakBytes = readProcessJobScopeMemoryPeakBytes, readSlotOomKillCount = readProcessJobScopeOomKillCount,
  admitDisk = request => request.cacheBaseDir
    ? admitWorkerDiskBudget({ ...request, commandClass: diskClassFor(request) }) : { admitted: true },
  checkDisk = request => request.cacheBaseDir
    ? inspectWorkerDiskBudget({ ...request, commandClass: diskClassFor(request) }) : { admitted: true } } = {}) {
  const slots = new Map();
  const pendingPublicationTurns = new Set();
  const waiting = [];
  const observedSince = Date.now();
  const recentlyFinished = [];
  const controls = new Set();
  const pendingConnections = new Set();
  const subscribers = new Map();
  const capacityWatches = new Map();
  let overrunWake;
  let stallObservation;
  const watchers = new Map();
  const pendingResourceChanges = new Set();
  let resourceCatchUp;
  let nextDiskScratchScanAt = 0;
  let diskScratchCredits = new WeakMap();
  let diskScratchScan;
  let rootWatcher;
  // Backfills admitted since this broker started (published in status).
  let backfillCount = 0;
  let sample = { availableMemoryKiB: 0, totalMemoryKiB: 0, reservedMemoryKiB: 0,
    residentMemoryKiB: 0, unreservedMemoryKiB: 0, achievableMemoryKiB: 0 };
  let ramDisk = null;
  let totalCpuCores;
  let rotationalDisk;
  let cpu = { pressure: 0, slotCharges: new Map() };
  let sampleCount = 0;
  let arrivalOrder = 0;
  let headPledge;
  let serial = Promise.resolve();
  const pendingGrantWrites = new Set();
  let closing = false;
  let server;
  let started = false;
  let heldOldLockFd = oldLockFd;

  let identityPeaks;
  const successfulWorkingSetClasses = new Set();
  // Old price windows contain only numbers. Recover successful observations
  // once, before the next write records the class provenance in the same file.
  function recoverWorkingSetPrices() {
    const successes = new Map();
    for (const line of readFileSync(join(root, 'completed-slot-memory.jsonl'), 'utf8').split('\n')) {
      if (!line) continue;
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!measuredExit(row?.exitCode) || !(row.peakWorkingSetKiB > 0)) continue;
      const name = row.resourceClass ?? row.className;
      if (!successes.has(name)) successes.set(name, new Set());
      successes.get(name).add(row.peakWorkingSetKiB);
    }
    // Match only retained class/value pairs. Never revive an expired sample.
    for (const { identity: [name], samples } of identityPeaks.values()) {
      if (samples.some(value => successes.get(name)?.has(value))) successfulWorkingSetClasses.add(name);
    }
    for (const [key, row] of identityPeaks) {
      const name = row.identity[0];
      if (!successfulWorkingSetClasses.has(name)) continue;
      row.samples = row.samples.filter(value => successes.get(name).has(value));
      if (!row.samples.length) identityPeaks.delete(key);
    }
  }
  function recordedIdentityPeaks() {
    if (identityPeaks) return identityPeaks;
    identityPeaks = new Map();
    try {
      const { successfulWorkingSets, ...history } = JSON.parse(readFileSync(join(root, IDENTITY_PEAKS_FILENAME), 'utf8'));
      for (const [key, peaks] of Object.entries(history)) {
        if (!Array.isArray(peaks) || !peaks.length || !peaks.every(peak => Number.isSafeInteger(peak) && peak > 0)) continue;
        try {
          const identity = JSON.parse(key);
          if (Array.isArray(identity) && identity.length === 4 && identity[0] !== RETIRED_SCOPE_PEAK_PREFIX
            && identity.slice(0, 3).every(part => typeof part === 'string')
            && Array.isArray(identity[3]) && identity[3].every(project => typeof project === 'string')) {
            const normalized = hasRawEphemeralPath(key) ? normalizeIdentityTuple(...identity) : identity;
            const normalizedKey = normalized === identity ? key : JSON.stringify(normalized);
            const existing = identityPeaks.get(normalizedKey)?.samples ?? [];
            identityPeaks.set(normalizedKey, { identity: normalized, samples: [...existing, ...peaks].slice(-IDENTITY_PEAK_WINDOW) });
          }
        } catch (error) { recordFailure(error); }
      }
      if (Array.isArray(successfulWorkingSets)) {
        for (const name of successfulWorkingSets) successfulWorkingSetClasses.add(name);
      } else if (identityPeaks.size) recoverWorkingSetPrices();
    } catch (error) { if (error.code !== 'ENOENT') recordFailure(error); }
    return identityPeaks;
  }
  let identityDurations;
  function recordedIdentityDurations() {
    if (identityDurations) return identityDurations;
    identityDurations = new Map();
    try {
      for (const [key, durations] of Object.entries(JSON.parse(readFileSync(join(root, IDENTITY_DURATIONS_FILENAME), 'utf8')))) {
        if (!Array.isArray(durations) || !durations.every(value => Number.isFinite(value) && value > 0)) continue;
        let normalizedKey = key;
        try {
          const identity = JSON.parse(key);
          if (Array.isArray(identity) && identity.length === 4
            && identity.slice(0, 3).every(part => typeof part === 'string')
            && Array.isArray(identity[3]) && identity[3].every(project => typeof project === 'string')) {
            if (hasRawEphemeralPath(key)) normalizedKey = JSON.stringify(normalizeIdentityTuple(identity[0], identity[1], identity[2], identity[3]));
          }
        } catch { /* retain legacy non-tuple duration keys */ }
        identityDurations.set(normalizedKey, [...(identityDurations.get(normalizedKey) ?? []), ...durations].slice(-DURATION_WINDOW));
      }
    } catch (error) { if (error.code !== 'ENOENT') recordFailure(error); }
    return identityDurations;
  }
  function recordIdentityDuration(key, durationMs) {
    const durations = recordedIdentityDurations();
    learnedClassMaximums = undefined;
    durations.set(key, [...(durations.get(key) ?? []), durationMs].slice(-DURATION_WINDOW));
    const duration = recordedIdentityDuration(key);
    for (const item of waiting) {
      // A provisional offer can return to this queue. Admitted slots keep their original estimate.
      if (item.identityKey === key) item.identityDuration = duration;
    }
    const target = join(root, IDENTITY_DURATIONS_FILENAME);
    writeFileSync(`${target}.tmp`, JSON.stringify(Object.fromEntries(durations)), { mode: 0o600 });
    renameSync(`${target}.tmp`, target);
  }
  function recordedIdentityDuration(key) {
    const p99DurationMs = key === null ? null : nearestRankP99(recordedIdentityDurations().get(key) ?? []);
    return p99DurationMs > 0 ? { durationClass: IDENTITY_DURATION_CLASS, p99DurationMs } : undefined;
  }
  // A caller's run estimate takes precedence. Only the identity fallback changes while queued.
  const projectedDuration = item => item.p99DurationMs === undefined && item.identityDuration ? item.identityDuration : item;
  const roundPeak = peakKiB => Math.ceil(peakKiB / IDENTITY_FLOOR_ROUNDING_KIB) * IDENTITY_FLOOR_ROUNDING_KIB;
  // Keep the kernel's lifetime peak separate from event-sampled identity
  // history. A class lookup is bounded by the existing history window.
  function scopePeakKey(item) {
    // Keep the existing scoped/full compiler and host-native CLI preparation
    // boundaries. A small preparation cannot size an unrelated full payload.
    const resourceClass = item.resourceClass ?? item.className;
    const entry = item.identityKey ? JSON.parse(item.identityKey)[2] : identityEntry(item);
    // A test suite raised to a compiler class because some of its tests run
    // the compiler keeps its own peak: an App suite reached 23.5 GiB on nl3
    // (2026-12-23) while that class's typechecks used 6-9 GiB.
    const scope = isScopedCoherence(item) ? COMMIT_TYPE_COHERENCE_SCOPED_PROJECT
      : entry === EXACT_CLI_HOST_NATIVE_VITEST_ENTRY ? entry
        : item.compilerTestSuite === true ? item.identityKey ?? identityKey(item) : '';
    // A CLI/server comparison reached 14.8 GiB while the six-project comparison needed 31.2 GiB.
    const projects = isCoherence(item) ? normalizeIdentityProjects(identityProjects(item)) : [];
    return JSON.stringify([SCOPE_PEAK_PREFIX, resourceClass, scope, projects]);
  }
  // A class carries commands of different sizes: focused unit tests and their
  // wrappers, or CLI typechecks (7-10 GiB on nl3, 2026-12-24) and CLI builds
  // (17 GiB). Use the command's own measured peaks once it has some; a cold
  // command keeps the class peak. Comparisons follow their project set, and
  // browser classes book the class's largest peak (nl4 102 GiB).
  function commandPeakKey(item) {
    const resourceClass = item.resourceClass ?? item.className;
    if (isCoherence(item) || HEAVYWEIGHT_COMMAND_RESOURCES[resourceClass]?.reservesMeasuredClassPeak) return;
    const key = item.identityKey ?? identityKey(item);
    const own = key && JSON.stringify([SCOPE_PEAK_PREFIX, resourceClass, key, []]);
    return own === scopePeakKey(item) ? undefined : own;
  }
  function recordedScopePeakKiB(item) {
    const history = recordedIdentityPeaks();
    const peaks = (history.get(commandPeakKey(item)) ?? history.get(scopePeakKey(item)))?.samples;
    return peaks ? Math.max(...peaks) : null;
  }
  function recordedClassPeakKiB(resourceClass) {
    if (!HEAVYWEIGHT_COMMAND_RESOURCES[resourceClass]?.reservesMeasuredClassPeak) return undefined;
    let peak = 0;
    for (const { identity, samples } of recordedIdentityPeaks().values()) {
      if (identity[0] === resourceClass) peak = Math.max(peak, ...samples);
    }
    return peak || undefined;
  }
  function recordedIdentityPeakKiB(item) {
    const resourceClass = item.resourceClass ?? item.className;
    const classPeak = recordedClassPeakKiB(resourceClass);
    if (classPeak !== undefined) return classPeak;

    const key = identityKey(item);
    const own = recordedIdentityPeaks().get(key)?.samples;
    if (own) return nearestRank(own, 0.95);

    const normalizedEntry = normalizeIdentityEntry(identityEntry(item));
    // A proven host-only preparation and an unproven CLI command must never
    // size each other's cold runs through the class-level fallback.
    if (normalizedEntry === EXACT_CLI_HOST_NATIVE_VITEST_ENTRY
      || HEAVYWEIGHT_COMMAND_RESOURCES[resourceClass]?.coldMemoryRequiresExactIdentity) return undefined;
    const projects = normalizeIdentityProjects(identityProjects(item));
    const projectSet = JSON.stringify(projects);
    const supersets = [];
    const family = [];
    const sameProjects = [];
    const sameClass = [];
    // Use one vote per related identity so a frequently run job cannot
    // dominate the estimate for a newly seen command.
    for (const { identity, samples } of recordedIdentityPeaks().values()) {
      const [recordedClass, , entry, recordedProjects] = identity;
      if (recordedClass !== resourceClass || entry === EXACT_CLI_HOST_NATIVE_VITEST_ENTRY) continue;
      const typical = nearestRank(samples, 0.5);
      sameClass.push(typical);
      if (key === null) continue;
      if (entry === normalizedEntry) {
        family.push(typical);
        if (projects.length && projects.every(inner => recordedProjects.some(outer =>
          outer === '.' || outer === inner || inner.startsWith(`${outer}/`)))) supersets.push(typical);
      }
      if (projects.length && JSON.stringify(recordedProjects) === projectSet) sameProjects.push(typical);
    }
    return nearestRank(supersets, 0.5) ?? nearestRank(family, 0.5)
      ?? nearestRank(sameProjects, 0.5) ?? nearestRank(sameClass, 0.5);
  }
  function recordedIdentityCpuMilliCores(key) {
    return key ? nearestRank(recordedIdentityPeaks().get(cpuHistoryKey(key))?.samples ?? [], 0.95) : undefined;
  }
  function workerCeiling(item, cold) {
    // A smaller explicit limit retains modes such as single-threaded TypeScript.
    // A current catalog declaration still follows exact-identity history.
    if (Number.isSafeInteger(item.cpuCost) && item.cpuCost !== cold) return item.cpuCost;
    const observed = recordedIdentityCpuMilliCores(identityKey(item));
    return Math.min(totalCpuCores, observed === undefined ? cold : Math.ceil(observed * 1.5 / 1000));
  }
  function requestedColdFloorKiB(item) {
    // Retained clients can resend an earlier catalog default during succession.
    // Translate those specific defaults and preserve an explicit request.
    const resourceClass = item.resourceClass ?? item.className;
    if (item.resourceClass === 'compilation' && item.floorKiB === 38 * 1024 * 1024) {
      return HEAVYWEIGHT_COMMAND_RESOURCES.compilation.memoryKiB;
    }
    if (resourceClass === 'package-dist' && item.floorKiB === 5.5 * 1024 * 1024) {
      return HEAVYWEIGHT_COMMAND_RESOURCES['package-dist'].memoryKiB;
    }
    return item.floorKiB;
  }
  // Owner 2026-12-21 (r277): a job books its measured peak, without headroom or
  // a class minimum. A job without a measurement books its class's catalog
  // value, the recorded worst case behind that class.
  function recordedIdentityFloorKiB(item, scopePeak = recordedScopePeakKiB(item),
    peak = scopePeak ?? recordedIdentityPeakKiB(item)) {
    if (item.compilerMemoryMeasurement === true) return item.requestedFloorKiB ?? item.floorKiB;
    const resourceClass = item.resourceClass ?? item.className;
    // A comparison's need follows its own project set (8-46 GiB on nl3,
    // 2026-12-23), so related comparisons cannot stand in for it.
    const ownPeaks = isCoherence(item) && scopePeak === null ? recordedIdentityPeaks().get(identityKey(item))?.samples : undefined;
    const identityPeak = isCoherence(item) ? ownPeaks && nearestRank(ownPeaks, 0.95) : peak;
    const measured = scopePeak ?? (identityPeak === undefined ? undefined : roundPeak(identityPeak));
    const catalogKiB = item.compilerBudget || isCoherence(item) ? HEAVYWEIGHT_COMMAND_RESOURCES[resourceClass]?.memoryKiB ?? 0 : 0;
    const floorKiB = measured ?? Math.max(requestedColdFloorKiB(item), catalogKiB);
    return Math.min(floorKiB, item.compilerBudget?.scopeLimitKiB ?? Infinity);
  }
  /** Worker-count options follow the same identity rule: with a recorded peak,
   * offer the worker counts whose modelled floor fits inside it (else the
   * smallest), each reserving that peak, never the modelled maximum. */
  function sizeWaitingItem(item) {
    const resourceClass = item.resourceClass ?? item.className;
    const scopePeak = recordedScopePeakKiB(item);
    const peak = scopePeak ?? recordedIdentityPeakKiB(item);
    item.floorKiB = recordedIdentityFloorKiB(item, scopePeak, peak);
    const workerGrant = usesElasticAdmissionWorkers(resourceClass);
    const cold = resolveColdAdmissionCpuCost(resourceClass);
    // Retained clients can resend either legacy CPU field after succession.
    item.mappedCpuCost = [item.cpuCost, item.requestedCpuCores].find(cost =>
      cost === 'host' || (Number.isSafeInteger(cost) && cost > cold));
    item.workerCeiling = item.mappedCpuCost === undefined
      ? workerCeiling(item, cold)
      : Math.min(totalCpuCores, cold);
    if (isCommitEntry(item)) item.workerCeiling = Math.min(totalCpuCores, COMMIT_ENTRY_CPU_SHARE);
    const sourceWebExport = resourceClass === SOURCE_WEB_EXPORT_ADMISSION_CLASS;
    const ceiling = Math.min(totalCpuCores, item.workerCeiling,
      sourceWebExport ? SOURCE_WEB_EXPORT_MEMORY.parallelThreads : totalCpuCores);
    const options = workerGrant ? Array.from({ length: ceiling }, (_, index) => {
      const workers = ceiling - index;
      return { workers, floorKiB: sourceWebExport ? resolveSourceWebExportMemoryFloorKiB(workers) : item.floorKiB };
    }) : item.requestedFloorOptions?.map(option => ({ ...option, workers: Math.min(option.workers, ceiling) }));
    if (peak === undefined || !options) {
      item.floorOptions = options;
      return;
    }
    const within = options.filter(option => option.floorKiB <= item.floorKiB);
    const offered = within.length ? within
      : [options.reduce((smallest, option) => option.workers < smallest.workers ? option : smallest)];
    item.floorOptions = offered.map(option => ({ ...option, floorKiB: item.floorKiB }))
      .sort((left, right) => right.workers - left.workers);
  }
  function recordIdentityResources(slot) {
    const resourceClass = slot.resourceClass ?? slot.className;
    // A killed or interrupted workload may have reached only its startup peak.
    // A memory kill is still a lower bound for the class (P03 2026-12-23 22:05).
    const scopeKey = (measuredExit(slot.exitCode) || slot.memoryKilled) && slot.floorKiB > 0 && Number.isSafeInteger(slot.cgroupMemoryPeakBytes) && slot.cgroupMemoryPeakBytes > 0
      && Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, resourceClass) && scopePeakKey(slot);
    const memoryKey = slot.workingSetIdentity && identityKey(slot.workingSetIdentity);
    const cpuKey = slot.exitCode === 0 && slot.cpuMilliCores && cpuHistoryKey(slot.identityKey);
    if (!scopeKey && !memoryKey && !cpuKey) return;
    const peaks = recordedIdentityPeaks();
    const append = (key, sample) => {
      const row = peaks.get(key) ?? { identity: JSON.parse(key), samples: [] };
      row.samples = [...row.samples, sample].slice(-IDENTITY_PEAK_WINDOW);
      peaks.set(key, row);
    };
    if (scopeKey) {
      // The kernel's lifetime peak includes page cache, about 2 GiB of a compile.
      // Price a closely sampled job by its working set. A gap can hide the real
      // peak, so any other job keeps the kernel's value.
      const sampleGapMs = Math.max(slot.maxGapMs, slot.terminalObservedAt - slot.lastSampleAt);
      const kernelPeak = Math.ceil(slot.cgroupMemoryPeakBytes / 1024);
      const peak = slot.peakWorkingSetKiB > 0 && sampleGapMs <= 2 * DEFAULT_FILE_CHANGE_CATCH_UP_MS
        ? Math.min(slot.peakWorkingSetKiB, kernelPeak) : kernelPeak;
      append(scopeKey, peak);
      const commandKey = commandPeakKey(slot);
      if (commandKey) append(commandKey, peak);
    }
    if (memoryKey && (measuredExit(slot.exitCode) || !successfulWorkingSetClasses.has(resourceClass))) {
      if (measuredExit(slot.exitCode) && !successfulWorkingSetClasses.has(resourceClass)) {
        // The first successful payload supersedes fallback prices for all
        // entries in this class, including after a broker succession.
        for (const [key, row] of peaks) if (row.identity[0] === resourceClass) peaks.delete(key);
        successfulWorkingSetClasses.add(resourceClass);
      }
      append(memoryKey, slot.peakWorkingSetKiB);
    }
    if (cpuKey) append(cpuKey, slot.cpuMilliCores);
    const target = join(root, IDENTITY_PEAKS_FILENAME);
    const persisted = Object.fromEntries(Array.from(peaks, ([key, row]) => [key, row.samples]));
    persisted.successfulWorkingSets = [...successfulWorkingSetClasses];
    writeFileSync(`${target}.tmp`, JSON.stringify(persisted), { mode: 0o600 });
    renameSync(`${target}.tmp`, target);
    // A retained waiter can gain its first class, family or exact sample while queued.
    const refresh = item => {
      if (!item.slot && (item.resourceClass ?? item.className) === resourceClass) sizeWaitingItem(item);
    };
    for (const item of waiting) refresh(item);
    // A parked offer must use the same price as its next acquire. Otherwise
    // the old cold floor can suppress the very edge that would wake it.
    for (const watch of capacityWatches.values()) {
      for (const { offer } of watch.bounds.values()) if (offer) refresh(offer);
    }
  }

  // A confirmed grant decides which side of a contested aged turn goes
  // next. A provisional offer, refusal or placement probe never spends it.
  let nextTurn;
  const nextServiceClass = () => nextTurn === 'aged' ? 'aged' : 'focused';
  const worktreeFocus = item => item.focusedWorktree === true;
  const protectedTurn = (item, now) => item.queueFirst || overdue(item, now);
  const freshFocused = (item, now) => FOCUSED_TEST_CLASSES.has(item.resourceClass ?? item.className)
    && !protectedTurn(item, now);
  const waitingOnlyForDisk = item => item?.waitingForDisk && !item.waitingForMemory && !item.waitingForCpu;
  // Vitest timeouts include time spent runnable behind the host's backlog.
  // A load above one task per logical core rules out even the aged-head CPU exception.
  let hostLoad = 0;
  const uiLoadBlocked = item => (item.resourceClass ?? item.className) === 'focused-validation-ui'
    && hostLoad > totalCpuCores;
  const reload = item => {
    const resourceClass = item.resourceClass ?? item.className;
    // The shared checkout server prepares repo-dev readiness under the
    // source-bundle resource budget. Identity captures share its lock.
    return resourceClass === SOURCE_RELOAD_ADMISSION_CLASS
      || (resourceClass === 'source-bundle' && item.ownPriority === PRODUCER_RANK
        && item.preparesClass === SOURCE_RELOAD_ADMISSION_CLASS);
  };
  const compareArrival = (left, right) => left.arrivedAt - right.arrivedAt
    || (left.queueOrder ?? left.arrivalOrder) - (right.queueOrder ?? right.arrivalOrder)
    || left.arrivalOrder - right.arrivalOrder;
  const compareService = now => (left, right) => {
    if (left.queueFirst || right.queueFirst) return Number(right.queueFirst) - Number(left.queueFirst) || compareArrival(left, right);
    const leftOverdue = overdue(left, now);
    const rightOverdue = overdue(right, now);
    if (leftOverdue || rightOverdue) return Number(rightOverdue) - Number(leftOverdue) || compareArrival(left, right);
    return Number(reload(right)) - Number(reload(left))
      || right.headPriority - left.headPriority
      || compareArrival(left, right);
  };
  // Order is a function of time and of who waits on a shared step; re-derive it
  // on every pass, never on a timer.
  const orderWaiting = () => {
    const stepRanks = new Map();
    for (const item of waiting) {
      if (item.slot || !PREPARATION_ADMISSION_CLASSES.has(item.resourceClass ?? item.className)) continue;
      const key = preparationStepKey(item);
      stepRanks.set(key, Math.max(stepRanks.get(key) ?? 0, item.preparedPriority));
    }
    for (const item of waiting) {
      if (PREPARATION_ADMISSION_CLASSES.has(item.resourceClass ?? item.className)) {
        item.headPriority = Math.max(item.ownPriority, stepRanks.get(preparationStepKey(item)) ?? 0);
      }
    }
    return waiting.sort(compareService(Date.now()));
  };

  function remainingSlotTimeMs(slot, now) {
    const { p99DurationMs } = projectedDuration(slot);
    return p99DurationMs > 0 && Number.isFinite(slot.admittedAt)
      ? slot.admittedAt + p99DurationMs - now : undefined;
  }
  const memoryWaitReason = (check, requiredKiB, availableKiB) => ({ check, requiredKiB, availableKiB });
  function slotResourceBudget(observation = cpu) {
    const { pressure, slotCharges } = observation;
    let pendingKiB = 0;
    let reservedCpuCores = 0;
    for (const slot of slots.values()) {
      pendingKiB += growthKiB(slot, residentOf(slot));
      reservedCpuCores += slotCharges.get(slot) ?? slot.cpuCores;
    }
    const availableKiB = Math.min(sample.availableMemoryKiB, hostRoomKiB(sample));
    return { pendingKiB, reservedMemoryKiB: pendingKiB + (sample.residentMemoryKiB ?? 0),
      totalCpuCores, reservedCpuCores, cpuPressureCores: pressure,
      unreservedCpuCores: Math.max(0, totalCpuCores - reservedCpuCores - pressure),
      unreservedMemoryKiB: Math.max(0, availableKiB - pendingKiB) };
  }
  function canRepriceCpu(slot) {
    return hasSlotPayload(slot) && (slot.admitted || slot.recovered) && !slot.missingCpuCharge;
  }
  function readCpuForOffer() {
    hostLoad = readHostLoad();
    const slotCharges = new Map();
    try {
      // Busy host cores over the last complete window. Before the first window
      // completes, nothing is known and the whole host counts as busy.
      const busy = readCpuPressure();
      if (busy === undefined) return { pressure: totalCpuCores, slotCharges };
      if (!Number.isSafeInteger(busy) || busy < 0) {
        throw Object.assign(new Error('Invalid CPU observation'), { code: 'HSTACK_CPU_OBSERVATION_UNAVAILABLE' });
      }
      const hardPids = new Set();
      const repriced = new Map();
      for (const slot of slots.values()) {
        if (slot.floorKiB === 0 || !slot.admitted && !slot.recovered) continue;
        if (canRepriceCpu(slot)) repriced.set(slot.pid, slot);
        else hardPids.add(slot.pid);
      }
      // A pending launch or unreadable scope keeps its grant. Read those
      // scopes first so a shared scope discounts host use only once.
      const onScope = repriced.size ? (pid, cores) => {
        const slot = repriced.get(pid);
        if (slot && !hardPids.has(pid)) slotCharges.set(slot, cores);
      } : undefined;
      const admitted = readAdmittedCpuCores([...hardPids, ...repriced.keys()], onScope);
      return { pressure: Math.max(0, Math.round(busy - admitted)), slotCharges };
    } catch (error) {
      recordFailure(error);
      return { pressure: totalCpuCores, slotCharges: new Map() };
    }
  }
  function accountedCpuCores(item, workers) {
    return workers ?? item.workerCeiling;
  }
  function fitResources(item, memoryKiB, ordinaryCpuCores, offerCpuCores = ordinaryCpuCores) {
    const fittingFor = cpuCores => item.floorOptions?.find(option => option.floorKiB <= memoryKiB
      && accountedCpuCores(item, option.workers) <= cpuCores);
    const fitting = fittingFor(ordinaryCpuCores)
      ?? (offerCpuCores > ordinaryCpuCores ? fittingFor(offerCpuCores) : undefined);
    const fits = item.floorOptions ? fitting !== undefined
      : item.floorKiB <= memoryKiB && accountedCpuCores(item) <= offerCpuCores;
    return { fitting, fits };
  }
  function validQueuePosition(request) {
    return (request.queueFirst === undefined || typeof request.queueFirst === 'boolean')
      && (request.arrivedAt === undefined || (Number.isSafeInteger(request.arrivedAt) && request.arrivedAt >= 0));
  }
  function validCpuRequest(request) {
    return request.cpuCost === undefined || request.cpuCost === 'host' || request.cpuCost === 'workers'
      || (Number.isSafeInteger(request.cpuCost) && request.cpuCost > 0);
  }
  function validCompilerMeasurement(request) {
    return request.compilerMemoryMeasurement === undefined || (request.compilerMemoryMeasurement === true
      && isTypeScriptCompilationClass(request.resourceClass ?? request.className));
  }
  function validCompilerBudget(request) {
    const budget = request.compilerBudget;
    return budget === undefined || (budget && !request.compilerMemoryMeasurement
      && isTypeScriptCompilationClass(request.resourceClass ?? request.className)
      && Number.isSafeInteger(budget.reserveKiB) && budget.reserveKiB >= 0
      && (budget.scopeLimitKiB === undefined || (Number.isSafeInteger(budget.scopeLimitKiB) && budget.scopeLimitKiB > 0)));
  }
  function validHostMemoryFloor(request) {
    return request.autoHostMemoryFloorKiB === undefined
      || (Number.isSafeInteger(request.autoHostMemoryFloorKiB) && request.autoHostMemoryFloorKiB >= 0);
  }
  function minimumCpuCores(item) {
    return item.floorOptions ? Math.min(...item.floorOptions.map(option => accountedCpuCores(item, option.workers))) : accountedCpuCores(item);
  }
  function reserveHead(head) {
    // Eligibility can flap with achievable memory or publication pressure.
    // Keep earned releases on the waiting item until it is admitted or gone.
    headPledge = head ? (head.headPledge ??= { item: head, memoryKiB: 0, cpuCores: 0 }) : undefined;
  }
  const minimumFloor = item => item.floorOptions?.at(-1).floorKiB ?? item.floorKiB;
  function headReservation(head, unreservedMemoryKiB) {
    // P03 ORCH 2026-12-10: once a waiting head's floor fits achievable/real
    // available memory and it waits on memory, hold capacity up to its floor so
    // smaller classes cannot slip past and starve it.
    const floorKiB = head ? minimumFloor(head) : 0;
    const waitingForMemory = Boolean(head && (unreservedMemoryKiB === undefined
      ? head.waitingForMemory !== false : floorKiB > unreservedMemoryKiB));
    const active = Boolean(head && !waitingOnlyForDisk(head)
      && (waitingForMemory || head.headPriority > 0 || protectedTurn(head, Date.now())));
    const pledged = active && headPledge?.item === head;
    return {
      active,
      memoryKiB: !active ? 0
        : (waitingForMemory || head.headPriority >= PRODUCER_RANK) ? floorKiB
          : pledged ? Math.min(floorKiB, headPledge.memoryKiB) : 0,
      cpuCores: pledged ? Math.min(minimumCpuCores(head), headPledge.cpuCores) : 0,
    };
  }
  // A reconnecting client replays slot-started. Adoption of its listener
  // alone cannot spend a grant still waiting to launch.
  const hasSlotPayload = slot => slot.payloadStarted === true;
  const residentOf = slot => hasSlotPayload(slot) ? slotResidentKiB(slot, sampledResidentByRoot) : 0;
  const slotMemoryChargeKiB = slot => {
    const residentKiB = residentOf(slot);
    return residentKiB + growthKiB(slot, residentKiB);
  };
  function hasCommitEntry() {
    return [...slots.values()].some(isCommitEntry);
  }
  const waitsForPublicationTurn = item => pendingPublicationTurns.size > 0 && !item.slot
    && item.observation?.publicationGroups.some(group => group.every(path => pendingPublicationTurns.has(path)));
  const canEnterServiceOrder = item => !item.blocked && !item.settled && !item.socket?.destroyed && !waitsForPublicationTurn(item);
  function hasMemoryForTurn(item, budget) {
    return !retainsCompilerMemoryFloor(item) || minimumFloor(item) <= budget.unreservedMemoryKiB;
  }
  function ordinaryCapacityWaiter(item, budget) {
    return !isCommitEntry(item) && !item.slot && !uiLoadBlocked(item) && canEnterServiceOrder(item) && hasMemoryForTurn(item, budget)
      && memoryCapacityFits(item) && minimumCpuCores(item) <= totalCpuCores
      && minimumFloor(item) <= (sample.achievableHostAvailableMemoryKiB ?? Infinity) - hostMemoryEmergencyKiB(sample.hostTotalMemoryKiB);
  }
  // Admission can reclaim at most every admitted slot's memory. A floor above
  // that waits for memory outside admission to leave, so holding fitting work
  // back gains it nothing (linux1 2026-12-14: 10 h idle behind a 5 GiB floor
  // with 4.3 GiB achievable). Admitted slots count as achievable, so once
  // outside memory leaves, the waiter holds again and they drain for it.
  function slotMemoryAchievable(item) {
    return minimumFloor(item) <= (sample.achievableMemoryKiB ?? sample.availableMemoryKiB);
  }
  function eligibleForHead(item) {
    return canEnterServiceOrder(item) && memoryCapacityFits(item)
      && minimumCpuCores(item) <= totalCpuCores && slotMemoryAchievable(item);
  }
  function canHoldHead(item, budget) {
    // The compiler retains its arrival while fitting jobs can use the host.
    return eligibleForHead(item) && (item.slot || (!uiLoadBlocked(item) && hasMemoryForTurn(item, budget)));
  }
  function canReserveHead(item, pressure, now, budget) {
    return !item.slot && canHoldHead(item, budget)
      && (protectedTurn(item, now) || minimumCpuCores(item) <= totalCpuCores - pressure);
  }
  // A queue-first compiler short of memory lets fitting work pass, but no later
  // waiter may pledge the memory it waits for (linux1 2026-12-23).
  function yieldsToQueueFirstCompiler(item, budget, items) {
    return !item.queueFirst && items.some(other => other.queueFirst && !other.slot && retainsCompilerMemoryFloor(other)
      && eligibleForHead(other) && !hasMemoryForTurn(other, budget));
  }
  function selectServiceHead(pressure, now, budget, items = waiting) {
    const pledges = item => canReserveHead(item, pressure, now, budget) && !yieldsToQueueFirstCompiler(item, budget, items);
    const first = items.find(pledges);
    const current = headPledge?.item;
    if (current && current !== first && (!first || !protectedTurn(first, now)) && items.includes(current)
      && pledges(current)
      && (!first || minimumFloor(first) < minimumFloor(current))) {
      return current;
    }
    return first;
  }
  function memoryCapacityFits(item) {
    const hostTotalMemoryKiB = sample.hostTotalMemoryKiB ?? Infinity;
    return minimumFloor(item) <= Math.min(sample.totalMemoryKiB, hostTotalMemoryKiB - hostMemoryEmergencyKiB(sample.hostTotalMemoryKiB));
  }
  function protectedWaiter(now, budget, items = waiting) {
    // Keep ownership through the client's ready handshake. A workspace block
    // pauses that ownership while preserving the original arrival time.
    return items.find(item => protectedTurn(item, now) && canHoldHead(item, budget));
  }
  function headWaitDetail(item, observation, { requireProvisionalNoWait = false } = {}) {
    const reason = item?.waitReason;
    if (!reason) return null;
    const { device, ...detail } = reason;
    if (reason.check === 'protected-turn' || reason.diskGate === 'io-pressure') return detail;
    let blockingSlot;
    for (const slot of slots.values()) {
      if (slot === item.slot) continue;
      let clearsShortfall;
      switch (reason.check) {
        case 'memory-budget':
        case 'protected-surplus':
          clearsShortfall = slotMemoryChargeKiB(slot) >= reason.requiredKiB - reason.availableKiB;
          break;
        case 'cpu':
          clearsShortfall = (observation.slotCharges.get(slot) ?? slot.cpuCores) >= reason.requiredCores - reason.availableCores;
          break;
        case 'disk':
          clearsShortfall = reason.diskGate === 'rotational-writer' ? holdsDiskWrite(slot)
            : device !== undefined && !(slot.diskIdle && releasesDiskSpaceWhenIdle(slot))
              && slot.diskReservations?.some(entry => entry.device === device
              && heldDiskBytes(slot, entry) >= reason.requiredBytes - reason.availableBytes);
          break;
      }
      if (!clearsShortfall) continue;
      // Only name a blocker when one live slot accounts for the shortfall.
      if (blockingSlot) return detail;
      blockingSlot = slot;
    }
    if (!blockingSlot || (requireProvisionalNoWait && !provisionalNoWaitOffer(blockingSlot))) return detail;
    const { slotId, judgmentFinished, admitted, recovered } = blockingSlot;
    return { ...detail, blockingSlot: { slotId, phase: judgmentFinished ? 'settling' : admitted || recovered ? 'running' : 'offered' } };
  }
  function status(observation = cpu, includeForecast = true, projectedWaiters) {
    const now = Date.now();
    const overruns = [];
    let nextOverrunAt = null;
    let durationHistoryUnavailableCount = 0;
    for (const slot of slots.values()) {
      const { p99DurationMs, durationClass } = slot.identityDuration ?? slot;
      const ownDuration = slot.identityDuration !== undefined || durationClass === slot.className
        || (slot.className === 'validation' && LEGACY_VALIDATION_ADMISSION_CLASSES.includes(durationClass));
      if (!ownDuration || !(p99DurationMs > 0)) {
        durationHistoryUnavailableCount += 1;
        continue;
      }
      if (!Number.isFinite(slot.admittedAt) || slot.judgmentFinished) continue;
      const ageMs = Math.max(0, now - slot.admittedAt);
      const thresholdAt = slot.admittedAt + OVERRUN_P99_MULTIPLIER * p99DurationMs;
      if (now > thresholdAt) {
        const [, component, entry] = slot.identityKey ? JSON.parse(slot.identityKey) : [];
        overruns.push({ slotId: slot.slotId,
          className: Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, slot.className) ? slot.className : 'unknown',
          durationClass, ageMs, p99DurationMs, requester: diagnosticRequester(component, entry) });
      } else {
        nextOverrunAt = nextOverrunAt === null ? thresholdAt + 1 : Math.min(nextOverrunAt, thresholdAt + 1);
      }
    }
    const budget = slotResourceBudget(observation);
    orderWaiting();
    const head = selectServiceHead(observation.pressure, now, budget);
    const turn = protectedWaiter(now, budget);
    const reservation = headReservation(head, budget.unreservedMemoryKiB);
    // Only catalog symbols and numeric resource facts leave this private queue.
    // Never expose request env, paths, PIDs or an arbitrary caller label.
    const symbolicClass = item => Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, item.className) ? item.className : 'unknown';
    const waitingHead = head?.waitReason ? head : waiting.find(item => !item.slot && !item.blocked && item.waitReason);
    const headWait = waitingHead ? { className: symbolicClass(waitingHead), ...headWaitDetail(waitingHead, observation) } : null;
    const buckets = new Map();
    for (const item of waiting) {
      if (item.slot) continue;
      const bucket = { className: symbolicClass(item), floorKiB: item.floorKiB,
        minimumFloorKiB: minimumFloor(item),
        ...(item.floorOptions ? { floorOptions: item.floorOptions.map(({ floorKiB, workers }) => ({ floorKiB, workers })) } : {}) };
      const key = JSON.stringify(bucket);
      const existing = buckets.get(key);
      if (existing) existing.count += 1;
      else buckets.set(key, { ...bucket, count: 1 });
    }
    // Publish the same head reservation used by drain and read-only checks.
    // Publication-blocked demand has no memory reservation.
    const { pendingKiB, ...reportedBudget } = budget;
    const expectedStartMs = includeForecast || projectedWaiters
      ? projectedArrivalStartMs(now, undefined, budget, false, projectedWaiters) : null;
    return { ...sample, ...reportedBudget, ramDisk, overruns, nextOverrunAt, durationHistoryUnavailableCount, backfillCount, headWait,
      ioAdmission: { rotationalDisk, fullPressureLimitAvg10: IO_FULL_PRESSURE_LIMIT_AVG10 },
      head: head ? { className: symbolicClass(head), minimumFloorKiB: minimumFloor(head),
        ageMs: Math.max(0, Date.now() - head.arrivedAt), reservationKiB: reservation.memoryKiB,
        reservationActive: reservation.active, reservationDelayMs: HEAD_RESERVATION_DELAY_MS, headPriority: head.headPriority,
        ...(head.queueFirst ? { queueFirst: true } : {}),
        ...(headPledge?.item === head && headPledge.lastHostBoundAdmissionKiB !== undefined
          ? { lastHostBoundAdmissionKiB: headPledge.lastHostBoundAdmissionKiB } : {}) } : null,
      waitingByClassAndFloor: [...buckets.values()],
      unreservedCpuCores: turn && !waitingOnlyForDisk(turn) ? 0
        : Math.max(0, budget.unreservedCpuCores - reservation.cpuCores),
      queuedCpuCores: waiting.reduce((sum, item) => sum + (item.slot ? 0 : accountedCpuCores(item, item.floorOptions?.[0]?.workers)), 0),
      unreservedMemoryKiB: Math.max(0, budget.unreservedMemoryKiB - reservation.memoryKiB),
      queuedMemoryKiB: waiting.reduce((sum, item) => sum + (item.slot ? 0 : item.floorKiB), 0),
      ...(includeForecast ? { expectedStartMs } : {}),
      activeCount: slots.size, waitingCount: waiting.filter(item => !item.slot).length, sampleCount };
  }
  function pruneFinished(now) {
    while (recentlyFinished[0]?.finishedAt < now - RECENT_JUDGMENT_WINDOW_MS) recentlyFinished.shift();
  }

  function stallMonitored(slot) {
    return (slot.admitted || slot.recovered) && Number.isFinite(slot.admittedAt)
      && slot.peer && !slot.peer.destroyed && !slot.judgmentFinished;
  }
  function recordStallProgress(slot) {
    slot.lastOutputAt = Date.now();
    slot.stallSent = false;
  }
  function refreshStallObservation() {
    if (closing || ![...slots.values()].some(stallMonitored)) {
      clearInterval(stallObservation);
      stallObservation = undefined;
    } else if (!stallObservation) {
      stallObservation = setInterval(sampleStallObservation, STALL_CPU_SAMPLE_MS);
      stallObservation.unref();
    }
  }
  let learnedClassMaximums;
  function collectLearnedClassMaximums() {
    if (learnedClassMaximums) return learnedClassMaximums;
    const maximums = new Map();
    for (const [key, durations] of recordedIdentityDurations()) {
      if (!durations.length) continue;
      let resourceClass;
      try { resourceClass = JSON.parse(key)?.[0]; } catch { continue; }
      if (!Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, resourceClass)) continue;
      maximums.set(resourceClass, Math.max(maximums.get(resourceClass) ?? 0, ...durations));
    }
    learnedClassMaximums = maximums;
    return maximums;
  }
  // Use the job's dedicated scope so completed children remain in the cumulative
  // CPU counter. An unknown/reset counter cannot prove the job was idle.
  function sampleStallObservation() {
    const now = Date.now();
    const maximums = collectLearnedClassMaximums();
    for (const slot of slots.values()) {
      if (!stallMonitored(slot)) continue;
      const cpuUsec = readSlotCpuUsageUsec(slot.pid);
      const observations = slot.stallCpuObservations ??= [];
      const previous = observations.at(-1);
      if (cpuUsec === null || (previous && (cpuUsec < previous.cpuUsec || now <= previous.at))) {
        observations.length = 0;
      }
      // A short burst can advance a slow test without making the whole window busy.
      const progressed = !observations.length || cpuUsec - previous.cpuUsec >= (now - previous.at) * STALL_CPU_USEC_PER_MS;
      slot.idleBrowser = !progressed && isQaBrowser(slot) && hasSlotPayload(slot);
      if (progressed) {
        slot.lastCpuProgressAt = now;
        // Pre-signal clients can already be running. A baseline alone
        // (which includes launcher setup) isn't evidence of progress.
        if (!slot.reportsPayloadStart && observations.length) slot.payloadStarted = true;
      }
      const windowStart = now - STALL_CPU_WINDOW_MS;
      while (observations[1]?.at <= windowStart) observations.shift();
      const baseline = observations[0];
      if (cpuUsec !== null) observations.push({ at: now, cpuUsec });
      const [identityClass, component, entry] = slot.identityKey ? JSON.parse(slot.identityKey) : [];
      const resourceClass = slot.resourceClass ?? identityClass ?? slot.className;
      const className = Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, resourceClass) ? resourceClass : 'unknown';
      const learnedClassMaxMs = maximums.get(className) ?? null;
      const identityDurations = identityClass === className ? recordedIdentityDurations().get(slot.identityKey) : undefined;
      const learnedMaxMs = identityDurations?.length ? Math.max(...identityDurations) : learnedClassMaxMs;
      const ageMs = now - slot.admittedAt;
      const windowCpuUsec = cpuUsec === null || !baseline || baseline.at > windowStart ? null : cpuUsec - baseline.cpuUsec;
      const settleOnIdle = slot.canSettleStall && (isCommitEntry(slot) || windowCpuUsec === 0);
      if (windowCpuUsec === null || windowCpuUsec >= STALL_CPU_BUDGET_USEC
        || (!settleOnIdle && learnedMaxMs !== null && ageMs <= STALL_LEARNED_MAX_MULTIPLIER * learnedMaxMs)) {
        slot.idleDiagnostic = undefined;
        continue;
      }
      const diagnostic = { slotId: slot.slotId, pid: slot.pid, className,
        requester: diagnosticRequester(component, entry),
        windowCpuUsec, learnedMaxMs };
      if (!slot.idleDiagnostic) {
        try {
          appendFileSync(join(root, 'stalled-slot-cpu.jsonl'), JSON.stringify({
            ...diagnostic, ageMs, observedAt: new Date(now).toISOString(),
          }) + '\n', { mode: 0o600 });
        } catch (error) { recordFailure(error); }
      }
      slot.idleDiagnostic = diagnostic;
      const idleForMs = now - Math.max(slot.lastCpuProgressAt, slot.lastOutputAt ?? slot.admittedAt);
      const learnedLimitMs = STALL_LEARNED_MAX_MULTIPLIER * learnedClassMaxMs;
      if (slot.canSettleStall && !slot.stallSent && (settleOnIdle || (learnedClassMaxMs > 0 && idleForMs > learnedLimitMs))
        && idleForMs >= STALL_CPU_WINDOW_MS) {
        slot.stallSent = true;
        slot.peer.write(JSON.stringify({ kind: 'slot-stalled', slotId: slot.slotId,
          idleForMs, learnedMaxMs: learnedClassMaxMs, progressPosition: slot.progressPosition ?? 0 }) + '\n');
      }
    }
    publishAdmissionStatus();
  }
  function observedStatus(includeForecast = true, projectedWaiters) {
    const now = Date.now();
    return { ...status(cpu, includeForecast, projectedWaiters), stalledJobs: [...slots.values()].filter(slot => slot.idleDiagnostic && stallMonitored(slot))
      .map(slot => ({ ...slot.idleDiagnostic, ageMs: now - slot.admittedAt })) };
  }

  function queueWaitCheck(item) {
    return item.blocked
      ? (item.publicationBlocked ? 'publication-blocked' : 'workspace-blocked')
      : item.waitReason?.check ?? item.waitHold ?? 'unknown';
  }

  function queueSnapshot(projectedWaiters) {
    const sampledAt = Date.now();
    pruneFinished(sampledAt);
    const judgments = [];
    let oldestEligibleAgeMs = null;
    const budget = slotResourceBudget();
    for (const item of waiting) {
      if (item.slot) continue;
      const waitCheck = queueWaitCheck(item);
      const resourceClass = item.resourceClass ?? item.className;
      const { diskGate } = item.waitReason ?? {};
      judgments.push({ ...item.judgment, arrivedAt: item.arrivedAt, waitCheck,
        resourceClass: Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, resourceClass) ? resourceClass : 'unknown',
        queuePosition: judgments.length + 1, expectedStartMs: projectedWaiters.get(item) ?? null,
        ...(diskGate === 'io-pressure' || diskGate === 'rotational-writer' ? { diskGate } : {}),
        ...(item.queueFirst ? { queueFirst: true } : {}) });
      // Priority can put a younger job first. Report eligibility for the head, not an immediate grant.
      const ageMs = Math.max(0, sampledAt - item.arrivedAt);
      if (ageMs > (oldestEligibleAgeMs ?? -1) && canReserveHead(item, cpu.pressure, sampledAt, budget)) oldestEligibleAgeMs = ageMs;
    }
    return { sampledAt, observedSince: Math.max(observedSince, sampledAt - RECENT_JUDGMENT_WINDOW_MS),
      oldestEligibleAgeMs, waiting: judgments, recentlyFinished };
  }

  const send = (socket, value, snapshot = status()) => { if (!socket.destroyed) socket.write(JSON.stringify({ ...snapshot, ...value }) + '\n'); };
  function recordFailure(error) {
    // Keep only a symbolic code and a source location, never exception text,
    // resource paths or OS payloads. Retain this evidence after recovery.
    const candidate = error?.code ?? error?.name;
    const code = typeof candidate === 'string' && /^[A-Za-z][A-Za-z0-9_]*$/.test(candidate) ? candidate : 'Error';
    const source = String(error?.stack ?? '').split('\n').slice(1)
      .map(line => /^\s+at .*?([A-Za-z0-9_.-]+\.mjs:\d+:\d+)\)?$/.exec(line)?.[1]).find(Boolean);
    sample = { ...sample, lastFailure: { code, ...(source ? { source } : {}) } };
  }
  function enqueue(run) {
    serial = serial.then(async () => { if (!closing) await run(); }).catch(error => {
      recordFailure(error);
      // A failed observation cannot authorize work from a stale capacity fact.
      sample = { ...sample, hostAvailableMemoryKiB: 0, availableMemoryKiB: 0,
        creditedResidentMemoryKiB: 0, achievableMemoryKiB: 0, unreservedMemoryKiB: 0 };
      // The failed pass does not decide the fate of unrelated waiters. Keep
      // their order, watchers and existing catch-up so the next pass can decide.
    }).then(publishQueuePositions).then(publishCapacityWatches).then(publishAdmissionStatus);
    return serial;
  }
  const provisionalNoWaitOffer = slot => slot.noWait && !slot.admitted && !slot.recovered;
  const capacityOfferKey = id => `offer:${id}`;
  function capacityWatchBound(item, blockingOfferSlotId) {
    const refusal = item.waitReason;
    if (!refusal) return undefined;
    const { capacityOfferId } = item;
    const offerKey = capacityOfferId && capacityOfferKey(capacityOfferId);
    if (refusal.check === 'checkout') return { capacityReason: 'checkout', key: offerKey ?? 'checkout', capacityOfferId };
    if (refusal.check === 'disk') {
      const disk = diskSlotRequest(item);
      const diskKey = JSON.stringify(disk);
      return { capacityReason: 'disk', key: offerKey ?? JSON.stringify([diskKey, blockingOfferSlotId]),
        diskKey, disk, capacityOfferId, blockingOfferSlotId };
    }
    const capacityReason = ['cpu', 'cpu-load', 'protected-turn'].includes(refusal.check) ? 'slot' : 'memory';
    // Keep only the actual admission inputs. This is observation of a declined
    // request, so it cannot enter waiting, reserve a slot or inherit priority.
    const { className, resourceClass, compilerBudget, compilerMemoryMeasurement, projects, arrivedAt, arrivalOrder,
      queueOrder, queueFirst, focusedWorktree, headPriority, ownPriority, preparesClass, floorKiB, floorOptions,
      workerCeiling, durationClass, p99DurationMs, identityDuration, requiredAdditionalBytes, cacheBaseDir } = item;
    const inputs = { className, resourceClass, compilerBudget, compilerMemoryMeasurement, projects, arrivedAt,
      queueOrder, queueFirst, focusedWorktree, headPriority, ownPriority, preparesClass, floorKiB, floorOptions,
      workerCeiling, durationClass, p99DurationMs, identityDuration, requiredAdditionalBytes, cacheBaseDir: Boolean(cacheBaseDir) };
    const arrival = queueOrder ?? arrivalOrder;
    return { capacityReason, key: offerKey ?? JSON.stringify([capacityReason, arrival, inputs]),
      offer: { ...inputs, arrivalOrder, writeDevices: item.writeDevices,
        component: item.component, entry: item.entry, exactPreparationScope: item.exactPreparationScope,
        requestedFloorKiB: item.requestedFloorKiB, requestedFloorOptions: item.requestedFloorOptions,
        cpuCost: item.cpuCost, requestedCpuCores: item.requestedCpuCores },
      capacityOfferId, blockingOfferSlotId };
  }
  function dropCapacityHead(watch, id) {
    if (typeof id !== 'string' || !watch) return false;
    // The existing watch withdrawal also accepts the observed attempt ID.
    // Removing only an observation cannot change the active service order.
    watch.bounds.delete(capacityOfferKey(id));
    const head = watch.heads.get(id);
    if (!head) return false;
    watch.heads.delete(id);
    if (head.capacityHeadBound) watch.bounds.delete(head.capacityHeadBound.key);
    head.settled = true;
    removeWaiting(head);
    return true;
  }
  function armCapacityWatch(item, blockingOfferSlotId) {
    const watch = capacityWatches.get(item.capacityWatchId);
    if (!watch || watch.socket.destroyed) return undefined;
    const bound = capacityWatchBound(item, blockingOfferSlotId);
    if (!bound) return undefined;
    // A queued writer can take the released turn before disk observations
    // are published. Retain the nominated worktree in the same service order.
    const waitsForWriter = worktreeFocus(item) && item.waitReason?.diskGate === 'rotational-writer';
    const holdsHead = item.capacityHeadId !== undefined && (bound.offer || waitsForWriter) && eligibleForHead(item);
    if (holdsHead) {
      const head = { ...item, socket: watch.socket, slot: undefined, noWait: false, capacityHeadWatch: watch,
        waitingForDisk: waitsForWriter, capacityHeadReady: false, capacityHeadReason: bound.capacityReason };
      watch.heads.set(item.capacityHeadId, head);
      if (worktreeFocus(item) || protectedTurn(item, Date.now())) waiting.push(head);
      else {
        head.capacityHeadBound = bound;
        watch.bounds.set(bound.key, bound);
      }
    } else watch.bounds.set(bound.key, bound);
    return { capacityWatchArmed: true, capacityReason: bound.capacityReason, capacityWatchSequence: watch.sequence,
      ...(holdsHead ? { capacityHeadHeld: true } : {}) };
  }
  // Price a named, tool-free checkout on the existing watch. Only a
  // transient memory shortage can settle here. All other outcomes require
  // the native client with its own PID, scratch, disk and READY handshake.
  async function watchMemoryOffer(watch, request) {
    const { capacityWatchId, capacityHeadId, capacityOfferId, resourceClass, className, floorKiB, cpuCost,
      projects, component, entry, exactPreparationScope, arrivedAt, focusedWorktree,
      repoDir, cacheBaseDir, minimumFreeBytes, diskScratch, revisionInstall } = request;
    if (!watch || capacityWatchId !== watch.id || !FOCUSED_TEST_CLASSES.has(resourceClass)
      || typeof capacityOfferId !== 'string' || !capacityOfferId || !validQueuePosition(request) || arrivedAt === undefined
      || typeof repoDir !== 'string' || typeof cacheBaseDir !== 'string' || typeof diskScratch !== 'string' || !isAbsolute(diskScratch)
      || (minimumFreeBytes !== undefined && (!Number.isSafeInteger(minimumFreeBytes) || minimumFreeBytes < 0))
      || (capacityHeadId !== undefined && (typeof capacityHeadId !== 'string' || !capacityHeadId || watch.heads.has(capacityHeadId)))
      || !Number.isSafeInteger(floorKiB) || floorKiB <= 0 || !validCpuRequest(request)
      || typeof component !== 'string' || typeof entry !== 'string' || typeof className !== 'string'
      || !Array.isArray(projects) || !projects.every(project => typeof project === 'string')) return;
    const rank = headPriorityRank(request);
    const offer = { capacityWatchId, capacityHeadId, capacityOfferId, resourceClass, className,
      floorKiB, requestedFloorKiB: floorKiB, cpuCost, projects, component, entry, exactPreparationScope,
      arrivedAt, arrivalOrder: ++arrivalOrder, focusedWorktree: focusedWorktree === true, queueFirst: false,
      headPriority: rank, ownPriority: rank, repoDir, cacheBaseDir, minimumFreeBytes, diskScratch, revisionInstall,
      judgment: queueJudgment(request.judgment), locks: [], waitingForMemory: true };
    sizeWaitingItem(offer);
    const { unreservedMemoryKiB } = slotResourceBudget();
    if (minimumFloor(offer) <= unreservedMemoryKiB || !memoryCapacityFits(offer)
      || minimumCpuCores(offer) > totalCpuCores || uiLoadBlocked(offer) || diskIoWait(offer)) return;
    offer.waitReason = memoryWaitReason('memory-budget', minimumFloor(offer), unreservedMemoryKiB);
    // Let the native path correlate a provisional slot with its retirement.
    if (headWaitDetail(offer, cpu, { requireProvisionalNoWait: true })?.blockingSlot) return;
    // Mirror the initial disk inspection before memory. Live reservations
    // are charged later at grant. Only the native client can reclaim space.
    const disk = await diskOffer(offer);
    if (!disk.admitted) return;
    offer.writeDevices = disk.filesystems?.map(({ device }) => device);
    offer.identityKey = identityKey(offer);
    offer.identityDuration = recordedIdentityDuration(offer.identityKey);
    offer.observation = createWorkspaceBuildResourceObservation({ locks: offer.locks });
    const bound = armCapacityWatch(offer);
    if (bound) return { ...bound, code: 'HSTACK_MEMORY_BUSY', preGrant: true };
  }
  function capacityEdge(watch, capacityReason, { retiredOfferSlotId, capacityOfferIds } = {}) {
    if (capacityOfferIds) {
      for (const id of capacityOfferIds) watch.bounds.delete(capacityOfferKey(id));
    } else if (!retiredOfferSlotId) {
      for (const [key, bound] of watch.bounds) {
        if (bound.capacityReason === capacityReason) watch.bounds.delete(key);
      }
    }
    send(watch.socket, { kind: 'sample', capacityChanged: true, capacityReason,
      capacityWatchId: watch.id, capacityWatchSequence: ++watch.sequence,
      ...(retiredOfferSlotId ? { retiredOfferSlotId } : {}),
      ...(capacityOfferIds ? { capacityOfferIds: [...capacityOfferIds] } : {}) }, {});
  }
  function capacityHeadEdge(item) {
    const { capacityHeadWatch, capacityHeadReason, capacityOfferId } = item;
    capacityEdge(capacityHeadWatch, capacityHeadReason, capacityOfferId === undefined
      ? undefined : { capacityOfferIds: new Set([capacityOfferId]) });
  }
  function publishCapacityOfferWatches(fitsOffer) {
    for (const watch of capacityWatches.values()) {
      if (watch.socket.destroyed) continue;
      const byReason = new Map();
      for (const bound of watch.bounds.values()) {
        const { capacityReason, capacityOfferId } = bound;
        const offerIds = byReason.get(capacityReason);
        if (!bound.offer || offerIds === null || !fitsOffer(bound.offer)) continue;
        if (capacityOfferId === undefined) byReason.set(capacityReason, null);
        else if (offerIds) offerIds.add(capacityOfferId);
        else byReason.set(capacityReason, new Set([capacityOfferId]));
      }
      for (const [reason, capacityOfferIds] of byReason) capacityEdge(watch, reason, { capacityOfferIds });
    }
  }
  async function publishCapacityWatches() {
    const checkDisk = watchDiskCapacityChanged;
    watchDiskCapacityChanged = false;
    if (closing || !capacityWatches.size || !checkDisk) return;
    const diskByRequest = new Map();
    let observeFilesystem;
    for (const watch of capacityWatches.values()) {
      if (watch.socket.destroyed) continue;
      // One connection carries many different disk budgets. Only legacy
      // offers without an id need the whole connection to retry.
      const capacityOfferIds = new Set();
      for (const bound of watch.bounds.values()) {
        if (!bound.disk) continue;
        if (!diskByRequest.has(bound.diskKey)) {
          let fits = false;
          try {
            observeFilesystem ??= createWorkerFilesystemSweep();
            fits = (await observeDiskAtOffer({ ...bound.disk, observeFilesystem })).admitted;
          } catch (error) { recordFailure(error); }
          diskByRequest.set(bound.diskKey, fits);
        }
        if (!diskByRequest.get(bound.diskKey)) continue;
        if (bound.capacityOfferId === undefined) {
          capacityOfferIds.clear();
          capacityEdge(watch, 'disk');
          break;
        }
        capacityOfferIds.add(bound.capacityOfferId);
      }
      if (capacityOfferIds.size) capacityEdge(watch, 'disk', { capacityOfferIds });
    }
  }
  let watchDiskCapacityChanged = false;
  // Placement hints never grant a slot or wake a parked offer. Publish only
  // transitions on the existing exact watch, independently of pressure samples.
  function writerPlacement() {
    return { writerBusy: rotationalDisk && [...slots.values()].some(holdsDiskWrite),
      unreservedMemoryKiB: slotResourceBudget().unreservedMemoryKiB, nextServiceClass: nextServiceClass() };
  }
  function publishAdmissionStatus() {
    clearTimeout(overrunWake);
    overrunWake = undefined;
    if (closing || subscribers.size === 0) return;
    const snapshot = [...subscribers.values()].some(subscriber => !subscriber.capacity) ? observedStatus() : undefined;
    const identity = snapshot && JSON.stringify({ activeCount: snapshot.activeCount,
      ramDiskOverWarningThreshold: snapshot.ramDisk?.overWarningThreshold,
      durationHistoryUnavailableCount: snapshot.durationHistoryUnavailableCount,
      nextOverrunAt: snapshot.nextOverrunAt, overruns: snapshot.overruns.map(({ ageMs, ...slot }) => slot),
      waitingCount: snapshot.overruns.length ? snapshot.waitingCount : 0,
      stalledSlotIds: snapshot.stalledJobs.map(slot => slot.slotId) });
    let placement;
    for (const [socket, subscriber] of subscribers) {
      if (subscriber.placement) {
        placement ??= writerPlacement();
        const turnChanged = subscriber.placement.nextServiceClass !== placement.nextServiceClass;
        if (turnChanged || subscriber.placement.writerBusy !== placement.writerBusy
          || subscriber.placement.unreservedMemoryKiB !== placement.unreservedMemoryKiB) {
          subscriber.placement = placement;
          const watch = capacityWatches.get(subscriber.id);
          if (turnChanged) watch.sequence++;
          send(socket, { kind: 'sample', capacityWatchId: subscriber.id, capacityWatchSequence: watch.sequence, placement }, {});
        }
      }
      if (subscriber.capacity || subscriber.identity === identity) continue;
      subscriber.identity = identity;
      send(socket, { kind: 'sample' }, snapshot);
    }
    if (snapshot?.nextOverrunAt != null) {
      // Node timers support signed 32-bit milliseconds. Long recorded classes
      // wake at that platform boundary and then retain their real deadline.
      overrunWake = setTimeout(() => enqueue(async () => {}),
        Math.min(2_147_483_647, Math.max(1, snapshot.nextOverrunAt - Date.now())));
    }
  }
  function publishQueuePositions() {
    if (closing) return;
    orderWaiting();
    const queued = waiting.filter(item => !item.slot);
    const projectedWaiters = new Map();
    let snapshot;
    for (const [index, item] of queued.entries()) {
      const queuePosition = index + 1;
      if (item.capacityHeadWatch) continue;
      const waitCheck = queueWaitCheck(item);
      const ownerPids = waitCheck === 'publication-blocked' ? item.publicationOwnerPids ?? [] : [];
      const notice = JSON.stringify([queuePosition, waitCheck, ownerPids]);
      if (item.queueNotice === notice) continue;
      item.queueNotice = notice;
      const publicationHolders = ownerPids.map(pid => ({ pid, unit: readProcessWorkloadUnit(pid) }));
      // One shared status projection keeps a queue advance proportional to
      // its waiters instead of rescanning the queue for every notice.
      snapshot ??= status(cpu, false, projectedWaiters);
      // Name the floor this broker reserves (identity peak), not the client's class floor.
      send(item.socket, { kind: 'queued', queuePosition, countAhead: index, queueOrder: item.queueOrder ?? item.arrivalOrder,
        waitCheck, ...(publicationHolders.length ? { publicationHolders } : {}), expectedStartMs: projectedWaiters.get(item) ?? null,
        floorKiB: item.floorOptions?.at(-1).floorKiB ?? item.floorKiB }, snapshot);
    }
  }
  let sampledResidentByRoot;
  let lastMemoryObservationAt;
  function observeSlots() {
    const measurements = [];
    const firstByScope = new Map();
    for (const slot of slots.values()) {
      if (!(slot.floorKiB > 0)) continue;
      // READY precedes the client's scope setup.
      const hasPayload = hasSlotPayload(slot);
      let scope;
      const observed = hasPayload ? readSlotWorkingSetKiB(slot.pid, undefined, path => { scope = path; }) : null;
      const measurement = { slot, hasPayload,
        workingSetKiB: Number.isSafeInteger(observed) && observed > 0 ? observed : undefined };
      if (scope) {
        const first = firstByScope.get(scope);
        if (first) {
          // A shared scope cannot attribute pages to a grant. The existing
          // process-tree census accounts for the independent payloads together.
          first.workingSetKiB = undefined;
          measurement.workingSetKiB = undefined;
        } else {
          firstByScope.set(scope, measurement);
        }
      }
      measurements.push(measurement);
    }
    return measurements.map(({ slot, hasPayload, workingSetKiB }) => {
      if (workingSetKiB !== undefined) {
        slot.peakWorkingSetKiB = Math.max(slot.peakWorkingSetKiB ?? 0, workingSetKiB);
      }
      slot.workingSetKiB = workingSetKiB;
      return { address: slot.address, pid: slot.pid, floorKiB: slot.floorKiB, idleBrowser: slot.idleBrowser, workingSetKiB: slot.workingSetKiB,
        scopeWorkingSetKiB: workingSetKiB, hasPayload, peakWorkingSetKiB: slot.peakWorkingSetKiB };
    });
  }
  async function observe(memorySlots = observeSlots()) {
    const now = Date.now();
    const { slotRssKiB, residentByRoot, ...resources } = await sampleResources({ slots: memorySlots });
    sampledResidentByRoot = residentByRoot;
    ramDisk = readLinuxRamDiskUsage();
    const capacityChanged = resources.totalMemoryKiB !== sample.totalMemoryKiB
      || resources.hostTotalMemoryKiB !== sample.hostTotalMemoryKiB;
    sample = { ...(sample.lastFailure ? { lastFailure: sample.lastFailure } : {}),
      ...resources };
    if (capacityChanged) {
      for (const item of waiting) {
        if (item.compilerBudget && !item.slot) sizeWaitingItem(item);
      }
    }
    for (const { address, scopeWorkingSetKiB } of memorySlots) {
      const slot = slots.get(address);
      if (!slot?.admitted) continue;
      const rss = slotRssKiB?.get(slot.pid);
      if (scopeWorkingSetKiB === undefined && rss === undefined) continue;
      if (rss !== undefined) slot.peakRssKiB = Math.max(slot.peakRssKiB ?? 0, rss);
      slot.samples = (slot.samples ?? 0) + 1;
      slot.maxGapMs = Math.max(slot.maxGapMs ?? 0, now - slot.lastSampleAt);
      slot.lastSampleAt = now;
    }
    sampleCount += 1;
    lastMemoryObservationAt = now;
  }
  function removeWaiting(item) {
    const index = waiting.indexOf(item);
    if (index !== -1) waiting.splice(index, 1);
    if (headPledge?.item === item) reserveHead();
  }
  function refuse(item, reason, cause, waitingFor) {
    if (item.capacityHeadWatch) {
      dropCapacityHead(item.capacityHeadWatch, item.capacityHeadId);
      capacityHeadEdge(item);
      return;
    }
    const preGrant = item.noWait && !item.settled && !item.slot?.admitted;
    const blockingOfferSlotId = preGrant
      ? headWaitDetail(item, cpu, { requireProvisionalNoWait: true })?.blockingSlot?.slotId : undefined;
    const capacityArm = preGrant ? armCapacityWatch(item, blockingOfferSlotId) : undefined;
    removeWaiting(item);
    if (item.slot && !item.settled) {
      releaseReservation(item.slot);
      item.slot.peer?.destroy();
    }
    item.settled = true;
    send(item.socket, { kind: 'refused', reason, ...(cause ? { cause } : {}),
      ...(preGrant ? { preGrant: true, ...(waitingFor ? { waitingFor } : {}),
        ...(blockingOfferSlotId ? { blockingOfferSlotId } : {}),
        ...capacityArm } : {}) });
    item.socket.end();
  }
  function waitOrRefuseDisk(item, disk) {
    if (disk.refusal || disk.capacityExceeded) {
      item.waitReason = undefined;
      refuse(item, disk.refusal ?? 'HSTACK_DISK_UNAVAILABLE', disk.reason);
      return;
    }
    item.waitReason = { check: 'disk', ...disk.reservedCapacity, ...disk.ioWait, ...(disk.idleShortfall ? { idleShortfall: true } : {}) };
    if (item.noWait) {
      refuse(item, 'HSTACK_DISK_UNAVAILABLE', disk.reason, disk.waitingForReservations ? 'disk' : undefined);
      return;
    }
    const releasedReservation = Boolean(item.slot);
    if (releasedReservation) returnOffer(item);
    item.writeDevices = disk.filesystems?.map(({ device }) => device);
    item.waitingForMemory = item.waitingForCpu = false;
    if (!item.waitingForDisk || releasedReservation) {
      item.waitingForDisk = true;
      if (!item.capacityHeadWatch) {
        send(item.socket, { kind: 'capacity-wait', resource: 'disk', ...disk.ioWait, ...(releasedReservation ? { releasedReservation } : {}) });
      }
    }
  }
  function readResources(item) {
    try {
      const resources = item.observation.readState({ skipPriorityWhileHeld: true });
      item.publicationOwnerPids = resources.publicationOwnerPids;
      return resources;
    } catch (error) {
      recordFailure(error);
      refuse(item, 'HSTACK_RESOURCE_OBSERVATION_UNAVAILABLE', error.code ?? error.name);
      return null;
    }
  }
  function hasCpuWait() {
    const waiters = waiting.filter(item => !item.slot && !item.blocked && item.waitingForCpu);
    return waiters.some(item => item.waitReason?.check === 'cpu-load') || (waiters.length > 0
      && (cpu.pressure > 0 || [...slots.values()].some(slot =>
        canRepriceCpu(slot) && (cpu.slotCharges.get(slot) ?? slot.cpuCores) > 0)));
  }
  const coherenceRunning = () => [...slots.values()].some(slot => slot.admitted && isCoherence(slot));
  const memoryWaiting = () => waiting.some(item => !item.slot && !item.blocked && item.waitingForMemory !== false);
  const diskRetryDue = () => !diskScratchScan && Date.now() >= nextDiskScratchScanAt && waiting.some(item => !item.slot && item.waitingForDisk);
  const needsResourceCatchUp = () => waiting.some(item => item.blocked) || diskRetryDue() || memoryWaiting() || hasCpuWait() || coherenceRunning();
  function refreshResourceCatchUp() {
    // External RAM or CPU recovery, process death and expired leases need not emit
    // filesystem events. Share the lock owner's existing catch-up cadence.
    // Coherence also records its peak on quiet hosts, where a short run
    // can finish before any other resource event triggers a sample.
    const needed = !closing && (subscribers.size > 0 || needsResourceCatchUp()
      || waiting.some(item => !item.slot && item.waitingForDisk));
    if (needed && !resourceCatchUp) {
      // Retain this handle while queued/running. Rearm only after recovery
      // drains, so slow OS observations cannot accumulate ticks or run back-to-back.
      const finish = (refresh = refreshResourceCatchUp) => {
        if (resourceCatchUp === timer) {
          resourceCatchUp = undefined;
          refresh();
        }
      };
      const timer = setTimeout(() => {
        let watchOffers = false;
        let watchDisk = false;
        for (const watch of capacityWatches.values()) {
          for (const bound of watch.bounds.values()) {
            watchOffers ||= bound.offer !== undefined;
            watchDisk ||= bound.disk !== undefined;
          }
        }
        if (watchOffers || watchDisk || needsResourceCatchUp()) return enqueue(async () => {
          try {
            const before = sampleCount;
            await resourcesChanged(waiting.filter(item => item.blocked),
              watchOffers || coherenceRunning() || memoryWaiting(), hasCpuWait() || diskRetryDue());
            watchDiskCapacityChanged ||= watchDisk;
            if (subscribers.size && sampleCount === before) ramDisk = readLinuxRamDiskUsage();
          } finally { finish(refreshWatchers); }
        });
        // An idle watch needs just statfs, with publication on a state change.
        const previous = ramDisk?.overWarningThreshold;
        if (subscribers.size) ramDisk = readLinuxRamDiskUsage();
        finish();
        if (previous !== ramDisk?.overWarningThreshold) publishAdmissionStatus();
      }, DEFAULT_FILE_CHANGE_CATCH_UP_MS);
      resourceCatchUp = timer;
      timer.unref();
    } else if (!needed && resourceCatchUp) {
      clearTimeout(resourceCatchUp);
      resourceCatchUp = undefined;
    }
  }
  function refreshWatchers() {
    refreshResourceCatchUp();
    const blocked = waiting.filter(item => item.blocked);
    const directories = new Set(blocked.flatMap(item => item.observation.directories));
    for (const [directory, watcher] of watchers) if (!directories.has(directory)) { watcher.close(); watchers.delete(directory); }
    for (const directory of directories) {
      if (watchers.has(directory)) continue;
      let watcher;
      try {
        watcher = watch(directory, (_event, filename) => {
          const queued = pendingResourceChanges.size > 0;
          for (const item of waiting) {
            if (item.blocked && item.observation.directories.includes(directory)
              && item.observation.isRelevant(directory, filename, item.publicationBlocked)) pendingResourceChanges.add(item);
          }
          if (queued || !pendingResourceChanges.size) return;
          // A publication scope can update many watched files in one burst.
          // Read each affected waiter's current snapshot once, rather than
          // queueing full lock scans ahead of every control/status request.
          setImmediate(() => enqueue(() => {
            const consumers = [...pendingResourceChanges];
            pendingResourceChanges.clear();
            return resourcesChanged(consumers);
          }));
        });
      } catch (error) {
        // An unvisited resource's parent may not exist yet. The client's
        // canonical attempt creates it before that resource can block.
        if (error.code === 'ENOENT') continue;
        throw error;
      }
      watcher.on('error', () => enqueue(async () => {
        watcher.close();
        watchers.delete(directory);
        for (const item of waiting.filter(item => item.blocked)) {
          if (item.observation.directories.includes(directory)) {
            refuse(item, 'HSTACK_RESOURCE_OBSERVATION_UNAVAILABLE');
          }
        }
        refreshWatchers();
      }));
      watchers.set(directory, watcher);
    }
    // Arm before comparing the offer's canonical snapshot, so a release
    // between the client's busy reply and watcher registration cannot be lost.
    const changed = blocked.filter(item => {
      const resources = readResources(item);
      return resources !== null && resources.snapshot !== item.resourceSnapshot;
    });
    if (changed.length) {
      enqueue(() => resourcesChanged(changed));
    }
  }
  async function resourcesChanged(consumers, resampleMemory, retryCpu) {
    let changed = resampleMemory;
    for (const item of consumers) {
      if (!waiting.includes(item) || !item.blocked || !resourceChanged(item)) continue;
      changed = true;
      item.blocked = false;
    }
    if (changed) await observe();
    if (changed || retryCpu) await drain({ memoryObserved: changed });
  }
  function resourceChanged(item) {
    if (consumeRetiredPublicationTurn(item)) return true;
    const resources = readResources(item);
    if (!resources) return false;
    const changed = resources.snapshot !== item.resourceSnapshot;
    item.publicationBlocked = resources.publicationBlocked;
    item.resourceSnapshot = resources.snapshot;
    return changed && !resources.publicationBlocked;
  }
  function consumeRetiredPublicationTurn(item) {
    if (!item.excludedPublicationPaths?.some(path => !pendingPublicationTurns.has(path))) return false;
    item.excludedPublicationPaths = undefined;
    return true;
  }
  function releaseReservation(slot) {
    if (!slots.delete(slot.address)) return false;
    if (slot.appSeatUnit) {
      try { unlinkSync(appSeatAdmissionBinding(slot.address)); }
      catch (error) { if (error.code !== 'ENOENT') recordFailure(error); }
    }
    releasePublicationTurns(slot);
    // A provisional blocker can reach ready before its eventual release.
    if (slot.noWait) {
      for (const watch of capacityWatches.values()) {
        let retired = false;
        for (const [key, bound] of watch.bounds) {
          if (bound.blockingOfferSlotId !== slot.slotId) continue;
          watch.bounds.delete(key);
          retired = true;
        }
        if (retired) capacityEdge(watch, 'slot', { retiredOfferSlotId: slot.slotId });
      }
    }
    if (slot.diskReservations?.length || slot.recoveringDisk) watchDiskCapacityChanged = true;
    refreshStallObservation();
    // Hold actual releases, including recovered slots, while the pledge is active.
    if (headReservation(headPledge?.item).active) {
      headPledge.memoryKiB += slotMemoryChargeKiB(slot);
      headPledge.cpuCores += cpu.slotCharges.get(slot) ?? slot.cpuCores;
    }
    return true;
  }
  function releasePublicationTurns(slot) {
    if (!slot.publicationTurnPaths) return false;
    for (const path of slot.publicationTurnPaths) pendingPublicationTurns.delete(path);
    slot.publicationTurnPaths = undefined;
    // A busy reply can come from an attempt that skipped this path and found
    // its alternative held. Retiring the turn need not change a lock file.
    for (const item of waiting) {
      if (item.blocked && consumeRetiredPublicationTurn(item)) item.blocked = false;
    }
    return true;
  }
  function returnOffer(item) {
    releaseReservation(item.slot);
    item.slot = null;
    // Outstanding offers keep their grant while siblings update the estimates.
    sizeWaitingItem(item);
  }
  async function reserveInheritedDisk(item) {
    const { socket, diskParent: parentSlot } = item;
    if (socket.destroyed || item.settled) return;
    if (!slots.has(parentSlot.address)) {
      refuse(item, 'HSTACK_ADMISSION_INHERITANCE_REQUIRED');
      return;
    }
    let disk;
    try { disk = await observeDiskAtOffer(item); }
    catch (error) {
      recordFailure(error);
      refuse(item, 'HSTACK_DISK_UNAVAILABLE', error.code ?? error.name);
      return;
    }
    // Free space already excludes materialized checkout blocks. Finish the
    // broker's in-flight measurement before charging those blocks again.
    // Never wait on another grant while retaining the parent's capacity.
    if (disk.reservedCapacity && diskScratchScan) {
      diskScratchScan.inherited.push(item);
      return;
    }
    if (!disk.admitted || !(disk.requiredAdditionalBytes > 0)) {
      refuse(item, 'HSTACK_DISK_UNAVAILABLE', disk.reason);
      return;
    }
    const slotId = randomUUID();
    const address = slotAddress(root, item.pid, 0, slotId, 0, false, true);
    const diskReservations = disk.filesystems.map(({ device }) => ({ device, bytes: disk.requiredAdditionalBytes }));
    item.slot = { address, pid: item.pid, floorKiB: 0, cpuCores: 0, slotId,
      className: item.className, resourceClass: item.resourceClass,
      diskReservations, diskRequest: diskSlotRequest(item), control: socket };
    slots.set(address, item.slot);
    send(socket, { kind: 'reserved', slotAddress: address, floorKiB: 0, cpuCores: 0, diskReservations,
      diskParentSlot: parentSlot.pid, workers: parentSlot.workers ?? parentSlot.cpuCores });
  }
  async function scanDiskScratch(running) {
    const scan = { abort: new AbortController(), invalidated: new WeakSet(), inherited: [] };
    diskScratchScan = scan;
    const { signal } = scan.abort;
    const credits = new WeakMap();
    let failure;
    // Keep serving decisions with the previous credits while du walks the
    // running scratch paths. Publish a complete observation on the broker queue.
    for (const [path, slot] of running) {
      if (signal.aborted) return;
      try {
        const info = privateDiskScratch(path);
        if (!info) continue;
        const device = String(info.dev);
        const held = slot.diskReservations.find(reservation => reservation.device === device);
        if (!held) continue;
        const { stdout } = await execFileAsync('du', ['-skx', '--', path], { signal });
        const bytes = Number(stdout.split(/\s/u, 1)[0]) * 1024;
        if (Number.isSafeInteger(bytes) && bytes > 0) credits.set(slot, { device, bytes: Math.min(bytes, held.bytes - (held.installBytes ?? 0)) });
      } catch (error) {
        if (error.code !== 'ENOENT') failure = error;
      }
    }
    await enqueue(async () => {
      for (const slot of running.values()) if (scan.invalidated.has(slot)) credits.delete(slot);
      if (failure) recordFailure(failure);
      diskScratchCredits = credits;
      nextDiskScratchScanAt = Date.now() + DISK_SCRATCH_SCAN_INTERVAL_MS;
      diskScratchScan = undefined;
      for (const item of scan.inherited) await reserveInheritedDisk(item);
      await drain();
    });
  }
  function diskIoWait(item, projectedDiskWriter = false) {
    // Inherited writes continue under the producer's existing window.
    if (!requestsDiskWrite(item) || holdsDiskWrite(item.diskParent)) return;
    const pressure = readIoFullPressure();
    if (pressure >= IO_FULL_PRESSURE_LIMIT_AVG10) {
      return { diskGate: 'io-pressure', ioFullPressureAvg10: pressure };
    }
    // nl1's checkout and install paths share a single rotational queue.
    // Serialize independent producers using the slots that already hold disk.
    if (rotationalDisk && (projectedDiskWriter || [...slots.values()].some(slot => slot !== item.slot && holdsDiskWrite(slot)))) {
      return { diskGate: 'rotational-writer' };
    }
  }
  // The controller's target descriptor is not mounted on remote workers.
  // A local hold can raise the floor even for previously submitted work.
  const diskHoldPath = join(root, 'host-disk-floor-bytes');
  function diskOffer(item, reservations) {
    let minimumFreeBytes = item.minimumFreeBytes;
    if (existsSync(diskHoldPath)) {
      const value = readFileSync(diskHoldPath, 'utf8').trim();
      if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
        throw new Error('Invalid worker host-disk-floor-bytes');
      }
      minimumFreeBytes = Math.max(minimumFreeBytes ?? 0, Number(value));
    }
    return checkDisk({ ...item, minimumFreeBytes, reservations });
  }
  async function observeDiskAtOffer(item, ioWait = diskIoWait(item), allowClaim = false) {
    let writerWait;
    if (ioWait) {
      const reason = ioWait.diskGate === 'io-pressure'
        ? `full I/O pressure ${ioWait.ioFullPressureAvg10}% avg10 reached ${IO_FULL_PRESSURE_LIMIT_AVG10}%`
        : 'rotational disk already has an active writer';
      writerWait = { admitted: false, waitingForReservations: true, reason, ioWait };
      // Only a live, single-phase source offer can claim a checkout at READY.
      // Capacity watches and protected turns never take it speculatively.
      if (!allowClaim || ioWait.diskGate !== 'rotational-writer' || !canClaimFocusedSource(item)) return writerWait;
    }
    const reservations = new Map();
    const running = new Map();
    let recoveringDisk = false;
    for (const slot of slots.values()) {
      if (slot === item.slot || (slot.diskIdle && releasesDiskSpaceWhenIdle(slot))) continue;
      recoveringDisk ||= slot.recoveringDisk === true;
      for (const entry of slot.diskReservations ?? []) {
        reservations.set(entry.device, (reservations.get(entry.device) ?? 0) + heldDiskBytes(slot, entry));
      }
      const scratch = slot.diskRequest?.diskScratch;
      if ((slot.admitted || slot.recovered) && scratch && !running.has(scratch)) running.set(scratch, slot);
    }
    let disk = await diskOffer(item, reservations);
    if (disk.waitingForReservations && running.size) {
      if (!diskScratchScan && Date.now() >= nextDiskScratchScanAt
        && [...running.values()].some(slot => slot.diskReservations.some(reservation =>
          disk.filesystems.some(filesystem => filesystem.device === reservation.device)))) {
        void scanDiskScratch(running);
      }
      let credited = false;
      for (const slot of running.values()) {
        const credit = diskScratchCredits.get(slot);
        if (!credit) continue;
        reservations.set(credit.device, reservations.get(credit.device) - credit.bytes);
        credited = true;
      }
      if (credited) disk = await diskOffer(item, reservations);
    }
    if (disk.refusal) return disk;
    if (writerWait) {
      if (!disk.publishedRevisionInstall) return writerWait;
      disk.writerWait = writerWait;
    }
    // Retained checkout space still counts against every smaller offer.
    if (!recoveringDisk && disk.filesystems?.some(fs => fs.fitsWithoutReservations === false
      && (rotationalDisk || !reservations.get(fs.device)))) {
      return { ...disk, idleShortfall: true };
    }
    if (recoveringDisk && disk.admitted && disk.requiredAdditionalBytes > 0) {
      return { ...disk, admitted: false, waitingForReservations: true, reason: 'recovering live disk reservations' };
    }
    return disk;
  }
  async function release(slot) {
    if (!releaseReservation(slot)) return;
    slot.peer?.destroy();
    // A closed slot connection means its holder is gone. A killed holder never
    // unlinks its listener, so remove the path as restart recovery already does
    // for absent listeners; a filesystem census then shows only held slots.
    try { unlinkSync(slot.address); } catch (error) { if (error.code !== 'ENOENT') recordFailure(error); }
    // Keep sampled RSS and working set separate from kernel lifetime peak.
    // Recovered slots can report that kernel peak when their class and scope
    // survived, even though their broker-side samples cover only part of the run.
    // A memory-killed holder sends no terminal status; its scope still records the kill.
    if (slot.admitted && !slot.judgmentFinished && Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, slot.className)
      && readSlotOomKillCount(slot.pid) > 0) {
      slot.memoryKilled = true;
      slot.cgroupMemoryPeakBytes ??= readSlotMemoryPeakBytes(slot.pid);
    }
    if (Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, slot.className) &&
      (slot.admitted && (slot.samples || isCoherence(slot)) || slot.judgmentFinished && (slot.admitted || slot.recovered))) {
      const now = Date.now();
      slot.cgroupMemoryPeakBytes ??= readSlotMemoryPeakBytes(slot.pid);
      try {
        appendFileSync(join(root, 'completed-slot-memory.jsonl'), JSON.stringify({
          className: slot.className, resourceClass: slot.resourceClass, projects: identityProjects(slot),
          executionId: slot.slotId, admittedAt: slot.admittedAt,
          exitCode: slot.exitCode, terminalObservedAt: slot.terminalObservedAt,
          floorKiB: slot.floorKiB, peakRssKiB: slot.peakRssKiB ?? null,
          cgroupMemoryPeakBytes: slot.cgroupMemoryPeakBytes,
          ...(isCoherence(slot) ? { coherenceScope: isScopedCoherence(slot) ? 'scoped' : 'full' } : {}),
          ...(slot.peakWorkingSetKiB !== undefined || isCoherence(slot) ? { peakWorkingSetKiB: slot.peakWorkingSetKiB ?? null } : {}),
          ...(slot.memoryKilled ? { memoryKilled: true } : {}),
          samples: slot.samples ?? 0, maxGapMs: Math.max(slot.maxGapMs ?? 0, now - slot.lastSampleAt),
          completedAt: new Date(now).toISOString(),
          method: slot.peakWorkingSetKiB === undefined ? 'broker-event-sampled-tree-rss'
            : slot.peakRssKiB === undefined ? 'broker-event-sampled-cgroup-working-set'
              : 'broker-event-sampled-tree-rss-and-cgroup-working-set',
        }) + '\n', { mode: 0o600 });
      } catch (error) { recordFailure(error); }
    }
    if ((slot.admitted && !slot.recovered) || (slot.recovered && slot.judgmentFinished)) {
      try { recordIdentityResources(slot); } catch (error) { recordFailure(error); }
    }
    if (slot.exitCode === 0 && slot.identityKey && (slot.admitted || slot.recovered) && Number.isFinite(slot.admittedAt)) {
      try { recordIdentityDuration(slot.identityKey, Math.max(1, Date.now() - slot.admittedAt)); } catch (error) { recordFailure(error); }
    }
    await releaseDecision();
  }
  async function releaseDecision() {
    await observe();
    await drain({ memoryObserved: true });
  }
  /** The one start simulation behind every projection (AUTO placement and EASY
   * backfill): admitted slots release at their remaining recorded p99 (a slot
   * without one at `unrecordedMs`) against the achievable memory, and a floor
   * above capacity runs alone. The returned `startAt(floorKiB, runMs)` gives the
   * earliest start (ms from now) of a job after those already started, and
   * starts it when `runMs` is given. */
  function simulateServiceOrder(now, unrecordedMs, capacityCores = Math.max(1, totalCpuCores - cpu.pressure), browsersStayOpen = false) {
    const capacityKiB = sample.achievableMemoryKiB;
    // Admitted slots hold their current CPU charges.
    const running = [...slots.values()].map(slot => [
      browsersStayOpen && isQaBrowser(slot) ? Infinity : Math.max(0, remainingSlotTimeMs(slot, now) ?? unrecordedMs), Math.min(slotMemoryChargeKiB(slot), capacityKiB),
      Math.min(cpu.slotCharges.get(slot) ?? slot.cpuCores ?? 0, capacityCores),
    ]);
    let at = 0;
    let usedKiB = running.reduce((sum, [, floorKiB]) => sum + floorKiB, 0);
    let usedCores = running.reduce((sum, [, , cores]) => sum + cores, 0);
    const releaseNext = () => {
      running.sort((left, right) => left[0] - right[0]);
      const [end, floorKiB, cores] = running.shift();
      at = Math.max(at, end);
      usedKiB -= floorKiB;
      usedCores -= cores;
    };
    return (floorKiB, runMs, cores = 0, item, namedPlacement = false) => {
      const neededKiB = Math.min(floorKiB, capacityKiB);
      const neededCores = Math.min(cores, capacityCores);
      while (running.length && running.some(([end]) => end <= at)) releaseNext();
      const available = () => {
        const memoryKiB = capacityKiB - usedKiB;
        const cpuCores = capacityCores - usedCores;
        return namedPlacement ? fitResources(item, memoryKiB, cpuCores).fits
          : memoryKiB >= neededKiB && cpuCores >= neededCores;
      };
      while (running.length && !available()) releaseNext();
      if (namedPlacement && !available()) return null;
      if (runMs !== undefined) {
        running.push([at + runMs, neededKiB, neededCores]);
        usedKiB += neededKiB;
        usedCores += neededCores;
      }
      return at;
    };
  }
  /** AUTO placement compares hosts by when a new arrival would start. Simulate
   * the queue in its service order, so floors that cannot run together run one
   * after another (windows2-linux 2026-11-17: 16 GiB waiters on a 21 GiB host).
   * The arrival starts once every waiter ahead has started and the memory and
   * cores left fit its floor and CPU grant, else at the next release (nl1
   * 2026-12-14: 48 cores and 421 queued cores projected like nl3's 128). Without a named arrival every
   * eligible waiter is ahead and the smallest floor ahead stands in (any memory
   * when none waits). A named arrival has only the eligible waiters its service order puts ahead
   * of it, by the same comparison drain uses. A slot or waiter without a recorded
   * p99 takes the mean recorded p99; with none recorded, or no achievable
   * memory, there is no projection (null). */
  function projectedArrivalStartMs(now, arrival, budget = slotResourceBudget(), namedPlacement = false, projectedWaiters) {
    const namedFloor = namedPlacement ? minimumFloor(arrival) : arrival?.floorKiB;
    if ((namedFloor ?? 1) > sample.achievableMemoryKiB) return null;
    if (arrival) orderWaiting();
    const serviceComparison = compareService(now);
    const queued = waiting.filter(item => !item.slot && canHoldHead(item, budget)
      && (!arrival || serviceComparison(item, arrival) < 0));
    const recorded = [...[...slots.values()].filter(slot => Number.isFinite(slot.admittedAt))
      .map(slot => projectedDuration(slot).p99DurationMs).filter(duration => duration > 0),
      ...queued.map(item => projectedDuration(item).p99DurationMs).filter(duration => duration > 0)];
    const work = slots.size + queued.length;
    if (!work) return namedPlacement ? null : 0;
    if (!(sample.achievableMemoryKiB > 0) || !recorded.length) return null;
    const meanMs = recorded.reduce((sum, ms) => sum + ms, 0) / recorded.length;
    const startAt = simulateServiceOrder(now, meanMs);
    for (const item of queued) {
      const start = startAt(minimumFloor(item), projectedDuration(item).p99DurationMs ?? meanMs, minimumCpuCores(item), item);
      // The CPU and RAM model cannot predict when a disk wait clears.
      if (projectedWaiters && item.waitReason?.check !== 'disk') projectedWaiters.set(item, Math.ceil(start));
    }
    const floorKiB = namedFloor ?? (queued.length ? Math.min(...queued.map(minimumFloor)) : 1);
    const start = startAt(floorKiB, undefined, arrival?.cores ?? 0, arrival, namedPlacement);
    return start === null || (namedPlacement && start === 0) ? null : Math.ceil(start);
  }
  /** Use the head's earliest projected CPU and memory grant. Outside CPU
   * pressure can lift or be bypassed by the head. Slots with unknown or
   * elapsed durations release immediately in the simulation. Either can
   * shorten the window available to later work. An open browser has no end
   * to wait for, so memory only it can free doesn't hold back other jobs. */
  function projectedHeadStartAt(head, now) {
    const startAt = simulateServiceOrder(now, 0, totalCpuCores, true);
    return now + startAt(minimumFloor(head), undefined, minimumCpuCores(head), head);
  }
  function surplusAfterHead(head, now) {
    const headFloorKiB = minimumFloor(head);
    let requiredRelease;
    let pendingKiB = 0;
    let heldCores = 0;
    for (const slot of slots.values()) {
      const residentKiB = residentOf(slot);
      const launchKiB = growthKiB(slot, residentKiB);
      pendingKiB += launchKiB;
      heldCores += slot.cpuCores;
      // Every started payload retains its floor. Only spend surplus if the
      // head cannot coexist with that floor, even if its resident set shrinks.
      if (!requiredRelease && !isQaBrowser(slot) && (hasSlotPayload(slot) || retainsCompilerMemoryFloor(slot))
        && (remainingSlotTimeMs(slot, now) ?? 0) <= 0
        && headFloorKiB + slot.floorKiB > sample.achievableMemoryKiB) {
        requiredRelease = { residentKiB, launchKiB, cpuCores: slot.cpuCores };
      }
    }
    if (!requiredRelease) return;
    const afterReleaseKiB = Math.min(sample.achievableMemoryKiB,
      Math.min(sample.availableMemoryKiB, hostRoomKiB(sample)) + requiredRelease.residentKiB);
    const memoryKiB = afterReleaseKiB - headFloorKiB - (pendingKiB - requiredRelease.launchKiB);
    const cpuCores = totalCpuCores - cpu.pressure - heldCores + requiredRelease.cpuCores
      - accountedCpuCores(head, head.floorOptions?.at(-1).workers);
    if (memoryKiB > 0 && cpuCores > 0) return { memoryKiB, cpuCores };
  }
  // Only the actual service head may bypass outside CPU pressure. Keep
  // counting live CPU reservations, and carry ownership in the slot address.
  function cpuPressureHead(now, budget, items = waiting) {
    if (cpu.pressure === 0) return;
    // A protected waiter that cannot hold the turn must leave the CPU
    // exception available to the next eligible waiter as well.
    const head = items.find(item => !waitingOnlyForDisk(item) && ordinaryCapacityWaiter(item, budget)
      && (!protectedTurn(item, now) || canHoldHead(item, budget)));
    if (head && (slots.size === 0 || overdue(head, now))) return head;
  }
  function hasCpuPressureExemption() {
    return [...slots.values()].some(slot => slot.pressureExempt);
  }
  async function drain({ memoryObserved = false, newArrival } = {}) {
    cpu = readCpuForOffer();
    const eligibilityTime = Date.now();
    const considerFocused = nextTurn === 'focused' && waiting.some(item => !item.slot && overdue(item, eligibilityTime));
    for (const watch of capacityWatches.values()) {
      if (watch.socket.destroyed) continue;
      for (const head of watch.heads.values()) {
        if (!head.capacityHeadBound || !(protectedTurn(head, eligibilityTime)
          || (considerFocused && freshFocused(head, eligibilityTime)))) continue;
        watch.bounds.delete(head.capacityHeadBound.key);
        head.capacityHeadBound = undefined;
        sizeWaitingItem(head);
        waiting.push(head);
      }
    }
    orderWaiting();
    const initialBudget = slotResourceBudget();
    const initialPressureHead = cpuPressureHead(Date.now(), initialBudget);
    const canRefreshForException = initialPressureHead && !hasCpuPressureExemption()
      && minimumCpuCores(initialPressureHead) <= totalCpuCores - initialBudget.reservedCpuCores;
    // A capacity-only wake is cheap. Before it can offer work, refresh memory
    // if the arrival or CPU-blocked request skipped its normal observation.
    if (!memoryObserved && (canRefreshForException || waiting.some(item => !item.slot && !item.blocked
      && (item === newArrival || item.waitingForCpu)
      && minimumCpuCores(item) <= initialBudget.unreservedCpuCores + (isCommitEntry(item) ? COMMIT_ENTRY_CPU_SHARE : 0)))) {
      await observe();
      memoryObserved = true;
      cpu = readCpuForOffer();
      orderWaiting();
    }
    await offerPass(Date.now(), waiting, memoryObserved);
  }
  // The named placement view walks the same offer policy as a grant. Its
  // transient charges model work ahead; only the real pass holds resources.
  async function offerPass(now, items, memoryObserved, placement) {
    const budget = slotResourceBudget();
    let availableMemoryKiB = budget.unreservedMemoryKiB;
    let availableCpuCores = budget.unreservedCpuCores;
    let cpuCoresWithoutPressure = totalCpuCores - budget.reservedCpuCores;
    let head;
    let headStartAt;
    let headSurplus;
    const pressureHead = cpuPressureHead(now, budget, items);
    let hasExemption = hasCpuPressureExemption();
    const pledgingHead = selectServiceHead(cpu.pressure, now, budget, items);
    const headWaitingForMemory = Boolean(pledgingHead && !waitingOnlyForDisk(pledgingHead) && minimumFloor(pledgingHead) > availableMemoryKiB);
    const serviceOrder = pledgingHead && items[0] !== pledgingHead
      ? [pledgingHead, ...items.filter(item => item !== pledgingHead)] : items;
    // Keep a small share for one memory-ready commit entry load while it
    // waits for enough CPU for the normal grant. Never revoke live grants.
    const waitingForGatePreparation = item => isCommitEntry(item) && !waitingOnlyForDisk(item) && !item.slot
      && canEnterServiceOrder(item) && !item.noWait && minimumCpuCores(item) <= totalCpuCores;
    const commitEntry = headWaitingForMemory || hasCommitEntry() ? undefined : serviceOrder.find(item =>
      waitingForGatePreparation(item)
      && (item.floorOptions?.at(-1).floorKiB ?? item.floorKiB) <= availableMemoryKiB);
    let commitEntryOffered = false;
    const commitEntryShare = item => !protectedTurn(item, now) && commitEntry && item !== commitEntry && !commitEntryOffered
      && !commitEntry.slot && canEnterServiceOrder(commitEntry)
      ? Math.min(COMMIT_ENTRY_CPU_SHARE, minimumCpuCores(commitEntry)) : 0;
    // Serve overdue requests before the reserved gate share. Extra gate loads
    // may use what remains once eligible ordinary demand has an offer.
    const protectedItems = [];
    const regularItems = [];
    for (const item of serviceOrder) (protectedTurn(item, now) ? protectedItems : regularItems).push(item);
    const gateHead = pledgingHead && isCommitEntry(pledgingHead) ? pledgingHead : undefined;
    let ordered = [
      ...protectedItems,
      ...(commitEntry && !protectedTurn(commitEntry, now) ? [commitEntry] : []),
      ...(gateHead && gateHead !== commitEntry && !protectedTurn(gateHead, now) ? [gateHead] : []),
      ...regularItems.filter(item => !isCommitEntry(item)),
      ...regularItems.filter(item => isCommitEntry(item) && item !== commitEntry && item !== gateHead),
    ];
    const assignHead = item => {
      head = item;
      if (!placement) reserveHead(head);
      const reservation = headReservation(head, availableMemoryKiB);
      const protectedHead = protectedTurn(head, now) && head.headPriority < PRODUCER_RANK;
      const waitingForMemory = minimumFloor(head) > availableMemoryKiB;
      if (protectedHead || (waitingForMemory && head.headPriority < PRODUCER_RANK)) {
        headStartAt = projectedHeadStartAt(head, now);
        // Leave the budget available to jobs that can finish before the head
        // starts. It is still tried first whenever a grant can fit.
        if (headStartAt > now) return;
      }
      if (protectedHead) {
        headSurplus = surplusAfterHead(head, now);
        if (headSurplus) return;
      }
      availableMemoryKiB = Math.max(0, availableMemoryKiB - reservation.memoryKiB);
      availableCpuCores = Math.max(0, availableCpuCores - reservation.cpuCores);
    };
    let backfillBlockedBy;
    let foundCapacityWaiter = false;
    const firstProtected = protectedWaiter(now, budget, items);
    const serviceComparison = compareService(now);
    // A protected disk wait holds its place on the devices it needs. Keep
    // the first such waiter per device as this ordered pass encounters them.
    let firstDiskWaiter;
    let unknownDiskWaiter;
    let diskWaiters;
    const earlierThan = (first, second) => !second || serviceComparison(first, second) < 0;
    const protectDiskTurn = item => {
      // If the request cannot fit even by itself on an idle device, keeping
      // smaller writers idle cannot make it fit. Keep its original place and
      // try it first on each pass. Protect its turn once it fits alone.
      if (item.waitReason?.idleShortfall) return;
      if (earlierThan(item, firstDiskWaiter)) firstDiskWaiter = item;
      if (!item.writeDevices?.length) {
        if (earlierThan(item, unknownDiskWaiter)) unknownDiskWaiter = item;
        return;
      }
      diskWaiters ??= new Map();
      for (const device of item.writeDevices) {
        if (earlierThan(item, diskWaiters.get(device))) diskWaiters.set(device, item);
      }
    };
    const behindDiskTurn = item => {
      if (!firstDiskWaiter || !requestsDiskWrite(item)) return false;
      // Protect the next write, not a read-only offer. The ordinary disk check
      // still requires a published install and READY must claim the checkout.
      const follows = waiter => waiter && serviceComparison(item, waiter) > 0
        && (placement || waiter.waitReason?.diskGate !== 'rotational-writer' || !canClaimFocusedSource(item));
      return follows(unknownDiskWaiter) || (item.writeDevices?.length
        ? item.writeDevices.some(device => follows(diskWaiters?.get(device)))
        : follows(firstDiskWaiter));
    };
    let preferred;
    const offerOrder = (item, p99DurationMs) => {
      const followsProtected = !preferred?.has(item) && firstProtected && serviceComparison(item, firstProtected) > 0;
      const behindHead = head && (!followsProtected || firstProtected === head);
      const surplus = behindHead ? headSurplus : undefined;
      const timedBackfill = behindHead && headStartAt !== undefined
        && p99DurationMs > 0 && Date.now() + p99DurationMs <= headStartAt;
      const backfillsHead = Boolean(surplus) || timedBackfill;
      const protectedOrder = (followsProtected && !backfillsHead && !waitingOnlyForDisk(firstProtected))
        || behindDiskTurn(item);
      return { surplus, timedBackfill, backfillsHead,
        protectedBlock: protectedOrder ? backfillBlockedBy ?? 'HSTACK_CPU_BUSY' : undefined,
        laterBlock: backfillBlockedBy && !backfillsHead ? backfillBlockedBy : undefined };
    };
    const offerCapacity = (item, { surplus, backfillsHead }) => {
      const extraGate = !protectedTurn(item, now) && isCommitEntry(item) && item !== commitEntry && item !== gateHead;
      const share = commitEntryShare(item);
      const offerMemoryKiB = Math.min(availableMemoryKiB, surplus?.memoryKiB ?? Infinity);
      const ordinaryCpuCores = Math.min(Math.max(0, availableCpuCores - share), surplus?.cpuCores ?? Infinity);
      const offerCpuCores = backfillsHead ? ordinaryCpuCores
        : !hasExemption && item === commitEntry
          ? Math.min(cpuCoresWithoutPressure, availableCpuCores + COMMIT_ENTRY_CPU_SHARE)
          : item === pressureHead && !hasExemption
            ? Math.max(ordinaryCpuCores, cpuCoresWithoutPressure - share) : ordinaryCpuCores;
      return { extraGate, offerMemoryKiB, offerCpuCores,
        ...fitResources(item, offerMemoryKiB, ordinaryCpuCores, offerCpuCores) };
    };
    // Try routed worktrees in arrival order. Only an actual offer consumes
    // this turn, so a failed disk or workspace check leaves the next one eligible.
    const mayYield = !firstProtected || (nextTurn !== 'aged' && !firstProtected.queueFirst && !firstProtected.slot
      && !firstProtected.capacityHeadReady && !items.some(item => item.slot && (freshFocused(item, now) || worktreeFocus(item))));
    if (mayYield) {
      const fits = item => !item.slot && canHoldHead(item, budget) && offerCapacity(item, {}).fits;
      const candidates = items.filter(item => worktreeFocus(item) && fits(item)).sort((left, right) =>
        Number(Boolean(right.capacityHeadReady)) - Number(Boolean(left.capacityHeadReady)) || compareArrival(left, right));
      if (!candidates.length && firstProtected && nextTurn === 'focused') {
        const legacy = regularItems.find(item => freshFocused(item, now) && fits(item));
        if (legacy) candidates.push(legacy);
      }
      if (candidates.length) {
        const first = firstProtected ?? ordered.find(item => freshFocused(item, now) || worktreeFocus(item));
        const index = ordered.indexOf(first);
        preferred = new Set(candidates);
        ordered = [...ordered.slice(0, index), ...candidates, ...ordered.slice(index).filter(item => !preferred.has(item))];
      }
    }
    const noteCapacityWait = (item, waitingForMemory) => {
      if (worktreeFocus(item) && !protectedTurn(item, now)) return;
      if (!canReserveHead(item, cpu.pressure, now, budget)) return;
      if (!foundCapacityWaiter) {
        foundCapacityWaiter = true;
        if (protectedTurn(item, now)) backfillBlockedBy = waitingForMemory ? 'HSTACK_MEMORY_BUSY' : 'HSTACK_CPU_BUSY';
      }
      if (!head && !yieldsToQueueFirstCompiler(item, budget, items)) {
        assignHead(item);
        if (waitingForMemory) backfillBlockedBy = 'HSTACK_MEMORY_BUSY';
      }
    };
    const holdReadyWatch = item => {
      preferred = undefined;
      head = item;
      if (!placement) reserveHead(item);
      headSurplus = surplusAfterHead(item, now);
      headStartAt = undefined;
      backfillBlockedBy = 'HSTACK_MEMORY_BUSY';
    };
    const chargeOffer = (item, slot, surplus) => {
      preferred = undefined;
      const { floorKiB, cpuCores } = slot;
      if (surplus) {
        surplus.memoryKiB -= floorKiB;
        surplus.cpuCores -= cpuCores;
      }
      commitEntryOffered ||= item === commitEntry;
      hasExemption ||= cpuCores > availableCpuCores;
      budget.unreservedMemoryKiB -= floorKiB;
      availableMemoryKiB -= floorKiB;
      availableCpuCores = Math.max(0, availableCpuCores - cpuCores);
      cpuCoresWithoutPressure -= cpuCores;
    };
    let observeFilesystem;
    let publicationWaitersByScope;
    let projectedDiskWriter = false;
    const diskForTurn = async (item, ioWait) => {
      let disk;
      try {
        if (item.cacheBaseDir) observeFilesystem ??= createWorkerFilesystemSweep();
        disk = await observeDiskAtOffer({ ...item, observeFilesystem }, ioWait, !ioWait);
      } catch (error) {
        recordFailure(error);
        refuse(item, 'HSTACK_ADMISSION_UNAVAILABLE', error.code ?? error.name);
        return;
      }
      if (!disk.admitted) {
        waitOrRefuseDisk(item, disk);
        if (!item.settled && protectedTurn(item, now) && canHoldHead(item, budget)) protectDiskTurn(item);
        return;
      }
      item.waitingForDisk = false;
      return disk;
    };
    for (const item of placement ? ordered.slice(0, ordered.indexOf(placement) + 1) : ordered) {
      if (item.slot || item.blocked) continue;
      const { durationClass, p99DurationMs } = projectedDuration(item);
      if (!placement) {
        item.waitReason = undefined;
        // Audit-only hold from this pass. waitReason also drives refusal and capacity watch decisions.
        item.waitHold = undefined;
      }
      if (item.socket?.destroyed) { if (!placement) removeWaiting(item); continue; }
      const minimumFloorKiB = minimumFloor(item);
      if (!memoryCapacityFits(item)) {
        if (!placement) refuse(item, 'HSTACK_MEMORY_CAPACITY');
        continue;
      }
      if (minimumCpuCores(item) > totalCpuCores) {
        if (!placement) refuse(item, 'HSTACK_CPU_CAPACITY');
        continue;
      }
      if (uiLoadBlocked(item)) {
        if (!placement) {
          item.waitReason = { check: 'cpu-load', load1: hostLoad, limitCores: totalCpuCores };
          item.waitingForMemory = item.waitingForDisk = false;
          item.waitingForCpu = true;
          if (item.noWait) refuse(item, 'HSTACK_CPU_BUSY');
        }
        continue;
      }
      if (waitsForPublicationTurn(item)) {
        if (!placement) {
          item.waitingForMemory = item.waitingForCpu = false;
          if (item.noWait) refuse(item, 'HSTACK_WORKSPACE_RESOURCE_BUSY');
          else item.waitHold = 'publication-turn';
        }
        continue;
      }
      // A real capacity check can discover a workspace block during this pass.
      if (!placement && firstProtected && !canEnterServiceOrder(firstProtected)) return drain({ memoryObserved });
      const offer = offerOrder(item, p99DurationMs);
      if (offer.protectedBlock) {
        if (placement) continue;
        const ioWait = item.noWait && diskIoWait(item);
        if (ioWait) {
          await diskForTurn(item, ioWait);
          continue;
        }
        if (item.noWait) {
          item.waitReason = { check: 'protected-turn' };
          refuse(item, offer.protectedBlock, 'PROTECTED_TURN');
        } else item.waitHold = 'protected-turn';
        continue;
      }
      // A known disk shortage holds only the affected write devices.
      // Recheck it before a concurrent CPU or memory wait can block all jobs.
      let disk;
      if (item.waitingForDisk || diskIoWait(item, projectedDiskWriter)) {
        if (placement) {
          if (protectedTurn(item, now) && canHoldHead(item, budget)) protectDiskTurn(item);
          continue;
        }
        disk = await diskForTurn(item);
        if (!disk) continue;
      }
      if (offer.laterBlock) {
        if (placement) continue;
        if (item.noWait) {
          item.waitReason = { check: 'protected-turn' };
          refuse(item, offer.laterBlock);
        } else item.waitHold = 'later-turn';
        continue;
      }
      const { surplus, timedBackfill } = offer;
      const { extraGate, offerMemoryKiB, offerCpuCores, fitting, fits } = offerCapacity(item, offer);
      if (extraGate && (foundCapacityWaiter || !fits)) {
        if (placement) continue;
        item.waitingForMemory = minimumFloorKiB > offerMemoryKiB;
        item.waitingForCpu = !item.waitingForMemory && !foundCapacityWaiter;
        if (item.noWait) {
          item.waitReason = { check: 'protected-turn' };
          refuse(item, item.waitingForMemory ? 'HSTACK_MEMORY_BUSY' : 'HSTACK_CPU_BUSY');
        } else {
          item.waitHold = 'extra-gate';
          if (item.locks.length && !item.capacityHeadWatch) send(item.socket, { kind: 'capacity-wait' });
        }
        continue;
      }
      if (!fits) {
        if (placement) {
          if (!item.noWait) noteCapacityWait(item, minimumFloorKiB > offerMemoryKiB);
          continue;
        }
        item.waitingForMemory = minimumFloorKiB > offerMemoryKiB;
        item.waitingForCpu = !item.waitingForMemory;
        item.waitReason = item.waitingForMemory
          ? memoryWaitReason(offerMemoryKiB < budget.unreservedMemoryKiB ? 'protected-surplus' : 'memory-budget',
            minimumFloorKiB, offerMemoryKiB)
          : { check: 'cpu', requiredCores: item.floorOptions ? Math.min(...item.floorOptions
            .filter(option => option.floorKiB <= offerMemoryKiB).map(option => accountedCpuCores(item, option.workers)))
            : minimumCpuCores(item), availableCores: offerCpuCores };
        if (item.noWait) refuse(item, item.waitingForMemory ? 'HSTACK_MEMORY_BUSY' : 'HSTACK_CPU_BUSY');
        else {
          // Publication preference cannot block admitted work while this
          // request waits for that work to release its memory reservation.
          if (item.locks.length && !item.capacityHeadWatch) send(item.socket, { kind: 'capacity-wait' });
          // A head that cannot fit has not reached the client's resource
          // attempt yet. An active publication must not reserve its floor.
          const resources = readResources(item);
          if (!resources) continue;
          if (resources.publicationBlocked) {
            item.blocked = true;
            item.publicationBlocked = true;
            item.resourceSnapshot = resources.snapshot;
          } else noteCapacityWait(item, item.waitingForMemory);
        }
        continue;
      }
      const floorKiB = fitting?.floorKiB ?? item.floorKiB;
      const cpuCores = accountedCpuCores(item, fitting?.workers);
      if (placement) {
        if (item === placement) return true;
        if (item.capacityHeadWatch) holdReadyWatch(item);
        else {
          chargeOffer(item, { floorKiB, cpuCores }, surplus);
          projectedDiskWriter ||= requestsDiskWrite(item);
        }
        continue;
      }
      item.waitingForMemory = item.waitingForCpu = false;
      if (item.socket.destroyed) { removeWaiting(item); continue; }
      // Observe before publishing a reservation: a failed request must not
      // leave a slot that its client was never offered.
      const resources = readResources(item);
      if (!resources) continue;
      // The shared recovery sample can predate growth outside every admitted
      // slot. Re-evaluate the offer from a fresh host observation before charging it.
      if (!memoryObserved) {
        await observe();
        return drain({ memoryObserved: true });
      }
      if (resources.publicationBlocked && (item.capacityHeadWatch || item.appSeatUnit)) {
        if (item.noWait && !item.capacityHeadWatch) refuse(item, 'HSTACK_WORKSPACE_RESOURCE_BUSY');
        else {
          item.blocked = item.publicationBlocked = true;
          item.resourceSnapshot = resources.snapshot;
        }
        continue;
      }
      disk ??= await diskForTurn(item);
      if (!disk) continue;
      if (item.capacityHeadWatch) {
        // Preserve the turn from edge to fresh acquire. Even a ready watch
        // does not acquire workspace locks, disk reservations or a slot.
        holdReadyWatch(item);
        item.waitHold = 'awaiting-reacquire';
        if (!item.capacityHeadReady) {
          item.capacityHeadReady = true;
          capacityHeadEdge(item);
        }
        continue;
      }
      let backfill;
      if (surplus) {
        backfill = { borrowedKiB: 0, headStartInMs: null };
      } else if (timedBackfill) {
        const headStartInMs = headStartAt - Date.now();
        if (p99DurationMs > headStartInMs) {
          if (item.noWait) {
            item.waitReason = { check: 'protected-turn' };
            refuse(item, backfillBlockedBy);
          } else item.waitHold = 'timed-backfill';
          continue;
        }
        const pledgedKiB = headReservation(head, availableMemoryKiB).memoryKiB;
        const freeKiB = Math.max(0, availableMemoryKiB - pledgedKiB);
        backfill = { borrowedKiB: Math.max(0, floorKiB - freeKiB), headStartInMs };
      }
      if (backfill) backfillCount += 1;
      const slotId = randomUUID();
      const pressureExempt = cpuCores > availableCpuCores;
      // An install can still write when the byte estimate is unavailable.
      // Its existing disk slot carries the writer turn with a zero byte charge.
      const holdsDisk = disk.requiredAdditionalBytes > 0 || (rotationalDisk && requestsDiskWrite(item));
      const address = slotAddress(root, item.pid, floorKiB, slotId, cpuCores, pressureExempt, holdsDisk);
      const key = item.identityKey;
      const slot = { address, pid: item.pid, className: item.className, resourceClass: item.resourceClass, projects: item.projects, floorKiB, cpuCores, workers: cpuCores, control: item.socket,
        slotId, noWait: item.noWait, durationClass, p99DurationMs, identityKey: key, compilerTestSuite: item.compilerTestSuite === true,
        compilerMemoryMeasurement: item.compilerMemoryMeasurement, compilerBudget: Boolean(item.compilerBudget),
        identityDuration: item.identityDuration, pressureExempt,
        arrivedAt: item.arrivedAt, arrivalOrder: item.arrivalOrder, judgment: item.judgment, appSeatUnit: item.appSeatUnit };
      if (holdsDisk) {
        slot.diskReservations = disk.filesystems.map(({ device, additionalBytes, installBytes }) => ({
          device, bytes: additionalBytes ?? disk.requiredAdditionalBytes ?? 0, ...(installBytes ? { installBytes } : {}),
        }));
        slot.diskRequest = diskSlotRequest(item);
        // The current writer may finish before READY. A conditional offer
        // must never turn into a cold grant that takes the next writer's turn.
        if (disk.writerWait) slot.writerWait = disk.writerWait.ioWait;
      }
      slots.set(address, slot);
      chargeOffer(item, slot, surplus);
      item.slot = slot;
      if (headPledge?.item === item) reserveHead();
      item.resourceSnapshot = resources.snapshot;
      const excludedPublicationPaths = pendingPublicationTurns.size > 0
        ? item.observation.publicationPaths.filter(path => pendingPublicationTurns.has(path)) : [];
      item.excludedPublicationPaths = excludedPublicationPaths.length ? excludedPublicationPaths : undefined;
      let publicationPreferences;
      if (item.publicationScopeId && resources.firstPreferences?.length) {
        publicationWaitersByScope ??= new Map(waiting.filter(waiter => waiter.publicationScopeId)
          .map(waiter => [waiter.publicationScopeId, waiter]));
        // A live preference is independent unless this broker still has that
        // client queued. Hold only the transferred paths until READY or return.
        publicationPreferences = resources.firstPreferences.filter(([path, scopeId]) => {
          const waiter = publicationWaitersByScope.get(scopeId);
          return !pendingPublicationTurns.has(path) && waiter && !waiter.slot && !waiter.settled && !waiter.socket.destroyed;
        });
        if (publicationPreferences.length) {
          slot.publicationTurnPaths = publicationPreferences.map(([path]) => path);
          for (const path of slot.publicationTurnPaths) pendingPublicationTurns.add(path);
        }
      }
      send(item.socket, { kind: 'reserved', slotAddress: address, floorKiB, cpuCores, workers: slot.workers,
        ...(slot.appSeatUnit ? { appSeatUnit: slot.appSeatUnit } : {}),
        ...(publicationPreferences?.length ? { publicationPreferences } : {}),
        ...(excludedPublicationPaths.length ? { excludedPublicationPaths } : {}),
        ...(slot.compilerMemoryMeasurement ? { compilerMemoryMeasurement: true } : {}),
        ...(slot.compilerBudget ? { compilerBudget: true } : {}),
        ...(slot.diskReservations ? { diskReservations: slot.diskReservations,
          ...(diskPhaseSupported(slot) && slot.diskRequest.diskScratch ? { diskPhase: true } : {}) } : {}),
        ...(backfill ? { backfill } : {}) });
      // Reuse the normal pre-offer observation for the next fitting job.
      // Refused waiters still share this pass without a census per arrival.
      memoryObserved = false;
    }
    if (placement) return false;
    publishCapacityOfferWatches(item => {
      const order = offerOrder(item, projectedDuration(item).p99DurationMs);
      if (uiLoadBlocked(item) || order.protectedBlock || order.laterBlock || diskIoWait(item)) return false;
      const { extraGate, fits } = offerCapacity(item, order);
      return fits && !(extraGate && foundCapacityWaiter);
    });
    reserveHead(head);
    // Tell the pledging waiter what it holds, so it can resend it to a successor.
    if (head?.headPledge && !head.capacityHeadWatch && !head.socket.destroyed) {
      const held = { memoryKiB: Math.min(head.headPledge.memoryKiB, head.floorOptions?.at(-1).floorKiB ?? head.floorKiB),
        cpuCores: Math.min(head.headPledge.cpuCores, minimumCpuCores(head)) };
      // Only a change from what it last heard (nothing held at first) is sent.
      if (held.memoryKiB !== (head.sentHold?.memoryKiB ?? 0) || held.cpuCores !== (head.sentHold?.cpuCores ?? 0)) {
        head.sentHold = held;
        send(head.socket, { kind: 'held', ...held });
      }
    }
    refreshWatchers();
  }
  function diskPhaseSupported(slot) {
    return releasesDiskSpaceWhenIdle(slot) || Boolean(slot.diskRequest?.revisionInstall)
      || (rotationalDisk && slot.diskRequest?.className === 'validation');
  }
  async function connectSlot(slot) {
    const peer = createConnection(slot.address);
    slot.peer = peer;
    await new Promise((resolveConnected, reject) => {
      peer.once('connect', resolveConnected);
      peer.once('error', reject);
    });
    peer.on('error', () => {});
    // Current clients retain admitted duration metadata with their existing
    // lifetime socket. A successor adopts it without another job or timer.
    const lines = createInterface({ input: peer });
    lines.on('error', () => {});
    lines.on('line', line => {
      let metadata;
      try { metadata = JSON.parse(line); } catch { return; }
      if (metadata.kind === 'slot-disk-reservations') {
        const reservations = metadata.reservations;
        if (slot.recoveringDisk && Array.isArray(reservations) && reservations.length > 0
          && reservations.every(reservation => typeof reservation?.device === 'string'
            && Number.isSafeInteger(reservation.bytes) && reservation.bytes >= 0
            && (reservation.installBytes === undefined || (Number.isSafeInteger(reservation.installBytes)
              && reservation.installBytes >= 0 && reservation.installBytes <= reservation.bytes)))) {
          enqueue(async () => {
            if (!slot.recoveringDisk) return;
            slot.diskReservations = reservations;
            const request = metadata.request;
            slot.diskRequest = request && typeof request.repoDir === 'string' && typeof request.className === 'string'
              ? diskSlotRequest(request) : { diskScratch: inheritedDiskScratch(slot.pid) };
            if (diskPhaseSupported(slot) && privateDiskScratch(slot.diskRequest.diskScratch)) {
              slot.diskIdle = existsSync(diskIdlePath(slot));
            }
            slot.recoveringDisk = false;
            await drain();
          });
        }
        return;
      }
      // Older retained clients sent lifetime memory.peak as slot-peak.
      // Only the working-set message may complete a new sample.
      if (metadata.kind === 'slot-working-set') {
        if (!Number.isSafeInteger(metadata.peakKiB) || metadata.peakKiB <= 0 || typeof metadata.className !== 'string'
          || (metadata.resourceClass !== undefined && typeof metadata.resourceClass !== 'string')
          || (metadata.projects !== undefined && (!Array.isArray(metadata.projects) || metadata.projects.some(project => typeof project !== 'string')))) return;
        enqueue(() => {
          if (!slot.admitted || slot.identityKey !== identityKey(metadata)) return;
          slot.workingSetIdentity = metadata;
          slot.peakWorkingSetKiB = Math.max(slot.peakWorkingSetKiB ?? 0, metadata.peakKiB);
        });
        return;
      }
      if (metadata.kind === 'slot-completed') {
        if (Number.isSafeInteger(metadata.status)) enqueue(() => {
          if (slot.judgmentFinished) return;
          slot.cgroupMemoryPeakBytes = readSlotMemoryPeakBytes(slot.pid);
          slot.memoryKilled = readSlotOomKillCount(slot.pid) > 0;
          const finishedAt = Date.now();
          pruneFinished(finishedAt);
          recentlyFinished.push({ ...(slot.judgment ?? queueJudgment()), finishedAt });
          slot.exitCode = metadata.status;
          slot.terminalObservedAt = finishedAt;
          slot.judgmentFinished = true;
          refreshStallObservation();
          if (slot.exitCode === 0 && Number.isSafeInteger(metadata.cpuMilliCores) && metadata.cpuMilliCores > 0) {
            slot.cpuMilliCores = metadata.cpuMilliCores;
          }
        });
        return;
      }
      if (metadata.kind === 'slot-started') {
        if (!slot.payloadStarted) {
          slot.payloadStarted = true;
          if (started && (waiting.length || capacityWatches.size)) enqueue(releaseDecision);
        }
        if (metadata.canSettleStall === true && !slot.canSettleStall) {
          slot.canSettleStall = true;
          recordStallProgress(slot);
        }
        return;
      }
      if (metadata.kind === 'slot-progress') {
        if (Number.isSafeInteger(metadata.progressPosition) && metadata.progressPosition > 0) {
          slot.progressPosition = metadata.progressPosition;
        }
        if (slot.canSettleStall && !slot.judgmentFinished) recordStallProgress(slot);
        return;
      }
      if (metadata.kind === 'slot-identity') {
        if (typeof metadata.className !== 'string'
          || (metadata.resourceClass !== undefined && typeof metadata.resourceClass !== 'string')
          || (metadata.projects !== undefined && (!Array.isArray(metadata.projects)
            || metadata.projects.some(project => typeof project !== 'string')))) return;
        enqueue(async () => {
          slot.identityKey ??= identityKey(metadata);
          if (metadata.canSettleStall === true) slot.canSettleStall = true;
          slot.judgment ??= queueJudgment(metadata.judgment);
          const key = slot.recovered ? slot.identityKey : null;
          if (slot.recovered) {
            slot.className = metadata.className;
            slot.resourceClass = metadata.resourceClass;
            slot.projects = metadata.projects;
            slot.compilerMemoryMeasurement = metadata.compilerMemoryMeasurement === true;
            slot.compilerTestSuite = metadata.compilerTestSuite === true;
            slot.compilerBudget = metadata.compilerBudget === true;
            slot.identityDuration = recordedIdentityDuration(key);
          }
          const peaks = recordedIdentityPeaks().get(key)?.samples;
          const scopePeak = slot.recovered ? recordedScopePeakKiB(metadata) : undefined;
          const peak = slot.recovered
            ? scopePeak ?? recordedClassPeakKiB(metadata.resourceClass ?? metadata.className) ?? (peaks && nearestRank(peaks, 0.95))
            : undefined;
          if (!slot.compilerMemoryMeasurement && !slot.compilerBudget) {
            if (slot.recovered && isCoherence(metadata)) {
              slot.floorKiB = Math.max(slot.floorKiB, recordedIdentityFloorKiB({ ...metadata, floorKiB: slot.floorKiB }, scopePeak, peak));
            } else if (peak !== undefined) slot.floorKiB = Math.max(slot.floorKiB, scopePeak ?? roundPeak(peak));
          }
          if (slot.missingCpuCharge && Object.hasOwn(COLD_ADMISSION_CPU_CORES, metadata.resourceClass ?? metadata.className)) {
            slot.cpuCores = hostCpuCores(metadata);
            slot.missingCpuCharge = false;
            if (started && waiting.length) await drain();
          }
        });
        return;
      }
      if (metadata.kind !== 'slot-duration' || !validDuration(metadata)
        || !Number.isSafeInteger(metadata.admittedAt) || metadata.admittedAt < 0
        || !/^[a-f0-9-]{36}$/.test(metadata.slotId ?? '')
        || !Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, metadata.className)) return;
      enqueue(() => {
        Object.assign(slot, { admittedAt: metadata.admittedAt, slotId: metadata.slotId, className: metadata.className,
          durationClass: metadata.durationClass, p99DurationMs: metadata.p99DurationMs });
        refreshStallObservation();
        refreshWatchers();
      });
    });
    peer.once('close', () => enqueue(() => release(slot)));
    return slot;
  }
  function admittedAncestor(pid, inheritedDiskSlot) {
    const activeOwners = new Map();
    let appSeatOwners;
    for (const slot of slots.values()) {
      if (slot.floorKiB > 0 && (slot.admitted || slot.recovered)) {
        activeOwners.set(slot.pid, slot);
        if (slot.appSeatUnit) {
          appSeatOwners ??= new Map();
          appSeatOwners.set(slot.appSeatUnit, appSeatOwners.has(slot.appSeatUnit) ? null : slot);
        }
      }
    }
    if (activeOwners.size === 0) return;
    if (inheritedDiskSlot === pid && activeOwners.has(pid)) return activeOwners.get(pid);
    let appSeatUnit;
    // The process tree is authoritative even when a launcher dropped the
    // inherited markers. Only the live slot listener can own a grant.
    while (pid > 1) {
      let status;
      try { status = readFileSync(`/proc/${pid}/status`, 'utf8'); }
      catch (error) {
        if (error.code === 'ENOENT' || error.code === 'ESRCH') return;
        throw error;
      }
      const parent = Number(/^PPid:\s+(\d+)$/m.exec(status)?.[1]);
      if (!Number.isSafeInteger(parent) || parent === pid) return;
      const slot = activeOwners.get(parent);
      if (slot) return slot;
      // Build launchers may enter a jobs scope before requesting admission.
      // Walk to the nearest App Seat service without losing an ordinary owner.
      if (appSeatOwners && !appSeatUnit) appSeatUnit = readAppSeatAdmissionUnit(pid);
      pid = parent;
    }
    return appSeatOwners?.get(appSeatUnit) ?? undefined;
  }

  function accept(socket) {
    controls.add(socket);
    let item;
    const lines = createInterface({ input: socket });
    // readline forwards input errors independently of the socket listener.
    // A disconnected control releases only its own unfinished admission.
    lines.on('error', () => socket.destroy());
    lines.on('line', line => enqueue(async () => {
      let request;
      try { request = JSON.parse(line); } catch { socket.destroy(); return; }
      if (request.kind === 'focused-checkout-returned') {
        for (const watch of capacityWatches.values()) {
          if ([...watch.bounds.values()].some(bound => bound.capacityReason === 'checkout')) capacityEdge(watch, 'checkout');
        }
        socket.end();
        return;
      }
      if (request.kind === 'slot-disk-phase') {
        const slot = slots.get(request.address);
        try {
          if (!(slot?.admitted || slot?.recovered) || !diskPhaseSupported(slot)
            || typeof request.idle !== 'boolean' || !privateDiskScratch(slot.diskRequest.diskScratch)) {
            send(socket, { kind: 'refused', reason: 'HSTACK_DISK_UNAVAILABLE', cause: 'disk phase slot unavailable' });
          } else if (request.idle) {
            yieldDiskWriter(slot);
            watchDiskCapacityChanged = true;
            if (releasesDiskSpaceWhenIdle(slot)) {
              diskScratchCredits.delete(slot);
              diskScratchScan?.invalidated.add(slot);
            }
            send(socket, { kind: 'admitted' });
            await drain();
          } else {
            const disk = await observeDiskAtOffer({ ...slot.diskRequest, slot });
            if (disk.admitted) {
              if (slot.diskIdle) unlinkSync(diskIdlePath(slot));
              slot.diskIdle = false;
              send(socket, { kind: 'admitted' });
            } else send(socket, { kind: 'refused', reason: 'HSTACK_DISK_UNAVAILABLE', cause: disk.reason });
          }
        } catch (error) {
          recordFailure(error);
          send(socket, { kind: 'refused', reason: 'HSTACK_DISK_UNAVAILABLE', cause: error.code ?? error.name });
        } finally { socket.end(); }
        return;
      }
      if (request.kind === 'watch-memory') {
        const watch = capacityWatches.get(subscribers.get(socket)?.id);
        let bound;
        try { bound = await watchMemoryOffer(watch, request); }
        catch (error) { recordFailure(error); }
        // A failed observation still releases the scope to the native attempt.
        send(socket, { kind: 'sample', capacityWatchId: watch?.id, memoryOfferId: request.capacityOfferId, ...bound }, {});
        return;
      }
      if (request.kind === 'drop-capacity-head') {
        const watch = capacityWatches.get(subscribers.get(socket)?.id);
        if (dropCapacityHead(watch, request.capacityHeadId)) await drain();
        return;
      }
      if (request.kind === 'watch') {
        if (subscribers.size === 0) ramDisk = readLinuxRamDiskUsage();
        const capacity = request.capacity === true;
        const previous = subscribers.get(socket);
        if (previous?.id) {
          const previousWatch = capacityWatches.get(previous.id);
          for (const id of previousWatch.heads.keys()) dropCapacityHead(previousWatch, id);
          capacityWatches.delete(previous.id);
        }
        const subscriber = { capacity };
        subscribers.set(socket, subscriber);
        if (capacity) {
          subscriber.id = randomUUID();
          capacityWatches.set(subscriber.id, { id: subscriber.id, socket, sequence: 0, bounds: new Map(), heads: new Map() });
          if (request.placement === true) {
            subscriber.placement = writerPlacement();
          }
          send(socket, { kind: 'sample', capacityWatchId: subscriber.id, capacityWatchSequence: 0,
            capacityChanged: false, capacityHeadSupported: true, placement: subscriber.placement,
            nextServiceClass: nextServiceClass(),
            ...(subscriber.placement && { capacityMemorySupported: true }) }, {});
        }
        refreshResourceCatchUp();
        return;
      }
      if (request.kind === 'admitted-ancestor') {
        let admitted = false;
        if (Number.isSafeInteger(request.pid) && request.pid > 1
          && Number.isSafeInteger(request.slotPid) && request.slotPid > 1) {
          // A detached launch can still proceed at ordinary priority if this
          // process-tree observation fails while verifying its parent.
          try { admitted = admittedAncestor(request.pid)?.pid === request.slotPid; } catch {}
        }
        socket.end(JSON.stringify({ kind: 'admitted-ancestor', admitted }) + '\n');
        return;
      }
      if (request.kind === 'sample') {
        const identity = request.identity;
        const valid = identity && typeof identity.resourceClass === 'string' && typeof identity.component === 'string'
          && typeof identity.entry === 'string' && Number.isSafeInteger(identity.floorKiB) && identity.floorKiB > 0
          && Array.isArray(identity.projects) && identity.projects.every(project => typeof project === 'string')
          && validCompilerBudget(identity) && validHostMemoryFloor(identity) && validQueuePosition(request);
        const hasWorkerPolicy = valid && (identity.compilerBudget !== undefined || identity.autoHostMemoryFloorKiB !== undefined);
        if (hasWorkerPolicy) {
          // A quiet broker has no resource catch-up timer. Refresh once when
          // this sample would use memory older than the existing observation cadence.
          if (lastMemoryObservationAt === undefined || Date.now() - lastMemoryObservationAt >= DEFAULT_FILE_CHANGE_CATCH_UP_MS) {
            try { await observe(); }
            catch (error) {
              send(socket, { kind: 'sample', placementFit: 'waiting', expectedStartMs: null }, {});
              socket.end();
              throw error;
            }
          }
          cpu = readCpuForOffer();
        }
        const projectedWaiters = request.includeQueue === true ? new Map() : undefined;
        const snapshot = observedStatus(!valid, projectedWaiters);
        const named = valid ? { resourceClass: identity.resourceClass, className: identity.resourceClass,
          component: identity.component, entry: identity.entry, projects: identity.projects, floorKiB: identity.floorKiB,
          focusedWorktree: identity.focusedWorktree === true, exactPreparationScope: identity.exactPreparationScope,
          compilerTestSuite: identity.compilerTestSuite === true, compilerBudget: identity.compilerBudget } : undefined;
        let placement;
        if (named) {
          sizeWaitingItem(named);
          const identityMemoryCapacityFits = memoryCapacityFits(named);
          // Keep the historical identity floor for callers sampling history
          // without a worker policy, such as scoped coherence selection.
          const identityFloorKiB = hasWorkerPolicy ? minimumFloor(named) : named.floorKiB;
          const now = Date.now();
          const rank = headPriorityRank(named);
          const arrival = { ...named, cacheBaseDir: hasWorkerPolicy,
            cores: hasWorkerPolicy ? minimumCpuCores(named) : HEAVYWEIGHT_COMMAND_RESOURCES[identity.resourceClass]?.cpuCores ?? 1,
            arrivedAt: request.arrivedAt ?? now, arrivalOrder: Infinity, queueFirst: request.queueFirst === true,
            ownPriority: rank, headPriority: rank };
          arrival.identityDuration = recordedIdentityDuration(identityKey(arrival));
          let ready = false;
          let expectedStartMs = null;
          if (identityMemoryCapacityFits && minimumCpuCores(arrival) <= totalCpuCores) {
            if (hasWorkerPolicy) {
              orderWaiting();
              const items = [...waiting, arrival].sort(compareService(now));
              ready = await offerPass(now, items, true, arrival);
            }
            expectedStartMs = ready ? 0 : projectedArrivalStartMs(now, arrival, undefined, hasWorkerPolicy);
          }
          placement = { identityFloorKiB, identityMemoryCapacityFits, expectedStartMs,
            ...(hasWorkerPolicy ? { placementFit: ready ? 'ready' : 'waiting' } : {}) };
        }
        send(socket, { kind: 'sample', ...(projectedWaiters ? { queue: queueSnapshot(projectedWaiters) } : {}), ...placement }, snapshot);
        socket.end(); return;
      }
      if (request.kind === 'check') {
        const valid = Number.isSafeInteger(request.floorKiB) && request.floorKiB > 0 && validCpuRequest(request);
        const available = status(readCpuForOffer());
        const probe = { cpuCost: request.cpuCost, requestedCpuCores: request.requestedCpuCores,
          className: request.className, floorKiB: request.floorKiB };
        if (valid) sizeWaitingItem(probe);
        const minimumFloorKiB = probe.floorOptions?.at(-1).floorKiB ?? probe.floorKiB;
        const memoryFits = minimumFloorKiB <= available.unreservedMemoryKiB;
        const cpuCores = valid ? minimumCpuCores(probe) : 0;
        const capacityFits = valid && memoryCapacityFits(probe);
        let budget;
        const admitted = capacityFits && memoryFits && !uiLoadBlocked(probe) && cpuCores <= available.unreservedCpuCores
          && !(isCommitEntry(probe) && hasCommitEntry() && waiting.some(item => ordinaryCapacityWaiter(item, budget ??= slotResourceBudget())));
        send(socket, { kind: admitted ? 'admitted' : 'refused',
          ...(!admitted ? { reason: !valid ? 'HSTACK_INVALID_ADMISSION'
            : !capacityFits ? 'HSTACK_MEMORY_CAPACITY'
              : cpuCores > totalCpuCores ? 'HSTACK_CPU_CAPACITY'
                : !memoryFits ? 'HSTACK_MEMORY_BUSY' : 'HSTACK_CPU_BUSY' } : {}) }, available);
        socket.end(); return;
      }
      if (request.kind === 'ready' && item?.slot && !item.settled) {
        const protectedOffer = !item.diskParent && protectedTurn(item, Date.now());
        let publicationTurnReleased;
        // Disk may have filled while this request waited on memory, CPU or
        // workspace locks. Only observe here. Reclamation belongs to enqueue.
        // Acknowledge retained clients after the ordinary live READY check.
        const checkHostMemoryFloor = request.recheckHostMemoryFloor === true;
        let disk;
        let hostMemoryFits = true;
        try {
          disk = await observeDiskAtOffer(item, diskIoWait(item) ?? item.slot.writerWait, true);
          if (item.diskParent && !slots.has(item.diskParent.address)) {
            refuse(item, 'HSTACK_ADMISSION_INHERITANCE_REQUIRED');
            await releaseDecision();
            return;
          }
          if (disk.admitted && !item.diskParent) {
            // The grant is already in slots. READY reuses the same pending
            // commitments and reads current host memory without a process walk.
            const host = readHostMemory();
            const { pendingKiB } = slotResourceBudget();
            const roomKiB = hostRoomKiB(host);
            if (!(roomKiB >= pendingKiB)) {
              hostMemoryFits = false;
              item.waitReason = memoryWaitReason('memory-budget', pendingKiB, roomKiB);
            }
          }
        }
        catch (error) {
          recordFailure(error);
          refuse(item, 'HSTACK_ADMISSION_UNAVAILABLE', error.code ?? error.name);
          await releaseDecision();
          return;
        }
        if (!disk.admitted) {
          waitOrRefuseDisk(item, disk);
          await releaseDecision();
          return;
        }
        if (!hostMemoryFits) {
          // The client has a listener and may hold resources for this offer.
          // Return both while preserving the original waiter and its age.
          if (item.noWait) refuse(item, 'HSTACK_MEMORY_BUSY');
          else {
            returnOffer(item);
            item.waitingForMemory = true;
            send(socket, { kind: 'capacity-wait', releasedReservation: true });
          }
          await releaseDecision();
          return;
        }
        hostLoad = readHostLoad();
        if (uiLoadBlocked(item)) {
          item.waitReason = { check: 'cpu-load', load1: hostLoad, limitCores: totalCpuCores };
          if (item.noWait) refuse(item, 'HSTACK_CPU_BUSY');
          else {
            returnOffer(item);
            item.waitingForCpu = true;
            send(socket, { kind: 'capacity-wait', releasedReservation: true });
          }
          await releaseDecision();
          return;
        }
        try {
          await connectSlot(item.slot);
          const claimRepo = item.requiredFocusedSourceRepo ?? (disk.writerWait && item.focusedSourceRepo);
          if (claimRepo && !claimFocusedWorktree(item.diskScratch, claimRepo)) {
            if (item.requiredFocusedSourceRepo) {
              item.waitReason = { check: 'checkout' };
              refuse(item, 'HSTACK_FOCUSED_CHECKOUT_UNAVAILABLE');
            } else waitOrRefuseDisk(item, disk.writerWait);
            await releaseDecision();
            return;
          }
          if (disk.writerWait) {
            yieldDiskWriter(item.slot);
            watchDiskCapacityChanged = true;
          }
          if (item.slot.appSeatUnit) {
            writeFileSync(appSeatAdmissionBinding(item.slot.address), item.slot.appSeatUnit, { flag: 'wx', mode: 0o600 });
          }
          item.slot.reportsPayloadStart = request.reportsPayloadStart === true;
          item.slot.admitted = true;
          publicationTurnReleased = releasePublicationTurns(item.slot);
          item.slot.admittedAt = item.slot.lastSampleAt = Date.now();
          const previousClass = nextServiceClass();
          if (!item.queueFirst && !item.diskParent) {
            if (worktreeFocus(item)) nextTurn = 'aged';
            else if (overdue(item, item.slot.admittedAt)) nextTurn = 'focused';
            else if (nextTurn !== 'aged') nextTurn = undefined;
          }
          refreshStallObservation();
          item.settled = true;
          removeWaiting(item);
          // Publish a changed turn before echoing its watch sequence on the
          // other socket. Either frame may reach the controller first.
          if (previousClass !== nextServiceClass()) publishAdmissionStatus();
          const grantWatch = capacityWatches.get(item.capacityWatchId);
          send(socket, { kind: 'admitted', slotId: item.slot.slotId, admittedAt: item.slot.admittedAt,
            ...(claimRepo ? { focusedSourceClaimed: true } : {}),
            nextServiceClass: nextServiceClass(),
            ...(grantWatch ? { capacityWatchId: grantWatch.id, capacityWatchSequence: grantWatch.sequence } : {}),
            ...(item.compilerMemoryMeasurement ? { hostEmergencyKiB: hostMemoryEmergencyKiB(sample.hostTotalMemoryKiB) } : {}),
            ...(item.diskParent ? { diskParentSlot: item.diskParent.pid, diskParentFloorKiB: item.diskParent.floorKiB } : {}),
            floorKiB: item.slot.floorKiB, cpuCores: item.slot.cpuCores, workers: item.slot.workers,
            ...(checkHostMemoryFloor ? { hostMemoryFloorChecked: true } : {}) });
          const { admittedAt, slotId } = item.slot;
          const grantWrite = appendExecutionProvenance(root, {
            phase: 'admitted', executionId: slotId, timestamp: admittedAt, target: hostname(),
            commandClass: item.className, className: item.className,
            enqueuedAt: item.arrivedAt, admittedAt, waitMs: Math.max(0, admittedAt - item.arrivedAt),
          }).catch(recordFailure);
          pendingGrantWrites.add(grantWrite);
          void grantWrite.then(() => pendingGrantWrites.delete(grantWrite));
          refreshWatchers();
        } catch { refuse(item, 'HSTACK_SLOT_UNAVAILABLE'); await releaseDecision(); return; }
        if (protectedOffer || publicationTurnReleased) await drain();
        return;
      }
      if (request.kind === 'resources-busy' && item?.slot && !item.settled) {
        returnOffer(item);
        item.blocked = true;
        if (item.noWait) refuse(item, 'HSTACK_WORKSPACE_RESOURCE_BUSY');
        // A release may race the client's busy acknowledgement. Its offer's
        // snapshot closes that gap without a timer or retaining partial scopes.
        else if (resourceChanged(item)) {
          item.blocked = false;
          await observe();
        }
        await drain({ memoryObserved: !item.blocked });
        return;
      }
      if (!validCpuRequest(request) || !validDuration(request)
        || request.kind !== 'acquire' || item || !Number.isSafeInteger(request.floorKiB) || request.floorKiB <= 0
        || !validCompilerBudget(request)
        || !validCompilerMeasurement(request)
        || !validQueuePosition(request)
        || (request.queueOrder !== undefined && (!Number.isSafeInteger(request.queueOrder) || request.queueOrder <= 0))
        || (request.publicationScopeId !== undefined && typeof request.publicationScopeId !== 'string')
        || !validHostMemoryFloor(request)
        || (request.minimumFreeBytes !== undefined
          && (!Number.isSafeInteger(request.minimumFreeBytes) || request.minimumFreeBytes < 0))
        || (request.requireDiskFloor === true && (request.minimumFreeBytes === undefined || !request.cacheBaseDir))
        || (request.requiredAdditionalBytes !== undefined
          && (!Number.isSafeInteger(request.requiredAdditionalBytes) || request.requiredAdditionalBytes < 0
            || (request.requiredAdditionalBytes > 0 && !request.cacheBaseDir)))
        || (request.revisionInstall !== undefined && (!request.diskScratch || !request.cacheBaseDir
          || typeof request.revisionInstall?.cacheBaseDir !== 'string' || typeof request.revisionInstall.scratchRoot !== 'string'
          || !Number.isSafeInteger(request.revisionInstall.requiredAdditionalBytes) || request.revisionInstall.requiredAdditionalBytes <= 0))
        || (request.scratchRoot !== undefined && typeof request.scratchRoot !== 'string')
        || (request.diskScratch !== undefined && (typeof request.diskScratch !== 'string' || !isAbsolute(request.diskScratch)))
        || !Number.isSafeInteger(request.pid) || request.pid <= 1 || typeof request.className !== 'string'
        || (request.resourceClass !== undefined && typeof request.resourceClass !== 'string')
        || (request.appSeatUnit !== undefined && (!isAppSeatAdmissionUnit(request.appSeatUnit)
          || (request.resourceClass ?? request.className) !== 'runtime-build' || !(request.requiredAdditionalBytes > 0)))
        || (request.component !== undefined && typeof request.component !== 'string')
        || (request.entry !== undefined && typeof request.entry !== 'string')
        || (request.preparesClass !== undefined && typeof request.preparesClass !== 'string')
        || (request.heldKiB !== undefined && (!Number.isSafeInteger(request.heldKiB) || request.heldKiB < 0))
        || (request.heldCpuCores !== undefined && (!Number.isSafeInteger(request.heldCpuCores) || request.heldCpuCores < 0))
        || (request.projects !== undefined && (!Array.isArray(request.projects)
          || request.projects.some(project => typeof project !== 'string')))
        || (request.outputRoot !== undefined && typeof request.outputRoot !== 'string')
        || typeof request.repoDir !== 'string' || (request.cacheBaseDir !== undefined && typeof request.cacheBaseDir !== 'string')
        || (request.floorOptions !== undefined && (!Array.isArray(request.floorOptions) || request.floorOptions.length === 0
          || request.floorOptions.some(option => !Number.isSafeInteger(option?.floorKiB) || option.floorKiB <= 0
            || !Number.isSafeInteger(option.workers) || option.workers <= 0)))
        || !Array.isArray(request.locks ?? []) || (request.locks ?? []).some(lock => !isWorkspaceBuildResourceRequest(lock))) {
        send(socket, { kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' }); socket.end(); return;
      }
      if (request.capacityWatchId !== undefined && (request.noWait !== true
        || typeof request.capacityWatchId !== 'string')) {
        send(socket, { kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' }); socket.end(); return;
      }
      if (request.capacityWatchId !== undefined && !capacityWatches.get(request.capacityWatchId)?.socket.writable) {
        send(socket, { kind: 'refused', reason: 'HSTACK_CAPACITY_WATCH_STALE', preGrant: true }, {});
        socket.end(); return;
      }
      if (request.capacityHeadId !== undefined && (request.capacityWatchId === undefined
        || typeof request.capacityHeadId !== 'string' || !request.capacityHeadId)) {
        send(socket, { kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' }); socket.end(); return;
      }
      if (request.capacityOfferId !== undefined && (request.capacityWatchId === undefined
        || typeof request.capacityOfferId !== 'string' || !request.capacityOfferId)) {
        send(socket, { kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' }); socket.end(); return;
      }
      const watch = capacityWatches.get(request.capacityWatchId);
      // Reconnecting at the back of a timestamp tie lets two ready heads
      // displace one another forever. Retain the watched phase's FIFO turn.
      const retained = watch?.heads.get(request.capacityHeadId);
      dropCapacityHead(watch, request.capacityHeadId);
      const parentSlot = admittedAncestor(request.pid, request.inheritedDiskSlot);
      if (parentSlot && request.appSeatUnit) {
        send(socket, { kind: 'refused', reason: 'HSTACK_INVALID_ADMISSION' });
        socket.end();
        return;
      }
      const covered = coversRevisionInstall(parentSlot, request);
      if (parentSlot && (!(request.requiredAdditionalBytes > 0) || covered)) {
        send(socket, request.acceptsInheritedGrant === true
          ? { kind: 'admitted', inheritedSlot: parentSlot.pid, floorKiB: parentSlot.floorKiB,
            ...(covered ? { coveredInstallBytes: request.requiredAdditionalBytes } : {}),
            workers: parentSlot.workers ?? parentSlot.cpuCores }
          : { kind: 'refused', reason: 'HSTACK_ADMISSION_INHERITANCE_REQUIRED' });
        socket.end();
        return;
      }
      item = { ...request, socket, queueFirst: request.queueFirst === true, judgment: queueJudgment(request.judgment),
        writeDevices: undefined,
        locks: request.locks ?? [], env: request.env ?? {}, settled: false, waitHold: undefined, requestedFloorKiB: request.floorKiB,
        arrivedAt: request.arrivedAt ?? Date.now(), arrivalOrder: retained?.arrivalOrder ?? ++arrivalOrder,
        capacityHeadReady: retained?.capacityHeadReady,
        ownPriority: headPriorityRank(request),
        preparedPriority: preparedRank(request) };
      if (!parentSlot && (item.resourceClass ?? item.className) === 'runtime-build' && item.requiredAdditionalBytes > 0) {
        item.appSeatUnit ??= readRetainedAppSeatAdmissionUnit(item.pid);
      }
      if (parentSlot) {
        // The parent already owns compute capacity. Reserve just this write
        // window in the same slot ledger. Refuse rather than queue while
        // holding the parent's capacity, since two parents can hold each other up.
        item.diskParent = parentSlot;
        item.noWait = true;
        item.observation = createWorkspaceBuildResourceObservation({ locks: item.locks });
        await reserveInheritedDisk(item);
        return;
      }
      item.headPriority = Math.max(item.ownPriority, item.preparedPriority);
      item.requestedFloorOptions = request.floorOptions?.toSorted((left, right) =>
        right.floorKiB - left.floorKiB || right.workers - left.workers);
      sizeWaitingItem(item);
      if (item.mappedCpuCost !== undefined) {
        const resourceClass = item.resourceClass ?? item.className;
        console.warn(JSON.stringify({ event: 'admission-legacy-cpu-mapped',
          className: Object.hasOwn(HEAVYWEIGHT_COMMAND_RESOURCES, resourceClass) ? resourceClass : 'unknown',
          cpuCost: item.mappedCpuCost, cpuCores: item.workerCeiling }));
      }
      item.identityKey = identityKey(item);
      item.identityDuration = recordedIdentityDuration(item.identityKey);
      // A waiter re-registering after a succession resends the releases it was holding
      // (`held`), so the successor does not admit work ahead of it. Capped by its own
      // minimum floor and cores; it still applies only while the waiter is the head.
      if (item.heldKiB > 0 || item.heldCpuCores > 0) {
        item.headPledge = { item, memoryKiB: Math.min(item.heldKiB ?? 0, item.floorOptions?.at(-1).floorKiB ?? item.floorKiB),
          cpuCores: Math.min(item.heldCpuCores ?? 0, minimumCpuCores(item)) };
      }
      // Observe a busy Home producer before reserving the only writer. Taking
      // its lock here would deadlock the detached server that needs to own it.
      const producer = rotationalDisk && item.appSeatUnit && appSeatProducerLock(item);
      item.observation = createWorkspaceBuildResourceObservation({ locks: producer ? [...item.locks, producer] : item.locks });
      // The existing client carries its first arrival through reconnects.
      // Connection order breaks ties, but cannot replace that original age.
      const next = waiting.findIndex(other => compareService(Date.now())(item, other) < 0);
      waiting.splice(next < 0 ? waiting.length : next, 0, item);
      refreshWatchers();
      let disk;
      try { disk = await admitDisk(item); }
      catch (error) {
        recordFailure(error);
        refuse(item, 'HSTACK_ADMISSION_UNAVAILABLE', error.code ?? error.name);
        refreshWatchers();
        return;
      }
      if (!disk.admitted) { waitOrRefuseDisk(item, disk); refreshWatchers(); return; }
      item.writeDevices = disk.filesystems?.map(({ device }) => device);
      // Existing memory demand already has an observation and the shared
      // recovery loop. Another waiter changes neither physical capacity nor
      // admitted floors, including when many clients reconnect after restart.
      // Disk reclamation is a real resource change and still needs a new read.
      const memoryWaiting = waiting.some(other => other !== item && !other.slot && !other.blocked && other.waitingForMemory !== false);
      const reclaimed = Boolean(disk.reclamation?.length);
      if (reclaimed) await observe();
      await drain({ memoryObserved: reclaimed, newArrival: memoryWaiting ? undefined : item });
    }));
    socket.on('error', () => {});
    socket.once('close', () => {
      controls.delete(socket);
      const subscriber = subscribers.get(socket);
      const watch = capacityWatches.get(subscriber?.id);
      if (watch) capacityWatches.delete(watch.id);
      if (subscribers.delete(socket)) {
        refreshResourceCatchUp();
        publishAdmissionStatus();
      }
      if (watch?.heads.size) enqueue(async () => {
        for (const id of watch.heads.keys()) dropCapacityHead(watch, id);
        await drain();
      });
      if (!item || item.settled) return;
      enqueue(async () => {
        if (item.slot) { removeWaiting(item); await release(item.slot); }
        else { removeWaiting(item); await drain(); }
      });
    });
  }
  return {
    status,
    recordedIdentityFloorKiB,
    async start() {
      if (process.platform !== 'linux') throw new Error('Admission broker requires Linux');
      // The OS's available logical cores are the fixed resource boundary.
      // Read once at startup. Busy cores are observed before offers.
      totalCpuCores = readCpuCapacity();
      // Busy host cores per window of the existing one-second recovery cadence.
      const liveResources = sampleResources === readAdmissionMemorySample;
      readCpuPressure ??= liveResources
        ? createHostCpuObserver({ cores: totalCpuCores, windowMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS }) : () => 0;
      readIoFullPressure ??= liveResources ? () => readLinuxFullPressureAvg10('io') : () => undefined;
      readRotationalDisk ??= liveResources ? hasWorkerRotationalDisk : () => false;
      rotationalDisk = readRotationalDisk();
      if (!Number.isSafeInteger(totalCpuCores) || totalCpuCores <= 0) throw new Error('Invalid CPU capacity');
      mkdirSync(root, { recursive: true, mode: 0o700 });
      const directory = lstatSync(root);
      if (!directory.isDirectory() || directory.uid !== process.getuid() || (directory.mode & 0o777) !== 0o700) {
        throw Object.assign(new Error('Admission root must be a private owned directory'), { code: 'EACCES', path: root });
      }
      await withStartupLock(root, async () => {
        const address = brokerAddress(root);
        if (await socketListening(address)) {
          throw Object.assign(new Error('Admission broker already listening'), { code: 'EADDRINUSE' });
        }
        if (heldOldLockFd === undefined) {
          const path = oldLockPath ?? resolveOldLockPath(root, legacyRoot);
          if (oldLockPath !== undefined) mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
          heldOldLockFd = openSync(path, 'a', 0o600);
          await lockFile(heldOldLockFd, path);
        }
        // At cutover this is the barrier's already-locked open description;
        // never unlock/reacquire it. Late parsed old launchers remain queued
        // on their existing mutex throughout this broker's runtime.
        try {
          if (!lstatSync(address).isSocket()) throw Object.assign(new Error('Admission socket path occupied'), { code: 'EEXIST', path: address });
          unlinkSync(address);
        } catch (error) { if (error.code !== 'ENOENT') throw error; }
        server = createServer(socket => {
          if (started) accept(socket);
          else {
            pendingConnections.add(socket);
            socket.on('error', () => {});
            socket.once('close', () => pendingConnections.delete(socket));
          }
        });
        await new Promise((resolveListening, reject) => { server.once('error', reject); server.listen(address, resolveListening); });
        try {
          for (const entry of readdirSync(root, { withFileTypes: true })) {
            if (!entry.isSocket()) {
              if (entry.isFile() && entry.name.endsWith(APP_SEAT_BINDING_SUFFIX)) {
                const slot = readSlotAddress(root, entry.name.slice(0, -APP_SEAT_BINDING_SUFFIX.length));
                if (slot && !existsSync(slot.address)) unlinkSync(appSeatAdmissionBinding(slot.address));
              }
              continue;
            }
            const slot = readSlotAddress(root, entry.name);
            if (!slot) continue;
            slot.recovered = true;
            if (slot.floorKiB > 0 && !(slot.cpuCores > 0)) {
              // Charge the largest cold class until the retained client identifies
              // itself. Old clients without identity keep this conservative charge.
              slot.cpuCores = Math.min(totalCpuCores, MAX_COLD_CPU_CORES);
              slot.missingCpuCharge = true;
            }
            try {
              await connectSlot(slot);
              if (slot.floorKiB > 0 && slot.recoveringDisk) {
                let unit;
                try { unit = readFileSync(appSeatAdmissionBinding(slot.address), 'utf8'); }
                catch (error) { if (error.code !== 'ENOENT') throw error; }
                slot.appSeatUnit = isAppSeatAdmissionUnit(unit) ? unit : readRetainedAppSeatAdmissionUnit(slot.pid);
              }
              // The socket carries the grant until the scope can be measured.
              slots.set(slot.address, slot);
            }
            catch (error) {
              slot.peer.destroy();
              // Only an absent listener proves its floor is gone. Descriptor,
              // permission and other observation failures cannot erase live work.
              if (!socketGone(error)) throw error;
              try { unlinkSync(slot.address); } catch (unlinkError) { if (unlinkError.code !== 'ENOENT') throw unlinkError; }
              try { unlinkSync(appSeatAdmissionBinding(slot.address)); }
              catch (unlinkError) { if (unlinkError.code !== 'ENOENT') throw unlinkError; }
            }
          }
          await observe();
          cpu = readCpuForOffer();
          // A removed root ends this broker: its state, slots and clients are gone with it.
          // Its own socket's removal is the observable part: inotify reports no removal of
          // a directory that still holds a bound socket, only the unlink of the entries in
          // it (P03-BROKER-W2: test brokers outlived their removed /tmp/ha-* roots). A
          // replaced socket also means clients now reach another broker, so this one ends.
          const ownSocket = lstatSync(address).ino;
          rootWatcher = watch(root, () => {
            let socketIno;
            try { socketIno = lstatSync(address).ino; } catch {}
            if (!existsSync(root) || socketIno !== ownSocket) void this.close();
          });
          rootWatcher.on('error', () => {});
          started = true;
          for (const socket of pendingConnections) if (!socket.destroyed) accept(socket);
          pendingConnections.clear();
        } catch (error) {
          await this.close();
          throw error;
        }
      }, startupLockFd);
      return this;
    },
    async close() {
      if (closing) return;
      closing = true;
      diskScratchScan?.abort.abort();
      rootWatcher?.close();
      clearTimeout(overrunWake);
      clearInterval(stallObservation);
      clearTimeout(resourceCatchUp);
      resourceCatchUp = undefined;
      for (const watcher of watchers.values()) watcher.close();
      watchers.clear();
      for (const socket of controls) socket.destroy();
      for (const socket of pendingConnections) socket.destroy();
      await serial;
      for (const slot of slots.values()) {
        slot.peer?.destroy();
      }
      await new Promise(resolveClosed => server?.listening ? server.close(resolveClosed) : resolveClosed());
      if (heldOldLockFd !== undefined) {
        closeSync(heldOldLockFd);
        heldOldLockFd = undefined;
      }
      // Grant delivery and slot handoff stay independent of disk latency.
      // Finish the final appends before returning the root to its owner.
      await Promise.all(pendingGrantWrites);
    },
  };
}

// A user service survives the launching SSH scope, but logind can stop the
// whole manager at last logout. Report that host condition once per winner.
async function reportBrokerLinger() {
  const uid = process.getuid();
  const value = await execFileAsync('loginctl', ['show-user', String(uid), '-p', 'Linger', '--value'])
    .then(({ stdout }) => stdout.trim(), () => 'unknown');
  if (value !== 'yes') console.warn(JSON.stringify({
    code: 'HSTACK_ADMISSION_BROKER_LINGER', uid, linger: value === 'no' ? 'no' : 'unknown',
    message: 'Admission broker may stop on last logout. Check user lingering on this worker.',
  }));
}

export async function serveAdmissionBroker(broker) {
  let started = false;
  try {
    try { await broker.start(); started = true; }
    catch (error) { if (error.code !== 'EADDRINUSE') throw error; }
    if (process.argv.includes('--notify-ready', 4)) {
      await execFileAsync('systemd-notify', ['--ready']);
    } else process.stdout.write('ready\n');
    if (started) {
      if (process.platform === 'linux') void reportBrokerLinger();
      return true;
    }
  } catch (error) {
    process.stderr.write(`HSTACK_ADMISSION_BROKER_UNAVAILABLE ${JSON.stringify({ code: error.code, path: error.path })}\n`);
    process.exitCode = 76;
  }
  await broker.close();
  return false;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href && process.argv[2] === '--serve') {
  const argument = name => process.argv.slice(4).find(value => value.startsWith(`--${name}=`))?.slice(name.length + 3);
  const descriptor = name => {
    const value = argument(name);
    if (value === undefined) return undefined;
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(Number(value)) || Number(value) < 3) {
      throw new Error('Invalid inherited admission descriptor');
    }
    return Number(value);
  };
  const broker = createAdmissionBroker({ root: process.argv[3], oldLockPath: argument('old-lock-path'),
    oldLockFd: descriptor('old-lock-fd'), startupLockFd: descriptor('startup-lock-fd') });
  await serveAdmissionBroker(broker);
}
