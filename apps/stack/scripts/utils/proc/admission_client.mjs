import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, readFileSync } from 'node:fs';
import { lstat, readFile, realpath, rmdir, stat, writeFile } from 'node:fs/promises';
import { createConnection, createServer } from 'node:net';
import { constants, tmpdir, userInfo } from 'node:os';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { basename, isAbsolute, join, posix, relative, resolve } from 'node:path';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { HOST_MEMORY_EMERGENCY_KIB, isInAdmissionJobsSlice, readLinuxHostAvailableMemoryKiB, readOwnJobScopeMemoryMax, readOwnJobScopeMemoryMeasurement, readProcessJobScopeCpuUsageUsec, readProcessJobScopeOomCount, readProcessJobScopeWorkingSetKiB } from './admission_memory.mjs';
import { expandHome, getCanonicalHomeDirFromEnv } from '../paths/canonical_home.mjs';
import { brokerAddress, HOST_ADMISSION_ROOT } from './admission_socket.mjs';
import { resolveReleasedUserService } from './released_spawn.mjs';
import { exactTestStartStdio, inheritExactTestStart } from '../dev_targets/exact_test_start.mjs';
import { ADMISSION_CPU_WORKER_FLAGS, COMMIT_TYPE_COHERENCE_ADMISSION_CLASS, COMMIT_TYPE_COHERENCE_SCOPED_PROJECT, COMMIT_TYPE_COHERENCE_WORKTREE_SLOTS, FOCUSED_TEST_ADMISSION_CLASSES, HEAVYWEIGHT_COMMAND_RESOURCES, PREPARATION_ADMISSION_CLASSES, SOURCE_RELOAD_ADMISSION_CLASS, SOURCE_WEB_EXPORT_ADMISSION_CLASS, VITEST_HEARTBEAT_RUNNER, focusedCheckoutSeedDiskBytes, isTypeScriptCompilationClass, resolveAdmissionCpuCost, resolveAdmissionDiskClass, resolveHeavyweightMemoryFloorKiB, resolveNodeOldSpaceMiB } from '../dev_targets/command_resources.mjs';

const execFileAsync = promisify(execFile);
const localBrokerPath = fileURLToPath(new URL('./admission_broker.mjs', import.meta.url));
const launcherPath = fileURLToPath(new URL('../../../bin/hstack-exec', import.meta.url));
const exactScopePath = fileURLToPath(new URL('../dev_targets/exact_admission_scope.mjs', import.meta.url));
const exactTreePath = fileURLToPath(new URL('../../../../../scripts/testing/runExactTree.mjs', import.meta.url));
const brokerDisconnected = error => ['ECONNRESET', 'EPIPE', 'ECONNREFUSED', 'ENOENT'].includes(error.code);

function connect(root) {
  return new Promise((resolveConnection, reject) => {
    const socket = createConnection(brokerAddress(root));
    socket.once('error', reject);
    socket.once('connect', () => {
      socket.off('error', reject);
      resolveConnection(socket);
    });
  });
}

class BrokerStartupUnavailable extends Error {
  code = 'HSTACK_ADMISSION_BROKER_STARTUP';
}

async function startBroker(root) {
  const absoluteRoot = resolve(root);
  let brokerPath = localBrokerPath;
  if (absoluteRoot === HOST_ADMISSION_ROOT) {
    // Admission belongs to the OS account, even when a replica has an isolated Home.
    try {
      const home = getCanonicalHomeDirFromEnv({ HOME: userInfo().homedir });
      const binding = join(home, 'admission-broker-v3.mjs');
      const entry = lstatSync(binding, { throwIfNoEntry: false });
      if (entry) {
        if (!entry.isSymbolicLink()) throw new Error('expected a broker symlink');
        brokerPath = await realpath(binding);
      }
    } catch (cause) {
      throw new BrokerStartupUnavailable('host admission broker binding unavailable', { cause });
    }
  }
  const service = resolveReleasedUserService(process.execPath, [brokerPath, '--serve', absoluteRoot, '--notify-ready'], {
    cwd: absoluteRoot,
    unsetEnvironment: ['NODE_TEST_CONTEXT', 'HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT', 'HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB'],
  });
  if (service) {
    try { await execFileAsync('systemd-run', service.args, { env: service.env }); }
    catch (cause) { throw new BrokerStartupUnavailable('host admission broker startup failed', { cause }); }
    return;
  }
  // A node:test runner's child context would keep the detached broker attached to
  // that test run (it never exits, even when its root is removed).
  const { NODE_TEST_CONTEXT, HAPPIER_REMOTE_EXEC_RESERVED_TEMP, ...env } = process.env;
  // A detached successor must not inherit the short-lived attempt's scratch.
  if (HAPPIER_REMOTE_EXEC_RESERVED_TEMP) {
    delete env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
    delete env.TMPDIR;
  }
  await new Promise((ready, reject) => {
    const child = spawn(process.execPath, [brokerPath, '--serve', root], {
      detached: true, stdio: ['ignore', 'pipe', 'ignore'],
      // Admission's payload identity must not turn the persistent host producer
      // into a descendant charged to that payload's resources.
      env: { ...env, HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: '',
        HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB: '' },
    });
    const lines = createInterface({ input: child.stdout });
    child.once('error', reject);
    // A concurrent starter may exit successfully with "ready" still buffered.
    // Only close guarantees stdout has drained. Exit zero alone is not readiness.
    child.once('close', () => reject(new BrokerStartupUnavailable('host admission broker startup failed')));
    lines.once('line', line => {
      if (line !== 'ready') { reject(new BrokerStartupUnavailable('host admission broker readiness unavailable')); return; }
      lines.close();
      child.stdout.destroy();
      child.unref();
      ready();
    });
  });
}

async function assertPrivateAdmissionRoot(root) {
  const state = await lstat(root).catch(() => null);
  if (!state?.isDirectory() || state.uid !== process.getuid?.() || (state.mode & 0o077) !== 0) {
    throw Object.assign(new Error('host admission root is unavailable or not private to this account'), { code: 'EACCES' });
  }
}

function readBrokerSocketIdentity(address) {
  const state = lstatSync(address, { bigint: true, throwIfNoEntry: false });
  return state?.isSocket() ? `${state.dev}:${state.ino}:${state.ctimeNs}` : null;
}

async function waitForBrokerEndpointChange(root, address, snapshot, signal) {
  const observer = createFileChangeObserver([root], {
    isRelevant: (_directory, name) => name == null || String(name) === basename(address),
  });
  try {
    await observer.wait({ snapshot, readSnapshot: () => readBrokerSocketIdentity(address),
      maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal });
  } finally { observer.close(); }
}

export async function connectAdmissionBroker(root, { queuedSignal } = {}) {
  await assertPrivateAdmissionRoot(root);
  const address = brokerAddress(root);
  while (true) {
    queuedSignal?.throwIfAborted();
    try { return await connect(root); }
    catch (error) {
      // A replacement's Unix listen queue can fill as waiters reconnect.
      // It is already listening. Let it drain before retrying the same request.
      if (queuedSignal && error.code === 'EAGAIN') {
        await waitForBrokerEndpointChange(root, address, readBrokerSocketIdentity(address), queuedSignal);
        continue;
      }
      if (!brokerDisconnected(error)) throw error;
      if (!['ECONNREFUSED', 'ENOENT'].includes(error.code)) continue;
    }
    // Cold starts retain their startup verdict. A client already queued keeps
    // its original request while the host's successor becomes reachable.
    const endpoint = queuedSignal ? readBrokerSocketIdentity(address) : null;
    try { await startBroker(root); }
    catch (error) {
      if (!queuedSignal || !(error instanceof BrokerStartupUnavailable)) throw error;
      await waitForBrokerEndpointChange(root, address, endpoint, queuedSignal);
    }
  }
}

const brokerResponseFailure = Symbol('broker response failure');

async function* brokerResponses(socket, request, signal) {
  const lines = createInterface({ input: socket, signal });
  try {
    socket.write(JSON.stringify(request) + '\n');
    for await (const line of lines) yield JSON.parse(line);
  } catch (error) {
    // A lost transport has the same meaning as EOF. Malformed replies and
    // explicit broker refusals remain terminal at their existing consumers.
    if (!brokerDisconnected(error)) {
      error[brokerResponseFailure] = true;
      throw error;
    }
  } finally { lines.close(); }
}

export async function requestAdmissionSample(root, request = { kind: 'sample' }) {
  while (true) {
    const socket = await connectAdmissionBroker(root);
    try {
      for await (const response of brokerResponses(socket, request)) return response;
    } finally { socket.destroy(); }
  }
}

async function hasLiveAdmittedAncestor(root, slotPid) {
  if (!Number.isSafeInteger(slotPid) || slotPid <= 1) return false;
  // This optional check never starts a broker or waits for succession.
  await assertPrivateAdmissionRoot(root);
  const socket = await connect(root);
  try {
    for await (const response of brokerResponses(socket, { kind: 'admitted-ancestor', pid: process.pid, slotPid })) {
      return response.kind === 'admitted-ancestor' && response.admitted === true;
    }
    return false;
  } finally { socket.destroy(); }
}

/** A source build releases its own slot before publishing its prepared graph. */
export async function releaseSourceBuildAdmission(env) {
  const address = env.HAPPIER_HEAVYWEIGHT_ADMISSION_RELEASE_ADDRESS;
  if (!address) return;
  const socket = createConnection(address);
  try {
    for await (const response of brokerResponses(socket, { kind: 'slot-release' })) {
      if (response.kind === 'slot-released') return;
    }
    throw new Error('Source build admission closed before acknowledging its slot release');
  } finally { socket.destroy(); }
}

export async function setCommitAdmissionDiskIdle(env, idle) {
  const address = env.HAPPIER_ADMISSION_DISK_SLOT;
  if (!address) return;
  const response = await requestAdmissionSample(env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT,
    { kind: 'slot-disk-phase', address, idle });
  if (response.kind !== 'admitted') {
    throw new AdmissionRefusal(response.reason, response.cause, { fromBroker: true });
  }
}

export function readAdmissionNextServiceClass(value) {
  return value === 'focused' || value === 'aged' ? value : undefined;
}

/** The broker pushes admission/release and deadline crossings on the existing
 * control transport. Reconnection uses the same succession owner as samples. */
export async function* watchAdmissionSamples(root, { signal, capacity = false, placement = false, onCapacityHeadDrop,
  onCapacityMemoryOffer } = {}) {
  const { basisInstallDiskDemand } = onCapacityMemoryOffer ? await import('../../build/source_revision_install_disk.mjs') : {};
  const address = brokerAddress(root);
  let established = false;
  while (!signal?.aborted) {
    const previousEndpoint = readBrokerSocketIdentity(address);
    const socket = await connectAdmissionBroker(root, { queuedSignal: established ? signal : undefined });
    const endpoint = previousEndpoint ?? readBrokerSocketIdentity(address);
    const abort = () => socket.destroy();
    signal?.addEventListener('abort', abort, { once: true });
    try {
      if (capacity) onCapacityHeadDrop?.(capacityHeadId => {
        if (socket.writable) socket.write(JSON.stringify({ kind: 'drop-capacity-head', capacityHeadId }) + '\n');
      });
      if (capacity) onCapacityMemoryOffer?.((frame, placement) => {
        if (!socket.writable) return false;
        const offer = exactMemoryOffer(frame, placement, basisInstallDiskDemand);
        if (!offer) return false;
        socket.write(JSON.stringify({ ...offer, kind: 'watch-memory' }) + '\n');
        return true;
      });
      for await (const response of brokerResponses(socket, { kind: 'watch', ...(capacity ? { capacity: true } : {}),
        ...(placement ? { placement: true } : {}) }, signal)) {
        if (response.kind === 'sample') {
          if (capacity) established = true;
          yield response;
          continue;
        }
        // A replaced endpoint already has a successor. Discard its predecessor's
        // reply through the same disconnect path as EOF.
        if (endpoint && endpoint !== readBrokerSocketIdentity(address)) break;
        // Earlier brokers can send a retained head's disk wait on the watch.
        // Leave the head attached until this watch delivers its capacity edge.
        if (capacity && response.kind === 'capacity-wait' && response.resource === 'disk') continue;
        if (response.kind === 'refused' && typeof response.reason === 'string' && response.reason) {
          throw new AdmissionRefusal(response.reason, response.cause, { fromBroker: true });
        }
        throw Object.assign(new Error('Unexpected admission watch response'), { code: 'HSTACK_ADMISSION_WATCH_UNAVAILABLE' });
      }
    } finally {
      if (capacity) onCapacityHeadDrop?.(undefined);
      if (capacity) onCapacityMemoryOffer?.(undefined);
      signal?.removeEventListener('abort', abort);
      socket.destroy();
    }
    if (capacity && !signal?.aborted) yield { kind: 'watch-disconnected' };
  }
}

function admissionDiagnosticCode(code) {
  if (typeof code === 'string' && (Object.hasOwn(constants.errno, code)
    || /^(?:(?:HSTACK|HAPPIER|ERR)_[A-Z0-9_]+|PROTECTED_TURN)$/u.test(code))) return code;
}

// Parser messages can quote the frame, and filesystem errors can name private
// inputs. Keep only the client's own source coordinates, never the stack text.
function admissionErrorSummary(error, phase) {
  const site = typeof error.stack === 'string'
    ? error.stack.match(/^\s+at .*[\\/]admission_client\.mjs:(\d+:\d+)\)?$/mu)?.[1] : undefined;
  const context = error[brokerResponseFailure] ? 'broker-response' : phase;
  const code = admissionDiagnosticCode(error.code) ?? (error instanceof Error ? error.constructor.name : 'Error');
  return `(${code}) phase=${context}${site ? ` at admission_client.mjs:${site}` : ''}`;
}

function failure(code, failureId, cause, { refusal, exact, payloadStarted, className } = {}) {
  const reason = admissionDiagnosticCode(code) ?? 'unavailable';
  const label = { HSTACK_MEMORY_BUSY: 'BUSY', HSTACK_CPU_BUSY: 'BUSY', HSTACK_WORKSPACE_RESOURCE_BUSY: 'BUSY',
    HSTACK_HOST_MEMORY_FLOOR: 'BUSY',
    HSTACK_MEMORY_CAPACITY: 'CAPACITY', HSTACK_CPU_CAPACITY: 'CAPACITY', HSTACK_DISK_UNAVAILABLE: 'DISK' }[reason] ?? 'UNAVAILABLE';
  const detail = refusal?.diagnosticCause ?? admissionDiagnosticCode(cause);
  const preGrant = failureId && exact && !payloadStarted && refusal?.preGrant;
  // An armed exact watch is still pending. Its marker already carries the
  // code. Sending a second copy as output wakes the managed submitter.
  if (!preGrant || !refusal.capacityReason || detail) {
    console.error(`[preferred-execution] ${exact ? className : 'heavyweight'} admission refused (${reason}${detail ? `: ${detail}` : ''})`);
  }
  if (preGrant) {
    const { blockingOfferSlotId } = refusal;
    const blocker = blockingOfferSlotId ? `:blocker=${blockingOfferSlotId}` : '';
    const watch = refusal.capacityReason
      ? `:armed=${refusal.capacityReason}:seq=${refusal.capacityWatchSequence}` : '';
    const head = exact && refusal.capacityHeadHeld ? ':head-held' : '';
    console.error(`HSTACK_ADMISSION_PRE_GRANT:${failureId}:${reason}${blocker}${watch}${head}`);
  } else if (failureId && exact && refusal) {
    console.error(`HSTACK_ADMISSION_FAILURE:${failureId}:${reason}`);
  }
  if (failureId && !exact) console.error(`HSTACK_ADMISSION_${label}:${failureId}`);
  return 75;
}

const COMPILER_MEASUREMENT_MEMORY_KIB = Object.freeze({
  [COMMIT_TYPE_COHERENCE_ADMISSION_CLASS]: 56 * 1024 * 1024,
  'compilation-cli': 24 * 1024 * 1024,
});

function compilerMeasurementFloorKiB(className, projects, { measureFullCoherenceMemory, measureCompilerMemory }) {
  if (!measureFullCoherenceMemory && !measureCompilerMemory) return undefined;
  const expectedClass = measureFullCoherenceMemory ? COMMIT_TYPE_COHERENCE_ADMISSION_CLASS : 'compilation-cli';
  if (className !== expectedClass || projects?.includes(COMMIT_TYPE_COHERENCE_SCOPED_PROJECT)) {
    throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT',
      `measurement requires a standalone ${expectedClass} run on a Linux worker`);
  }
  return COMPILER_MEASUREMENT_MEMORY_KIB[expectedClass];
}

function workerCompilerScope(measurementKiB) {
  const scope = readOwnJobScopeMemoryMax();
  if (!scope) {
    throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT', 'worker compiler requires a dedicated user-systemd jobs scope with memory.max');
  }
  if (measurementKiB && scope.bytes < measurementKiB * 1024) {
    throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT',
      `compiler measurement requires a jobs scope that can hold ${measurementKiB} KiB`);
  }
  return scope;
}

async function limitCompilerMeasurement(scope, measurementKiB, { env, signal }) {
  const bytes = measurementKiB * 1024;
  if (scope.bytes > bytes) {
    try {
      const { buildSystemdUserRuntimePropertiesArgs } = await import('../../../../../packages/cli-common/src/service/systemd.ts');
      await execFileAsync('systemctl', buildSystemdUserRuntimePropertiesArgs(scope.unit, [`MemoryMax=${bytes}`]),
        { env, signal });
    } catch {
      signal.throwIfAborted();
      throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT',
        `could not set compiler MemoryMax to ${measurementKiB} KiB`);
    }
  }
  const applied = readOwnJobScopeMemoryMax();
  if (!applied || applied.unit !== scope.unit || applied.bytes !== bytes) {
    throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT', `compiler MemoryMax of ${measurementKiB} KiB was not applied`);
  }
  return applied;
}

class StalledAdmission extends Error {
  code = 'HSTACK_ADMISSION_STALLED';
}

export async function receiveExactLaunch(attemptId, env, signal) {
  signal?.throwIfAborted();
  delete env.HAPPIER_REMOTE_EXEC_RESERVED_TEMP;
  const path = join(env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP, 'exact-launch.sh');
  const input = createInterface({ input: process.stdin, signal });
  try {
    process.stdout.write(`HSTACK_EXACT_REQUEST_TURN:${attemptId}\n`);
    for await (const line of input) {
      // Custody keeps stdin open as the lifeline. The attempt consumes one launch.
      input.close();
      const launch = JSON.parse(line);
      if (typeof launch !== 'string') throw new TypeError('Invalid exact payload');
      await writeFile(path, launch, { mode: 0o600, flag: 'wx', signal });
      return path;
    }
    signal?.throwIfAborted();
  } finally { input.close(); }
}

async function runPayload({ command, args, env, signal, onProgress, ignoreStdin = false, testStart }) {
  const { getForegroundCommandResult, spawnForegroundCommand } = await import('./proc.mjs');
  return await new Promise((resolveResult, reject) => {
    const stdio = exactTestStartStdio([ignoreStdin ? 'ignore' : 'inherit', ...(onProgress ? ['pipe', 'pipe'] : ['inherit', 'inherit'])],
      testStart && 'inherit');
    const child = spawnForegroundCommand(command, args, { env, signal, stdio, ownedProcessGroup: true });
    if (onProgress) {
      for (const [source, destination] of [[child.stdout, process.stdout], [child.stderr, process.stderr]]) {
        destination.on('drain', onProgress);
        source.pipe(destination, { end: false });
        // The pipe writes first. For a blocked write, count progress on drain.
        source.on('data', () => { if (!destination.writableNeedDrain) onProgress(); });
      }
    }
    child.once('error', reject);
    child.once('close', (nativeStatus, nativeSignal) => {
      if (onProgress) {
        process.stdout.off('drain', onProgress);
        process.stderr.off('drain', onProgress);
      }
      const { status, signal: terminalSignal } = getForegroundCommandResult(child, nativeStatus, nativeSignal);
      resolveResult(terminalSignal ? 128 + (constants.signals[terminalSignal] ?? 0) : status ?? 1);
    });
  });
}

export function admissionArrival(env) {
  const carriedArrival = Number(env.HAPPIER_COMMIT_GATE_ARRIVED_AT);
  const now = Date.now();
  return Number.isSafeInteger(carriedArrival) && carriedArrival > 0 ? Math.min(now, carriedArrival) : now;
}

/** The client retains canonical filesystem custody until the payload finishes.
 * Its kernel slot can be released at the end of source compilation. Broker
 * loss only reconnects control, never the payload.
 */
export async function runAdmittedTask({ root, className, floorKiB, machine,
  locks = [], noWait = false, queueFirst = false, requireInherited = false, failureId, repoDir = process.cwd(),
  cpuCost = resolveAdmissionCpuCost(className), projects, component, entry, exactPreparationScope, readJobPeakKiB,
  treeIds = [], selectedFiles = [], commandArgs = process.argv, measureFullCoherenceMemory = false, measureCompilerMemory = false,
  exactAdmission, legacyExactBuildCheckout = false, legacyRevisionInstall, capacityWatchId, capacityHeadId, focusedWorktree,
  compilerTestSuite = false, cacheBaseDir = process.env.HAPPIER_STACK_PM_CACHE_BASE_DIR, requiredAdditionalBytes, scratchRoot, outputRoot, env = process.env, signal,
  settleStalledPayload = false, deferStallSettlement = false, appSeatUnit, handleProcessSignals = true } = {}, action) {
  if (typeof action !== 'function') throw new TypeError('Admission requires a task callback');
  // The explicitly prioritized run carries its priority through its own
  // finite preparation. A nested command of another class queues normally.
  if (env.HAPPIER_DEV_TARGET_EXECUTION === '1') {
    queueFirst ||= env.HAPPIER_SOURCE_RELOAD_QUEUE_FIRST === '1'
      && [SOURCE_RELOAD_ADMISSION_CLASS, 'source-bundle', SOURCE_WEB_EXPORT_ADMISSION_CLASS].includes(className);
    if (queueFirst) env = { ...env, HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST: '1' };
    else if (PREPARATION_ADMISSION_CLASSES.has(className)) {
      queueFirst = env.HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST === '1';
    }
  }
  if (env.HAPPIER_SOURCE_RELOAD_QUEUE_FIRST === 'detached-stack') {
    // The launcher marks this admission only. Preparation and commands
    // spawned by the admitted phase keep their own priority.
    queueFirst ||= className === SOURCE_RELOAD_ADMISSION_CLASS;
    env = { ...env };
    delete env.HAPPIER_SOURCE_RELOAD_QUEUE_FIRST;
  }
  // A run keeps one arrival across every admission it takes: its preparation,
  // its main step and the commands it starts (P03 ruling 2026-12-14). A commit
  // packet's original arrival, a worker dispatch's or this first admission's
  // travels in the environment under the packet's historical name.
  const runArrivedAt = admissionArrival(env);
  env = { ...env, HAPPIER_COMMIT_GATE_ARRIVED_AT: String(runArrivedAt) };
  delete env.HAPPIER_EXACT_FOCUSED_SEED_COUNT;
  // Acquire the selected host-global coherence slot jointly with memory. A queued
  // checkout holds neither resource. A nested API must inherit the same lease.
  const coherence = className === COMMIT_TYPE_COHERENCE_ADMISSION_CLASS
    || (className === 'gate-entry-loads' && env.HAPPIER_COMMIT_GATE_COMPILE === '1');
  const coherenceSlot = env.HAPPIER_COMMIT_COHERENCE_SLOT || '1';
  const slot = Number(coherenceSlot);
  if (coherence && coherenceSlot !== 'any'
    && (!Number.isSafeInteger(slot) || slot < 1 || slot > COMMIT_TYPE_COHERENCE_WORKTREE_SLOTS)) {
    throw Object.assign(new Error('Coherence requires an exact worker pool slot'),
      { code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED' });
  }
  // Slot one retains the incumbent lease path while older worker turns drain.
  const coherencePath = index => resolve(root, index === 1 ? 'commit-type-coherence.lock' : `commit-type-coherence-${index}.lock`);
  const coherenceLocks = !coherence ? [] : coherenceSlot === 'any'
    ? [{ path: coherencePath(1), alternativePaths: Array.from({ length: COMMIT_TYPE_COHERENCE_WORKTREE_SLOTS - 1 },
      (_, index) => coherencePath(index + 2)) }]
    : [{ path: coherencePath(slot) }];
  const resourceClass = coherence ? COMMIT_TYPE_COHERENCE_ADMISSION_CLASS : className;
  const measurementKiB = compilerMeasurementFloorKiB(className, projects, { measureFullCoherenceMemory, measureCompilerMemory });
  if (measurementKiB !== undefined) {
    if (process.platform !== 'linux' || env.HAPPIER_DEV_TARGET_EXECUTION !== '1' || requireInherited
      || env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT || env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN) {
      throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT',
        `measurement requires a standalone ${className} run on a Linux worker`);
    }
    floorKiB = measurementKiB;
  }
  if (resourceClass !== className) {
    floorKiB = Math.max(floorKiB ?? 0, HEAVYWEIGHT_COMMAND_RESOURCES[resourceClass].memoryKiB);
    cpuCost = resolveAdmissionCpuCost(resourceClass);
  }
  locks = [...coherenceLocks, ...locks];
  const cancellation = new AbortController();
  const onExternalAbort = () => cancellation.abort(signal.reason);
  if (signal?.aborted) onExternalAbort();
  else signal?.addEventListener('abort', onExternalAbort, { once: true });
  let resources, slotServer, control, priorityScope;
  const slotConnections = new Set();
  let payload, payloadStarted = false, payloadSettled = false;
  let canSettleStall = settleStalledPayload && !deferStallSettlement;
  const signalPayloadStart = socket => socket.write(deferStallSettlement && canSettleStall
    ? '{"kind":"slot-started","canSettleStall":true}\n' : '{"kind":"slot-started"}\n');
  const beginStallSettlement = settleStalledPayload && deferStallSettlement ? () => {
    canSettleStall = true;
    for (const socket of slotConnections) signalPayloadStart(socket);
  } : undefined;
  const progress = { kind: 'slot-progress', progressPosition: 0 };
  const reportProgress = settleStalledPayload ? () => {
    progress.progressPosition++;
    const frame = JSON.stringify(progress) + '\n';
    for (const socket of slotConnections) socket.write(frame);
  } : undefined;
  const interrupt = name => {
    // A `timeout` around a queued command lands here; its output must not read as a run.
    if (!payloadStarted && !cancellation.signal.aborted) {
      process.stderr.write(`[admission] interrupted by ${name} while queued for admission; the command was not run\n`);
    }
    cancellation.abort();
  };
  // A lifecycle owner can translate process signals into queue cancellation
  // before admission and graceful teardown under the grant afterwards.
  if (handleProcessSignals) {
    for (const name of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.on(name, interrupt);
  }
  const closeSlot = async releasePeer => {
    const server = slotServer;
    slotServer = null;
    for (const socket of slotConnections) if (socket !== releasePeer) socket.destroy();
    if (!server) return;
    const closed = new Promise(done => server.close(done));
    releasePeer?.end('{"kind":"slot-released"}\n');
    await closed;
  };
  const run = (acquiredEnv, onProgress) => Promise.resolve().then(() => {
    payloadStarted = true;
    for (const socket of slotConnections) signalPayloadStart(socket);
    return action(acquiredEnv, cancellation.signal, onProgress, beginStallSettlement);
  });
  const runInherited = async inheritedEnv => {
    const { withWorkspaceBuildResources, assertInheritedWorkspaceBuildResources } = await import('./workspace_build_admission.mjs');
    const env = { ...inheritedEnv };
    delete env.HAPPIER_HEAVYWEIGHT_ADMISSION_RELEASE_ADDRESS;
    delete env.HAPPIER_ADMISSION_PROGRESS_ADDRESS;
    if (coherence || requireInherited) {
      assertInheritedWorkspaceBuildResources({ locks: requireInherited ? locks : coherenceLocks, env });
    }
    return await withWorkspaceBuildResources({ locks, env, signal: cancellation.signal,
      admittedResourceWait: !requireInherited }, acquiredEnv => run(acquiredEnv));
  };
  const modernInherited = env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT === root
    && env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE === machine
    && env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT;
  const legacyIdentity = !env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT && env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN;
  let inherited = modernInherited;
  try {
    if (exactAdmission && (env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT || env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN)) {
      throw new AdmissionRefusal('HSTACK_INVALID_ADMISSION', 'exact offer requires its own reservation');
    }
    // Pre-broker hstack-exec parents retain their admitted envelope. Remove
    // this read-only adapter in D7 or when every host's pre-T cohort is zero,
    // whichever comes first (Coordination 2026-10-30 15:45).
    if (legacyIdentity) {
      await assertPrivateAdmissionRoot(env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT);
      inherited = await new Promise((resolveInherited, reject) => {
        const helper = spawn('/bin/sh', ['-c', '. "$1" && . "$2" && has_legacy_inherited_admission',
          'legacy-inherited-admission', fileURLToPath(new URL('./native_process_identity.sh', import.meta.url)),
          fileURLToPath(new URL('./native_admission_client.sh', import.meta.url))],
        { env, signal: cancellation.signal, stdio: 'ignore' });
        helper.once('error', reject);
        helper.once('close', status => resolveInherited(status === 0));
      });
      if (!inherited) {
        throw Object.assign(new Error('producer requires authenticated inherited native admission'),
          { code: 'HSTACK_ADMISSION_INHERITANCE_REQUIRED' });
      }
    }
    if (legacyIdentity && inherited && requiredAdditionalBytes > 0) {
      throw new AdmissionRefusal('HSTACK_DISK_UNAVAILABLE', 'legacy inherited admission cannot reserve this write window');
    }
    if (inherited && !requiredAdditionalBytes) {
      // A compiler leaf is a phase of the admitted workload. Its standalone
      // class does not replace the parent's reservation or require admission
      // again (for example, a UI typecheck's declaration/compiler phases).
      return await runInherited(env);
    }
    // Live nested reservations need a value-free discriminator here:
    // args and cgroups cannot show which inherited field was lost.
    // Exact offers always require their own reservation and cannot inherit.
    if (!exactAdmission && !inherited) process.stderr.write(`[admission] inheritance unavailable: ROOT=${!env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT ? 'absent' : env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT === root ? 'matched' : 'mismatched'} MACHINE=${!env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE ? 'absent' : env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE === machine ? 'matched' : 'mismatched'} SLOT=${env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT ? 'present' : 'absent'}\n`);
    if (requireInherited && !inherited) {
      throw Object.assign(new Error('producer requires inherited native admission'),
        { code: 'HSTACK_ADMISSION_INHERITANCE_REQUIRED' });
    }
    // A caller retaining publication custody must settle immediately, never
    // retain its lease while joining the host capacity queue.
    if (env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD || env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES) {
      const { hasInheritedPackageBuildCustody } = await import('./workspace_build_admission.mjs');
      noWait ||= await hasInheritedPackageBuildCustody(env);
    }
    // Reuse the first arrival when this same waiter reconnects after broker loss.
    // Resolve policy from the current catalog, rather than a retained broker's
    // older module. The broker alone owns host capacity and reservations.
    const durationClass = env.HAPPIER_ADMISSION_DURATION_CLASS;
    const p99DurationMs = Number(env.HAPPIER_ADMISSION_DURATION_P99_MS);
    let admittedDuration;
    const judgment = exactAdmission?.judgment ?? await admissionJudgment({ repoDir, component, commandArgs, selectedFiles, treeIds, projects,
      env, signal: cancellation.signal });
    const arrivedAt = runArrivedAt;
    const ownsScope = !env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT && !env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN;
    const ownsWorkerScope = ownsScope && process.platform === 'linux' && env.HAPPIER_DEV_TARGET_EXECUTION === '1';
    const dispatchScope = ownsWorkerScope && isTypeScriptCompilationClass(resourceClass)
      ? workerCompilerScope(measurementKiB) : null;
    const diskFloor = admissionDiskFloor(env);
    const commandScratch = env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP;
    const effectiveScratch = env.P03_COMMIT_TREE_WORK_DIR || env.TMPDIR;
    // A caller naming a separate staging root can write outside command
    // scratch. Its reservation must not be credited for the parent's scratch.
    const exactCheckout = exactAdmission || legacyRevisionInstall;
    const diskScratch = !scratchRoot && commandScratch && (exactCheckout || effectiveScratch === commandScratch)
      ? commandScratch : undefined;
    const seedCount = exactAdmission?.seedFocusedCheckoutCount;
    const seedBytes = seedCount === undefined ? undefined : focusedCheckoutSeedDiskBytes(seedCount);
    let seedDevice;
    if (seedCount !== undefined) {
      if (!seedBytes || !diskScratch || !cacheBaseDir) {
        throw new AdmissionRefusal('HSTACK_DISK_UNAVAILABLE', 'checkout seed batch requires measurable command scratch');
      }
      seedDevice = String((await stat(diskScratch)).dev);
      requiredAdditionalBytes = Math.max(requiredAdditionalBytes ?? 0, seedBytes);
    }
    const requireDiskFloor = resourceClass === 'gate-entry-loads' && env.HAPPIER_GIT_WORKER_REQUIRE_DISK_FLOOR === '1';
    // Keep the legacy validation shape on the wire until the retained broker
    // has succeeded. The new broker uses resourceClass for the gate footprint.
    // Exact builds write a checkout before the payload. Reserve its space
    // through cold dependency preparation while retaining the build's compute class.
    const diskClass = resourceClass === 'gate-entry-loads' || legacyExactBuildCheckout
      ? 'validation' : resolveAdmissionDiskClass(className);
    let revisionInstall;
    let paired = false;
    if (exactCheckout && diskScratch && cacheBaseDir && seedCount === undefined) {
      const { basisInstallDiskDemand, estimateBasisInstallDisk } = await import('../../build/source_revision_install_disk.mjs');
      // Keep the ABI-selected identity through READY. Only the broker observes
      // whether this installation is still published alongside the checkout.
      revisionInstall = exactAdmission?.requiredFocusedSourceRepo || exactAdmission?.focusedSourceRepo
        ? basisInstallDiskDemand(exactAdmission.revisionInstall, env)
        : await estimateBasisInstallDisk(exactAdmission?.revisionInstall ?? legacyRevisionInstall, env);
      if (exactAdmission?.requiredFocusedSourceRepo && revisionInstall) revisionInstall.requirePublished = true;
      paired = exactAdmission?.pairedJudgmentTreeId !== undefined && revisionInstall === undefined;
    }
    if (exactAdmission?.requiredFocusedSourceRepo && !revisionInstall) {
      throw new AdmissionRefusal('HSTACK_REVISION_INSTALL_UNAVAILABLE', undefined, { preGrant: true });
    }
    const request = { kind: 'acquire', className: diskClass, resourceClass, floorKiB,
      ...(compilerTestSuite === true ? { compilerTestSuite: true } : {}),
      ...(revisionInstall ? { revisionInstall } : {}),
      ...(exactAdmission?.requiredFocusedSourceRepo
        ? { requiredFocusedSourceRepo: expandHome(`~/${exactAdmission.requiredFocusedSourceRepo}`, env) } : {}),
      ...(exactAdmission?.focusedSourceRepo ? { focusedSourceRepo: expandHome(`~/${exactAdmission.focusedSourceRepo}`, env) } : {}),
      ...(focusedWorktree === true ? { focusedWorktree: true } : {}),
      ...(exactAdmission && capacityWatchId ? { capacityWatchId, ...(capacityHeadId ? { capacityHeadId } : {}),
        ...(exactAdmission.capacityOfferId ? { capacityOfferId: exactAdmission.capacityOfferId } : {}) } : {}),
      ...(measurementKiB ? { compilerMemoryMeasurement: true } : dispatchScope ? {
        compilerBudget: { reserveKiB: 0, scopeLimitKiB: Number.isFinite(dispatchScope.bytes) ? Math.floor(dispatchScope.bytes / 1024) : undefined },
      } : {}),
      ...(queueFirst ? { queueFirst: true } : {}),
      ...(durationClass && Number.isFinite(p99DurationMs) && p99DurationMs > 0 ? { durationClass, p99DurationMs } : {}),
      cpuCost,
      ...(diskFloor !== undefined ? { minimumFreeBytes: diskFloor } : {}),
      ...(requiredAdditionalBytes !== undefined ? { requiredAdditionalBytes } : {}),
      ...(diskScratch ? { diskScratch } : {}),
      ...(outputRoot ? { outputRoot } : {}),
      ...(requireDiskFloor ? { requireDiskFloor, scratchRoot: resolve(env.P03_COMMIT_TREE_WORK_DIR || env.TMPDIR || tmpdir()) }
        : scratchRoot ? { scratchRoot } : {}),
      ...(modernInherited && requiredAdditionalBytes > 0 ? { inheritedDiskSlot: Number(modernInherited) } : {}),
      ...(appSeatUnit ? { appSeatUnit } : {}),
      pid: process.pid, arrivedAt,
      repoDir, cacheBaseDir, noWait, locks, projects, acceptsInheritedGrant: true,
      judgment: paired ? { ...judgment, treeIds: [...judgment.treeIds, exactAdmission.pairedJudgmentTreeId] } : judgment,
      ...(typeof entry === 'string' && typeof component === 'string' ? { component, entry, exactPreparationScope } : {}),
      // The routed run this preparation step belongs to; the broker ranks a preparation class by it.
      ...(env.HAPPIER_ADMISSION_PREPARES_CLASS ? { preparesClass: env.HAPPIER_ADMISSION_PREPARES_CLASS } : {}) };
    if (locks.length) {
      const { createWorkspaceBuildResourcePriorityScope } = await import('./workspace_build_admission.mjs');
      priorityScope = createWorkspaceBuildResourcePriorityScope({ locks, env, signal: cancellation.signal });
      request.publicationScopeId = priorityScope.id;
    }
    let selectedFloorKiB = floorKiB;
    let selectedWorkers;
    let selectedCpuCores;
    let releaseAddress;
    let diskSlotAddress;
    const address = brokerAddress(root);
    let unansweredEndpoint;
    let lastQueueNotice;
    let wasQueued = false;
    while (!cancellation.signal.aborted) {
      const socketIdentity = readBrokerSocketIdentity(address);
      let answered = false;
      let readySent = false;
      control = await connectAdmissionBroker(root, { queuedSignal: wasQueued ? cancellation.signal : undefined });
      cancellation.signal.throwIfAborted();
      const onAbort = () => control.destroy();
      cancellation.signal.addEventListener('abort', onAbort, { once: true });
      try {
        for await (const response of brokerResponses(control, request, cancellation.signal)) {
          answered = true;
          if (response.kind === 'refused') {
            throw new AdmissionRefusal(response.reason, response.cause, {
              fromBroker: true,
              preGrant: noWait && response.preGrant === true,
              blockingOfferSlotId: response.blockingOfferSlotId,
              capacityWatchArmed: response.capacityWatchArmed,
              capacityReason: response.capacityReason,
              capacityWatchSequence: response.capacityWatchSequence,
              capacityHeadHeld: response.capacityHeadHeld,
            });
          }
          if (exactAdmission && (response.kind === 'queued' || response.kind === 'capacity-wait'
            || (response.kind === 'admitted' && (response.inheritedSlot !== undefined
              || !readySent || typeof response.slotId !== 'string' || !response.slotId
              || !Number.isSafeInteger(response.admittedAt))))) {
            throw new AdmissionRefusal('HSTACK_ADMISSION_OUTCOME_UNKNOWN', 'broker did not return a matching exact offer verdict');
          }
          if (response.kind === 'queued') {
            wasQueued = true;
            // Keep the first broker's order for waiters sharing an arrival millisecond.
            if (Number.isSafeInteger(response.queueOrder) && response.queueOrder > 0) request.queueOrder ??= response.queueOrder;
            const { queuePosition, waitCheck, publicationHolders } = response;
            const notice = JSON.stringify([queuePosition, waitCheck, publicationHolders]);
            if (notice !== lastQueueNotice) {
              lastQueueNotice = notice;
              const position = queuePosition == null ? '' : `, position=${queuePosition}, ahead=${response.countAhead}`;
              const reason = waitCheck ? `, waitCheck=${waitCheck}` : '';
              const holders = publicationHolders?.map(({ pid, unit }) => `, holderPid=${pid}, holderUnit=${unit ?? 'unknown'}`).join('') ?? '';
              const estimate = Number.isFinite(response.expectedStartMs) && response.expectedStartMs >= 0
                ? `${Math.ceil(response.expectedStartMs / 1000)}s` : 'unknown';
              console.error(`[preferred-execution] waiting for admission (class=${className}, floorKiB=${response.floorKiB ?? floorKiB}${position}${reason}${holders}, waiting=${response.waitingCount}, estimated start in=${estimate})`);
            }
          }
          if (response.kind === 'capacity-wait') {
            if (response.releasedReservation === true) {
              await closeSlot();
              await resources?.release?.();
              resources = null;
            }
            if (response.releasedReservation === true || response.resource === 'disk') {
              console.error(`[preferred-execution] waiting for host ${response.resource === 'disk' ? 'disk' : 'memory'} before payload launch`);
            }
            priorityScope?.suspend();
          }
          // The releases this waiter holds as the overdue head; resent if the broker is succeeded.
          if (response.kind === 'held') Object.assign(request, { heldKiB: response.memoryKiB, heldCpuCores: response.cpuCores });
          if (response.kind === 'reserved') {
            if (requiredAdditionalBytes > 0 && !response.diskReservations?.length) {
              throw new AdmissionRefusal('HSTACK_DISK_UNAVAILABLE', 'broker did not reserve the requested disk');
            }
            if (seedBytes && !response.diskReservations.some(reservation => reservation.device === seedDevice
              && Number.isSafeInteger(reservation.bytes) && reservation.bytes >= seedBytes)) {
              throw new AdmissionRefusal('HSTACK_DISK_UNAVAILABLE', 'broker did not reserve enough checkout seed space');
            }
            if (response.backfill) {
              console.error(`[preferred-execution] admitted as a backfill (class=${className}, floorKiB=${response.floorKiB}, borrowedKiB=${response.backfill.borrowedKiB}, headStartInMs=${response.backfill.headStartInMs})`);
            }
            selectedFloorKiB = response.floorKiB;
            const managedCompilerBudget = request.compilerBudget && response.compilerBudget === true;
            if (measurementKiB && (selectedFloorKiB !== measurementKiB
              || (measureCompilerMemory && response.compilerMemoryMeasurement !== true))) {
              throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT',
                `broker must reserve ${measurementKiB} KiB for the compiler measurement`);
            }
            if (appSeatUnit && response.appSeatUnit !== appSeatUnit) {
              throw new AdmissionRefusal('HSTACK_ADMISSION_INHERITANCE_REQUIRED', 'broker did not bind the App Seat startup grant');
            }
            selectedWorkers = response.workers;
            if (className === SOURCE_WEB_EXPORT_ADMISSION_CLASS && response.diskParentSlot === undefined
              && (!Number.isSafeInteger(selectedWorkers) || selectedWorkers < 1 || selectedWorkers !== response.cpuCores)) {
              throw new Error('Source web export admission requires matching worker and CPU grants');
            }
            // Retained pre-CPU brokers cannot enforce CPU capacity. Keep their
            // payload defaults at the existing minimum worker unit rather than
            // restoring unrestricted tool fan-out while succession is pending.
            selectedCpuCores = response.cpuCores ?? 1;
            if (locks.length === 0) resources = { acquired: true, env };
            else {
              const { tryWorkspaceBuildResources } = await import('./workspace_build_admission.mjs');
              const { publicationPreferences, excludedPublicationPaths } = response;
              const publicationOffer = publicationPreferences || excludedPublicationPaths ? {
                preferences: new Map(publicationPreferences), excludedPaths: new Set(excludedPublicationPaths),
              } : undefined;
              resources = await tryWorkspaceBuildResources({ locks, env, signal: cancellation.signal,
                priorityScope, publicationOffer });
            }
            if (!resources.acquired) {
              control.write(JSON.stringify({ kind: 'resources-busy' }) + '\n');
              continue;
            }
            releaseAddress = className === 'source-bundle' ? response.slotAddress : undefined;
            diskSlotAddress = response.diskPhase === true ? response.slotAddress : undefined;
            slotServer = createServer(socket => {
              slotConnections.add(socket);
              socket.once('close', () => slotConnections.delete(socket));
              socket.on('error', () => socket.destroy());
              if (payloadStarted) signalPayloadStart(socket);
              if (admittedDuration) socket.write(JSON.stringify(admittedDuration) + '\n');
              if (response.diskReservations) socket.write(JSON.stringify({
                kind: 'slot-disk-reservations', reservations: response.diskReservations,
                ...(diskScratch || scratchRoot || outputRoot ? { request: { repoDir, cacheBaseDir, className: diskClass, resourceClass, diskScratch, outputRoot,
                  minimumFreeBytes: request.minimumFreeBytes, scratchRoot: request.scratchRoot, revisionInstall,
                  ...(seedBytes ? { requiredAdditionalBytes } : {}) } } : {}),
              }) + '\n');
              if (settleStalledPayload || releaseAddress) {
                const lines = createInterface({ input: socket });
                lines.on('error', () => socket.destroy());
                lines.on('line', line => {
                  let decision;
                  try { decision = JSON.parse(line); } catch { return; }
                  if (decision?.kind === 'slot-progress' && decision.testBodyStarted === true && reportProgress
                    && !progress.testBodyStarted && payload && !payloadSettled) {
                    progress.testBodyStarted = true;
                    reportProgress();
                    return;
                  }
                  if (decision?.kind === 'slot-release' && releaseAddress && payload && !payloadSettled) {
                    releaseAddress = undefined;
                    // The bundle has finished; its producer serves on. The broker records
                    // this as a finished run so its peak sizes the next bundle.
                    const completed = JSON.stringify({ kind: 'slot-completed', status: 0 }) + '\n';
                    void Promise.all([...slotConnections].filter(peer => peer !== socket)
                      .map(peer => new Promise(done => peer.write(completed, () => done())))).then(() => closeSlot(socket));
                    return;
                  }
                  if (decision?.kind !== 'slot-stalled' || decision.slotId !== admittedDuration?.slotId
                    || !canSettleStall || !payload || payloadSettled || cancellation.signal.aborted
                    || !Number.isSafeInteger(decision.idleForMs)
                    || (decision.learnedMaxMs !== null && !Number.isSafeInteger(decision.learnedMaxMs))) return;
                  // Progress may resume before an earlier verdict reaches this socket.
                  if (process.stdout.writableNeedDrain || process.stderr.writableNeedDrain
                    || (decision.progressPosition !== undefined && decision.progressPosition !== progress.progressPosition)) return;
                  const operation = resourceClass === 'gate-entry-loads' ? 'entry-loads' : 'Vitest';
                  const error = new StalledAdmission(
                    `no ${operation} progress for ${decision.idleForMs}ms (learned class maximum ${decision.learnedMaxMs}ms)`);
                  console.error(`[preferred-execution] ${error.code}: ${error.message}`);
                  cancellation.abort(error);
                });
              }
              // A successor can use this identity's local duration and peak history.
              if (request.entry !== undefined || request.resourceClass !== undefined || measurementKiB || managedCompilerBudget) socket.write(JSON.stringify({ kind: 'slot-identity', className: request.className,
                resourceClass: request.resourceClass, projects: request.projects, component: request.component, entry: request.entry,
                exactPreparationScope: request.exactPreparationScope,
                ...(request.compilerTestSuite ? { compilerTestSuite: true } : {}),
                ...(settleStalledPayload && !deferStallSettlement ? { canSettleStall: true } : {}),
                ...(measurementKiB ? { compilerMemoryMeasurement: true } : {}),
                ...(managedCompilerBudget ? { compilerBudget: true } : {}),
                judgment: request.judgment, repoDir: request.repoDir }) + '\n');
              if (progress.progressPosition) socket.write(JSON.stringify(progress) + '\n');
            });
            await new Promise((ready, reject) => {
              slotServer.once('error', reject);
              slotServer.listen(response.slotAddress, ready);
            });
            readySent = true;
            control.write(JSON.stringify({ kind: 'ready', reportsPayloadStart: true }) + '\n');
          }
          // A retained broker can grant compute without recognizing the required checkout.
          if (response.kind === 'admitted' && request.requiredFocusedSourceRepo && response.focusedSourceClaimed !== true) {
            throw new AdmissionRefusal('HSTACK_FOCUSED_CHECKOUT_UNAVAILABLE', undefined, { preGrant: true });
          }
          if (response.kind === 'admitted' && response.inheritedSlot !== undefined) {
            if (requiredAdditionalBytes > 0 && (className !== 'dependency-install' || response.coveredInstallBytes !== requiredAdditionalBytes)) {
              throw new AdmissionRefusal('HSTACK_DISK_UNAVAILABLE', 'broker inherited compute capacity without reserving the requested disk');
            }
            if (measurementKiB) {
              throw new AdmissionRefusal('HSTACK_COMPILER_MEMORY_LIMIT', 'compiler measurement requires its own reservation');
            }
            priorityScope?.dispose();
            priorityScope = null;
            const inheritedEnv = { ...env, HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: root,
              HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: machine,
              HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: String(response.inheritedSlot),
              HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB: String(response.floorKiB),
              HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: '0' };
            delete inheritedEnv.HAPPIER_ADMISSION_DURATION_CLASS;
            delete inheritedEnv.HAPPIER_ADMISSION_DURATION_P99_MS;
            applyWorkerLimit(inheritedEnv, response.workers, className, { explicitVitestArg: hasExplicitVitestWorkerFlag(commandArgs) });
            return await runInherited(inheritedEnv);
          }
          if (response.kind === 'admitted' && !payload) {
            if (response.slotId && response.admittedAt !== undefined) {
              if (exactAdmission && failureId) {
                const { capacityWatchSequence } = response;
                const nextServiceClass = readAdmissionNextServiceClass(response.nextServiceClass);
                const watch = capacityWatchId && response.capacityWatchId === capacityWatchId
                  && Number.isSafeInteger(capacityWatchSequence) && capacityWatchSequence >= 0
                  ? `:seq=${capacityWatchSequence}${nextServiceClass ? `:next=${nextServiceClass}` : ''}` : '';
                console.error(`HSTACK_ADMISSION_GRANT:${failureId}:${response.slotId}:${response.admittedAt}${paired ? ':pair' : ''}${watch}`);
              }
              admittedDuration = { kind: 'slot-duration', slotId: response.slotId, admittedAt: response.admittedAt,
                className: request.className, durationClass: request.durationClass, p99DurationMs: request.p99DurationMs };
            }
            // The run's duration describes this request only; nested producers use their own history.
            const payloadEnv = { ...resources.env };
            delete payloadEnv.HAPPIER_ADMISSION_DURATION_CLASS;
            delete payloadEnv.HAPPIER_ADMISSION_DURATION_P99_MS;
            const acquiredEnv = { ...payloadEnv, HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT: root,
              HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE: machine,
              HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT: String(response.diskParentSlot ?? process.pid),
              HAPPIER_HEAVYWEIGHT_ADMISSION_FLOOR_KIB: String(response.diskParentFloorKiB ?? selectedFloorKiB),
              HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED: '0' };
            delete acquiredEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_RELEASE_ADDRESS;
            if (releaseAddress) acquiredEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_RELEASE_ADDRESS = releaseAddress;
            if (reportProgress && FOCUSED_TEST_ADMISSION_CLASSES.includes(resourceClass)) {
              acquiredEnv.HAPPIER_ADMISSION_PROGRESS_ADDRESS = slotServer.address();
            } else delete acquiredEnv.HAPPIER_ADMISSION_PROGRESS_ADDRESS;
            // A nested UI shard runner reports the disk phase its producer handed over.
            const handedWriter = payloadEnv.HAPPIER_VITEST_YIELD_AFTER_SETUP ? payloadEnv.HAPPIER_ADMISSION_DISK_SLOT : undefined;
            delete acquiredEnv.HAPPIER_ADMISSION_DISK_SLOT;
            delete acquiredEnv.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED;
            if (response.focusedSourceClaimed === true) acquiredEnv.HAPPIER_EXACT_FOCUSED_SOURCE_CLAIMED = revisionInstall.identity;
            if (seedBytes) acquiredEnv.HAPPIER_EXACT_FOCUSED_SEED_COUNT = String(seedCount);
            if (diskSlotAddress ?? handedWriter) acquiredEnv.HAPPIER_ADMISSION_DISK_SLOT = diskSlotAddress ?? handedWriter;
            const workers = selectedWorkers ?? selectedCpuCores;
            if (workers !== undefined && (response.diskParentSlot === undefined || (!modernInherited && selectedWorkers > 0))) {
              applyWorkerLimit(acquiredEnv, workers, className,
                { explicitVitestArg: exactAdmission?.explicitVitestArg ?? hasExplicitVitestWorkerFlag(commandArgs) });
            }
            // Include the terminal scope observation before the lifetime socket
            // closes. The broker combines it with its in-flight observations.
            const report = line => Promise.all([...slotConnections].map(socket =>
              new Promise(done => socket.write(JSON.stringify(line) + '\n', () => done()))));
            // A reservation prices admission. Only a deliberate measurement constrains the payload.
            const compilerScope = measurementKiB
              ? await limitCompilerMeasurement(workerCompilerScope(measurementKiB), measurementKiB, { env: acquiredEnv, signal: cancellation.signal })
              : dispatchScope;
            if (ownsWorkerScope) {
              const jobScope = compilerScope ?? readOwnJobScopeMemoryMax();
              // Size the heap only under a real cgroup ceiling; a class envelope alone is a reservation.
              const heapMiB = Number.isFinite(jobScope?.bytes) && resolveNodeOldSpaceMiB(resourceClass, jobScope.bytes);
              if (heapMiB > 0) {
                // The final singleton NODE_OPTIONS value wins, including over
                // an inherited heap flag. Keep other caller options intact.
                acquiredEnv.NODE_OPTIONS = [acquiredEnv.NODE_OPTIONS, `--max-old-space-size=${heapMiB}`].filter(Boolean).join(' ');
              }
            }
            const initialOomCount = compilerScope ? readProcessJobScopeOomCount() : null;
            const initialCpuUsec = ownsScope && request.entry !== undefined ? readProcessJobScopeCpuUsageUsec() : null;
            const startedAt = performance.now();
            payload = run(acquiredEnv, reportProgress).then(async result => {
              payloadSettled = true;
              if (cancellation.signal.reason instanceof StalledAdmission) throw cancellation.signal.reason;
              if (initialOomCount !== null && readProcessJobScopeOomCount() > initialOomCount) {
                console.error(`[preferred-execution] HSTACK_COMPILER_MEMORY_LIMIT: ${compilerScope.unit} reported an OOM kill`);
                result = 137;
              }
              if (measurementKiB) {
                const event = measureFullCoherenceMemory ? 'HSTACK_COHERENCE_MEMORY_MEASUREMENT' : 'HSTACK_COMPILER_MEMORY_MEASUREMENT';
                console.error(event + ' ' + JSON.stringify({
                  unit: compilerScope.unit, capBytes: compilerScope.bytes, reservedKiB: selectedFloorKiB,
                  hostRequiredKiB: (response.hostEmergencyKiB ?? HOST_MEMORY_EMERGENCY_KIB) + selectedFloorKiB, treeIds, status: result, ...readOwnJobScopeMemoryMeasurement(),
                }));
              }
              if (result === 134 && isTypeScriptCompilationClass(className)) {
                console.error('[preferred-execution] compiler not run to completion (exit 134); no typecheck verdict');
              }
              if (result === 0) {
                // Time only the payload so queue waits and prior scope activity
                // do not understate or inflate the successful run's usage.
                const elapsedMs = performance.now() - startedAt;
                const finalCpuUsec = initialCpuUsec === null ? null : readProcessJobScopeCpuUsageUsec();
                const cpuMilliCores = finalCpuUsec > initialCpuUsec && elapsedMs > 0
                  ? Math.ceil((finalCpuUsec - initialCpuUsec) / elapsedMs) : undefined;
                await report({ kind: 'slot-completed', status: 0,
                  ...(Number.isSafeInteger(cpuMilliCores) ? { cpuMilliCores } : {}) });
              } else if (Number.isSafeInteger(result) && !cancellation.signal.aborted) {
                await report({ kind: 'slot-completed', status: result });
              }
              return result;
            }).finally(async () => {
              payloadSettled = true;
              // Only the outermost admission owns its jobs scope. A client nested in
              // another admitted payload shares that scope with its parent.
              if (!ownsScope || response.diskParentSlot !== undefined) return;
              const peakKiB = await (readJobPeakKiB ?? readProcessJobScopeWorkingSetKiB)();
              if (!Number.isSafeInteger(peakKiB) || peakKiB <= 0) return;
              await report({ kind: 'slot-working-set', peakKiB, className: request.className,
                resourceClass: request.resourceClass, projects: request.projects, component: request.component,
                entry: request.entry, exactPreparationScope: request.exactPreparationScope });
            });
            payload.then(() => control?.destroy(), () => control?.destroy());
          }
          if (payload) return await payload;
        }
      } finally {
        cancellation.signal.removeEventListener('abort', onAbort);
        control.destroy();
        if (!payload) {
          await resources?.release?.();
          resources = null;
          await closeSlot();
        }
      }
      if (exactAdmission && !cancellation.signal.aborted) {
        throw new AdmissionRefusal('HSTACK_ADMISSION_OUTCOME_UNKNOWN', 'broker disconnected without a terminal admission verdict');
      }
      // A single lost connection can replay on the same broker. An endpoint
      // that repeatedly disconnects before it answers waits for replacement
      // or the existing catch-up (a crashed broker can leave its inode behind).
      if (!answered && socketIdentity && socketIdentity === unansweredEndpoint) {
        await waitForBrokerEndpointChange(root, address, socketIdentity, cancellation.signal);
      }
      unansweredEndpoint = answered ? undefined : socketIdentity;
    }
    cancellation.signal.throwIfAborted();
  } finally {
    signal?.removeEventListener('abort', onExternalAbort);
    control?.destroy();
    await closeSlot();
    await resources?.release?.();
    priorityScope?.dispose();
    if (handleProcessSignals) {
      for (const name of ['SIGHUP', 'SIGINT', 'SIGTERM']) process.off(name, interrupt);
    }
  }
}

class AdmissionRefusal extends Error {
  constructor(reason, cause, { preGrant = false, blockingOfferSlotId, capacityWatchArmed, capacityReason, capacityWatchSequence,
    capacityHeadHeld, fromBroker = false } = {}) {
    super(cause ?? 'Host admission refused the task');
    this.code = reason;
    this.cause = cause;
    // The disk budget's public refusal carries the required byte count.
    // Other broker failures can contain backend messages instead of codes.
    this.diagnosticCause = fromBroker && reason !== 'HSTACK_DISK_UNAVAILABLE' ? admissionDiagnosticCode(cause) : cause;
    this.preGrant = preGrant;
    this.blockingOfferSlotId = preGrant && typeof blockingOfferSlotId === 'string'
      && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u.test(blockingOfferSlotId) ? blockingOfferSlotId : undefined;
    this.capacityReason = preGrant && capacityWatchArmed === true && typeof capacityReason === 'string'
      && /^[a-z]+$/u.test(capacityReason) && Number.isSafeInteger(capacityWatchSequence) && capacityWatchSequence >= 0
      ? capacityReason : undefined;
    this.capacityWatchSequence = this.capacityReason ? capacityWatchSequence : undefined;
    this.capacityHeadHeld = Boolean(this.capacityReason && capacityHeadHeld === true);
  }
}

/** Systemic 20:31Z: identity is the component plus the command's entry (program,
 * package-manager script, or `--test`), never its argument list, so new file
 * lists or flags reuse the recorded peak. */
const SCRIPT_HOSTS = new Set(['pnpm', 'npm', 'yarn', 'bun', 'node', 'tsx', 'bash', 'sh', 'corepack']);
const GIT_TREE_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/u;

function isSafeIdentityToken(token) {
  return /^[\w.@:-][\w./@:-]*$/u.test(token) && !token.split('/').includes('..');
}
function commandArgv(command, args) {
  const separator = args[0] === '--heavyweight-admitted-exec' ? args.indexOf('--') : -1;
  return separator >= 0 ? args.slice(separator + 1) : [command, ...args];
}

function admissionExecutableName(token) {
  return String(token ?? '').split(/[/\\]/u).at(-1).replace(/\.(?:cmd|exe)$/iu, '');
}

function admissionPayloadArgv(commandArgs, prepared) {
  let tokens = commandArgs;
  // Environment and package-manager launchers only start the admitted payload.
  for (;;) {
    const executable = admissionExecutableName(tokens[0]);
    if (executable === 'env') {
      tokens = tokens.slice(1);
      while (/^[A-Za-z_][A-Za-z0-9_]*=/u.test(tokens[0] ?? '')) tokens = tokens.slice(1);
    } else if (['corepack', 'npx', 'bunx'].includes(executable)) {
      if (prepared) return tokens;
      tokens = tokens.slice(1);
    } else if (['pnpm', 'npm', 'yarn'].includes(executable)) {
      let index = 1;
      while (/^(?:--(?:dir|cwd|filter|prefix)|-[CF])(?:=|$)/u.test(tokens[index] ?? '')) {
        index += tokens[index].includes('=') ? 1 : 2;
      }
      if (prepared && executable === 'pnpm' && tokens[index] === 'run') {
        // Only a literal Vitest script in the prepared package can hand off here.
        // A selector, lifecycle hook or composite script can still write after setup.
        const { repoDir, componentRelativeDir } = prepared;
        if (!repoDir || !componentRelativeDir || (index !== 1
          && !(index === 3 && tokens[1] === '--dir' && tokens[2] === componentRelativeDir))) return tokens;
        const script = index + (tokens[index + 1] === '--silent' ? 2 : 1);
        const name = tokens[script];
        if (!name || name.startsWith('-')) return tokens;
        try {
          const { scripts } = JSON.parse(readFileSync(join(repoDir, componentRelativeDir, 'package.json'), 'utf8'));
          if (!scripts || Object.hasOwn(scripts, 'pre' + name) || Object.hasOwn(scripts, 'post' + name)) return tokens;
          const body = scripts[name];
          if (body === 'vitest' || body === 'vitest run') return [...body.split(' '), ...tokens.slice(script + 1)];
        } catch {
          // Leave diagnosis of a missing or invalid manifest to pnpm.
        }
        return tokens;
      }
      if (prepared ? executable !== 'pnpm' || tokens[index] !== 'exec'
        : !['exec', 'x', 'dlx'].includes(tokens[index])) return tokens;
      tokens = tokens.slice(index + 1);
    } else {
      return tokens;
    }
  }
}

function isFiniteDirectVitestPayload([executable, ...args], forDiskHandoff = false) {
  const program = admissionExecutableName(executable);
  let vitestArgs = args;
  if (program !== 'vitest') {
    // The executable path in a direct Node invocation precedes Vitest's argv.
    if (!['node', 'nodejs'].includes(program) || admissionExecutableName(args[0]) !== 'vitest.mjs') return false;
    vitestArgs = args.slice(1);
  }
  return finiteVitestArgs(vitestArgs, forDiskHandoff);
}

function finiteVitestHeartbeat([program, entry, ...args], component) {
  return ['node', 'nodejs'].includes(admissionExecutableName(program))
    && posix.normalize(`${component}/${entry}`) === VITEST_HEARTBEAT_RUNNER
    && finiteVitestArgs(['run', ...args], true);
}

export function isReadOnlyFiniteVitestCommand(command, component) {
  const payload = admissionPayloadArgv(command, {});
  const [runner, entry] = payload;
  if (runner === 'vitest') return isFiniteDirectVitestPayload(payload, true);
  // Only the prepared workspace's Vitest entry travels to the worker.
  return ['node', 'nodejs'].includes(runner) && entry && !posix.isAbsolute(entry)
    && posix.normalize(posix.join(component, entry)) === 'node_modules/vitest/vitest.mjs'
    && isFiniteDirectVitestPayload(payload, true);
}

export function isFiniteVitestHeartbeatCommand(command, component) {
  return finiteVitestHeartbeat(admissionPayloadArgv(command, {}), component);
}

function finiteVitestArgs(vitestArgs, forDiskHandoff) {
  const [subcommand] = vitestArgs;
  if (subcommand === 'watch' || subcommand === 'dev') return false;
  let finite = subcommand === 'run';
  for (const arg of vitestArgs) {
    if (forDiskHandoff && (/^-[^-:=]*[uw][^=]*(?:=|$)/u.test(arg)
      || /^--(?:update|coverage|outputFile|output-file|browser)(?:[.=]|$)/u.test(arg))) return false;
    if (['--run', '--run=true', '--watch=false', '--no-watch'].includes(arg)) finite = true;
    else if (/^(?:--watch(?:=|$)|--no-run$|--run=)/u.test(arg)) return false;
  }
  return finite;
}

// A prepared Vitest command can yield before execution. Wrappers with their
// own setup yield at the first test module or shard, after their final build.
export async function handOffPreparedVitestWriter(env, authoredArgs, prepared, localVitest) {
  if (!env.HAPPIER_ADMISSION_DISK_SLOT) return;
  const payload = admissionPayloadArgv(authoredArgs, prepared);
  if (localVitest || isFiniteDirectVitestPayload(payload, true)) {
    await setCommitAdmissionDiskIdle(env, true);
    return;
  }
  const program = admissionExecutableName(payload[0]);
  const component = prepared.componentRelativeDir;
  const shardArgs = uiVitestShardArgs(payload, component);
  if (finiteVitestHeartbeat(payload, component) || (shardArgs && finiteVitestArgs(['run', ...shardArgs], true))) {
    env.HAPPIER_VITEST_YIELD_AFTER_SETUP = '1';
  }
}

// `test:unit` is the public alias that re-enters `test:unit:local` through hstack-exec.
export function uiVitestShardArgs(payload, component) {
  if (component !== 'apps/ui' || admissionExecutableName(payload[0]) !== 'pnpm' || payload[1] !== 'run') return null;
  const script = payload[2] === '--silent' ? 3 : 2;
  return payload[script] === 'test:unit:local' || payload[script] === 'test:unit' ? payload.slice(script + 1) : null;
}

async function resolveRoutedLocalVitest(continuation, { repoDir, componentRelativeDir }) {
  const [shell, flag, , caller, command, tool, subcommand] = continuation;
  if (shell !== 'bash' || flag !== '-c' || caller !== 'hstack-routed-vitest'
    || command !== 'npx' || tool !== 'vitest' || subcommand !== 'run'
    || componentRelativeDir !== 'apps/ui' || !repoDir) return null;
  const vitestArgs = continuation.slice(6);
  if (!finiteVitestArgs(vitestArgs, true)) return null;
  // The dispatcher frames this command only from the prepared UI package cwd.
  // Use its installed bin first, then the workspace root's pin, as npm exec does.
  for (const dir of [join(repoDir, componentRelativeDir), repoDir]) {
    const executable = join(dir, 'node_modules', '.bin', 'vitest');
    const entry = await stat(executable).catch(() => null);
    if (entry?.isFile() && (entry.mode & 0o111) !== 0) return [executable, ...vitestArgs];
  }
  return null;
}

export function admissionCommandIdentity({ repoDir = process.cwd(), cwd = process.cwd(), command, args = [],
  forPlacement = false, forExactOffer = false }) {
  const tokens = admissionPayloadArgv(commandArgv(command, args));
  const executable = admissionExecutableName(tokens[0]);
  const node = executable === 'node';
  if (forExactOffer && !isSafeIdentityToken(executable)) return null;
  const entry = [executable];
  // A package manager names the script it runs (`pnpm run test`) and a script runner
  // the file (`node x.mjs`); any other program is its own identity, so its arguments
  // (`vitest run <files>`) never split it into a new identity per file list.
  if (SCRIPT_HOSTS.has(executable)) for (let index = 1; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (token === '--test') { entry.push(token); break; }
    if (token.startsWith('-')) {
      // Operand values and inline programs never identify the entry. Use the
      // same key for the placement probe, grant and recorded resource peak.
      if (node && /^(?:-[ep]|--(?:eval|print)(?:=|$))/u.test(token)) break;
      if (node && /^(?:--(?:conditions|import|require|(?:experimental-)?loader)|-r|-C)(?:=|$)/u.test(token)) {
        if (!token.includes('=')) index += 1;
        continue;
      }
      if (node && (token === '--input-type' || token.startsWith('--input-type='))) {
        const separate = token === '--input-type';
        const inputType = separate ? tokens[index + 1] : token.slice('--input-type='.length);
        if (/^(?:commonjs|module)(?:-typescript)?$/u.test(inputType ?? '')) {
          if (separate) index += 1;
          continue;
        }
      }
      if (node && (/^-r.+/u.test(token) || /^--max[-_]old[-_]space[-_]size=\d+$/u.test(token)
        || /^--(?:enable-source-maps|experimental-strip-types|experimental-transform-types|no-warnings)$/u.test(token))) continue;
      if (forExactOffer) return null;
      if (forPlacement) break;
      continue;
    }
    // A package can invoke a sibling's runner (e.g. Server → PostgreSQL).
    // Only the scheduling identity is repo-relative. Keep the actual argv
    // in the judgment and payload, and reject paths outside the checkout.
    if (node && token.startsWith('../')) {
      const script = relative(repoDir, resolve(cwd, token)).replaceAll('\\', '/');
      if (isSafeIdentityToken(script) && !isAbsolute(script)) {
        entry.push(`@repo/${script}`);
        break;
      }
    }
    if (forExactOffer && !isSafeIdentityToken(token)) return null;
    entry.push(token);
    if (!['run', 'exec', 'x', 'dlx'].includes(token)) break;
  }
  return { component: relative(repoDir, cwd) || '.', entry: entry.join(' ') };
}

export async function resolveAdmissionCheckoutTree(repoDir, { env, signal } = {}) {
  try {
    const { stdout } = await execFileAsync('git', ['--no-optional-locks', '-C', repoDir, 'rev-parse', '--verify', '--quiet', 'HEAD^{tree}'],
      { env, signal });
    return stdout.trim();
  } catch (error) {
    // Validation can run in a Git-free checkout or before its first commit.
    if (signal?.aborted) throw error;
    return '';
  }
}

async function admissionJudgment({ repoDir, component, commandArgs, selectedFiles, treeIds, projects, env, signal }) {
  const [program, ...args] = commandArgs;
  // A routed mirror may have no Git metadata. Its launcher can supply the
  // source checkout's revision. Explicit exact-tree judgments take precedence.
  const checkoutTree = treeIds.length === 0
    ? (await resolveAdmissionCheckoutTree(repoDir, { env, signal })) || env.HAPPIER_ADMISSION_SOURCE_TREE
    : '';
  const repoArg = argument => {
    if (!isAbsolute(argument)) return argument;
    const path = relative(repoDir, argument);
    return path === '..' || path.startsWith('../') ? argument : { repoPath: path || '.' };
  };
  const selection = selectedFiles.length ? selectedFiles : projects ?? [];
  const commandDigest = createHash('sha256').update(JSON.stringify([
    component ?? (relative(repoDir, process.cwd()) || '.'),
    program === process.execPath ? 'node' : repoArg(program), args.map(repoArg), [...new Set(selection)].sort(),
  ])).digest('hex');
  return { treeIds: checkoutTree ? [checkoutTree] : treeIds, commandDigest };
}

/** Build the launch-independent facts for the one exact phase being offered.
 * The authored argv and file selection stay with the submitting process.
 */
export async function projectExactAdmission({ repoDir, request, phase }) {
  const { component, resourceClass: className, command, tests, requiredTools, measureCliCompilerMemory } = request;
  const tree = phase === 'RED' ? request.red : phase === 'GREEN' ? request.green : undefined;
  if (!GIT_TREE_ID.test(tree ?? '')) throw new Error('Exact admission requires a phase tree');
  const projects = ['.'];
  const identity = admissionCommandIdentity({ repoDir, cwd: resolve(repoDir, component),
    command: command[0], args: command.slice(1), forExactOffer: true });
  if (!identity) return null;
  const judgment = await admissionJudgment({ repoDir, component, commandArgs: command,
    selectedFiles: tests.map(file => join(component, file)), treeIds: [tree], projects });
  const preparationScope = request.cliTestPreparations?.[tree]?.scope;
  return { ...identity, className, projects, judgment, requiredTools,
    ...(request.focusedWorktree === true ? { focusedWorktree: true } : {}),
    ...(request.seedFocusedCheckoutCount !== undefined ? { seedFocusedCheckoutCount: request.seedFocusedCheckoutCount } : {}),
    ...(request.focusedTestTrees?.includes(tree) ? { focusedPair: true } : {}),
    ...(request.revisionInstalls?.[tree] ? { revisionInstall: request.revisionInstalls[tree] } : {}),
    ...(request.compilerTestSuite === true ? { compilerTestSuite: true } : {}),
    exactPreparationScope: preparationScope === 'host-native' ? preparationScope : undefined,
    cpuCost: resolveAdmissionCpuCost(className, command),
    measureCompilerMemory: measureCliCompilerMemory === true,
    explicitVitestArg: hasExplicitVitestWorkerFlag(command),
    finiteDirectVitest: isFiniteDirectVitestPayload(admissionPayloadArgv(command)) };
}

function admissionDiskFloor(env) {
  const value = env.HAPPIER_ADMISSION_HOST_DISK_FLOOR_BYTES;
  return value === undefined ? undefined : /^\d+$/u.test(value) ? Number(value) : null;
}

// The catalog floor is only a hint to ask. The broker owns learned
// identity prices and arms a named wait before we report a refusal.
function exactMemoryOffer(frame, placement, basisInstallDiskDemand) {
  const { admission, attemptId, arrivedAt, capacityHeadId, capacityOfferId, capacityWatchId } = frame;
  const { className: resourceClass } = admission;
  if (!basisInstallDiskDemand || !process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP
    || capacityOfferId !== attemptId || frame.queueFirst || admission.requiredTools || admission.measureCompilerMemory
    || admission.seedFocusedCheckoutCount !== undefined
    || !FOCUSED_TEST_ADMISSION_CLASSES.includes(resourceClass)) return;
  const floorKiB = resolveHeavyweightMemoryFloorKiB(resourceClass);
  if (!(placement?.unreservedMemoryKiB < floorKiB)) return;
  let facts;
  try {
    facts = readExactAdmission(admission, { className: resourceClass, failureId: attemptId, capacityWatchId });
  } catch {
    // Let the launcher return its normal invalid-envelope verdict.
    return;
  }
  const { component, entry, projects, cpuCost, exactPreparationScope, judgment, focusedWorktree } = facts;
  return { capacityWatchId, capacityHeadId, capacityOfferId, arrivedAt, resourceClass,
    className: resolveAdmissionDiskClass(resourceClass), floorKiB, cpuCost, component, entry, projects,
    exactPreparationScope, focusedWorktree, judgment, repoDir: process.cwd(), cacheBaseDir: process.env.HAPPIER_STACK_PM_CACHE_BASE_DIR,
    // The carrier and its attempts use sibling command scratch on this device.
    diskScratch: process.env.HAPPIER_REMOTE_EXEC_COMMAND_TEMP,
    revisionInstall: { ...basisInstallDiskDemand(facts.revisionInstall, process.env),
      ...(facts.requiredFocusedSourceRepo && { requirePublished: true }) },
    minimumFreeBytes: frame.hostDiskFloorBytes ?? admissionDiskFloor(process.env) };
}

function readExactAdmission(facts, { className, requiredTools, failureId, capacityWatchId }) {
  const { component, entry, projects, cpuCost, judgment, measureCompilerMemory, explicitVitestArg, finiteDirectVitest,
    exactPreparationScope, capacityOfferId, pairedJudgmentTreeId, focusedWorktree, focusedSourceRepo, seedFocusedCheckoutCount,
    compilerTestSuite } = facts ?? {};
  if (facts?.className !== className || facts?.requiredTools !== requiredTools
    || typeof component !== 'string' || !component || isAbsolute(component) || component.split('/').includes('..')
    || typeof entry !== 'string' || (entry && !entry.split(' ').every(isSafeIdentityToken))
    || (exactPreparationScope !== undefined && exactPreparationScope !== 'host-native')
    || (capacityOfferId !== undefined && (!capacityWatchId || capacityOfferId !== failureId))
    || (focusedWorktree !== undefined && focusedWorktree !== true)
    || (compilerTestSuite !== undefined && compilerTestSuite !== true)
    || (seedFocusedCheckoutCount !== undefined && (!focusedCheckoutSeedDiskBytes(seedFocusedCheckoutCount)
      || focusedWorktree !== true || focusedSourceRepo !== undefined || pairedJudgmentTreeId !== undefined))
    || [focusedSourceRepo, facts.requiredFocusedSourceRepo].some(repo => repo !== undefined
      && (typeof repo !== 'string' || !repo || isAbsolute(repo) || repo.split('/').includes('..')))
    || !Array.isArray(projects) || projects.length !== 1 || projects[0] !== '.'
    || !Number.isSafeInteger(cpuCost) || cpuCost < 1
    || !Array.isArray(judgment?.treeIds) || judgment.treeIds.length !== 1 || !GIT_TREE_ID.test(judgment.treeIds[0] ?? '')
    || (pairedJudgmentTreeId !== undefined && !GIT_TREE_ID.test(pairedJudgmentTreeId))
    || typeof judgment.commandDigest !== 'string' || !/^[0-9a-f]{64}$/u.test(judgment.commandDigest)
    || typeof measureCompilerMemory !== 'boolean' || typeof explicitVitestArg !== 'boolean' || typeof finiteDirectVitest !== 'boolean') {
    throw new Error('Invalid exact admission envelope');
  }
  return { component, entry, projects, cpuCost, measureCompilerMemory, explicitVitestArg, finiteDirectVitest, exactPreparationScope,
    ...(facts.revisionInstall ? { revisionInstall: facts.revisionInstall } : {}),
    ...(facts.requiredFocusedSourceRepo ? { requiredFocusedSourceRepo: facts.requiredFocusedSourceRepo } : {}),
    ...(capacityOfferId !== undefined ? { capacityOfferId } : {}),
    ...(focusedWorktree === true ? { focusedWorktree } : {}),
    ...(compilerTestSuite === true ? { compilerTestSuite } : {}),
    ...(seedFocusedCheckoutCount !== undefined ? { seedFocusedCheckoutCount } : {}),
    ...(focusedSourceRepo ? { focusedSourceRepo } : {}),
    pairedJudgmentTreeId,
    judgment: { treeIds: judgment.treeIds, commandDigest: judgment.commandDigest } };
}

function hasExplicitVitestWorkerFlag(commandArgs = []) {
  return commandArgs.some(arg => {
    if (typeof arg !== 'string') return false;
    const [flag] = arg.split('=', 2);
    return flag !== '--test-concurrency' && ADMISSION_CPU_WORKER_FLAGS.includes(flag);
  });
}

function applyWorkerLimit(env, workers, className, { explicitVitestArg = false } = {}) {
  const limit = String(workers);
  env.HAPPIER_ADMISSION_WORKERS = limit;
  env.GOMAXPROCS = limit; // Go, esbuild, Bun, and the destination TypeScript launcher
  env.ESBUILD_WORKER_THREADS = env.ESBUILD_WORKER_THREADS !== undefined
    ? String(boundedWorkerOption(env.ESBUILD_WORKER_THREADS, workers)) : limit;
  env.UV_THREADPOOL_SIZE = limit;
  env.npm_config_child_concurrency = limit;
  env.HAPPIER_VITEST_GOVERNOR_MAX_WORKERS = limit;
  env.VITEST_FS_MODULE_CACHE = '0';
  for (const name of ['HAPPIER_VITEST_MAX_WORKERS', 'VITEST_UI_MAX_FORKS',
    'VITEST_MAX_WORKERS', 'VITEST_MIN_FORKS', 'VITEST_MIN_THREADS']) {
    if (env[name] !== undefined) env[name] = String(boundedWorkerOption(env[name], workers));
  }
  const vitestCeiling = env.HAPPIER_VITEST_MAX_WORKERS !== undefined
    ? boundedWorkerOption(env.HAPPIER_VITEST_MAX_WORKERS, workers) : workers;
  for (const name of ['VITEST_MAX_FORKS', 'VITEST_MAX_THREADS']) {
    if (env[name] !== undefined) env[name] = String(boundedWorkerOption(env[name], workers));
    else if (!explicitVitestArg) env[name] = String(vitestCeiling);
  }
  if (className === SOURCE_WEB_EXPORT_ADMISSION_CLASS) env.HAPPIER_STACK_EXPO_EXPORT_MAX_WORKERS = limit;
}

function boundedWorkerOption(value, workers) {
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? Math.min(parsed, workers) : workers;
}

function applyWorkerLimitToArgs(command, args, env) {
  const workers = Number(env.HAPPIER_ADMISSION_WORKERS);
  if (!Number.isSafeInteger(workers) || workers < 1) return args;
  const payload = args[0] === '--heavyweight-admitted-exec' && args[1] === '--' ? 2 : -1;
  const executable = basename(payload === -1 ? command : args[payload] ?? '').replace(/\.(?:cmd|exe)$/, '');
  const firstArg = payload + 1;
  const commandArgs = args.slice(firstArg);
  const isNodeTest = ['node', 'nodejs'].includes(executable) && commandArgs.includes('--test');
  const isVitest = executable === 'vitest'
    || (['pnpm', 'yarn', 'npm'].includes(executable) && commandArgs.some(arg => arg === 'vitest' || /^test(?::|$)/.test(arg)))
    || (['node', 'nodejs'].includes(executable) && commandArgs.some(arg => /(?:^|[/\\])vitest\.mjs$/.test(arg)));
  if (!isNodeTest && !isVitest) return args;

  const bounded = args.slice(0, firstArg);
  let explicitNodeConcurrency = false;
  for (let index = 0; index < commandArgs.length; index += 1) {
    const arg = commandArgs[index];
    const [flag, value] = arg.split('=', 2);
    if (flag === '--test-concurrency' ? !isNodeTest : !isVitest || !ADMISSION_CPU_WORKER_FLAGS.includes(flag)) {
      bounded.push(arg);
      continue;
    }
    explicitNodeConcurrency ||= flag === '--test-concurrency';
    if (value !== undefined) bounded.push(`${flag}=${boundedWorkerOption(value, workers)}`);
    else if (commandArgs[index + 1] && !commandArgs[index + 1].startsWith('-')) {
      bounded.push(flag, String(boundedWorkerOption(commandArgs[++index], workers)));
    } else bounded.push(arg);
  }
  if (isNodeTest && !explicitNodeConcurrency) bounded.splice(firstArg, 0, `--test-concurrency=${workers}`);
  return bounded;
}

export async function runAdmissionCommand({ command, args = [], authoredArgs, validationPreparation, arrivedAt, exactAdmission,
  requirePreparedSetup = false, ...options } = {}) {
  // This command's first arrival also covers its native preparation and readmission.
  const runEnv = options.env ?? process.env;
  if (arrivedAt !== undefined || !runEnv.HAPPIER_COMMIT_GATE_ARRIVED_AT) {
    options.env = { ...runEnv, HAPPIER_COMMIT_GATE_ARRIVED_AT: arrivedAt ?? String(Date.now()) };
  }
  let payloadStarted = false;
  let payloadStartedAt;
  let phase = 'prepared-validation';
  try {
    const preparedReplica = runEnv.HAPPIER_PREPARED_VALIDATION_REPLICA;
    const preparedValidation = preparedReplica && runEnv.HAPPIER_PREPARED_VALIDATION
      ? JSON.parse(runEnv.HAPPIER_PREPARED_VALIDATION) : {};
    const preparedSetup = preparedValidation.setup;
    if ((requirePreparedSetup || preparedSetup !== undefined) && (!Array.isArray(preparedSetup) || !preparedSetup[0]
      || preparedSetup.some(arg => typeof arg !== 'string'))) {
      throw Object.assign(new Error('Worker validation requires a valid admitted preparation command'), { code: 'HSTACK_INVALID_ADMISSION' });
    }
    phase = 'admission-request';
    const identity = exactAdmission || options.entry !== undefined ? {} : admissionCommandIdentity({ repoDir: options.repoDir, command, args });
    const commandArgs = authoredArgs ?? commandArgv(command, args);
    const settleStalledPayload = !process.stdout.isTTY && !process.stderr.isTTY
      && (FOCUSED_TEST_ADMISSION_CLASSES.includes(options.className)
        || (options.className === 'validation' && (exactAdmission?.finiteDirectVitest ?? isFiniteDirectVitestPayload(admissionPayloadArgv(commandArgs))))
        || (options.className === 'gate-entry-loads' && options.locks?.length > 0
          && (options.env ?? process.env).HAPPIER_COMMIT_GATE_COMPILE !== '1'));
    const nativeReentry = command === launcherPath && args[0] === '--heavyweight-admitted-exec' && args[1] === '--';
    const continuation = nativeReentry ? args.slice(2) : [command, ...args];
    const waitsForExactLaunch = exactAdmission && continuation[0] === process.execPath && continuation[1] === exactScopePath
      && continuation[2] === '--admitted' && continuation[3] === options.failureId;
    const legacyExact = continuation[0] === process.execPath && continuation[1] === exactTreePath
      && continuation[2] === '--admitted';
    const legacyExactBuildCheckout = legacyExact
      && (isTypeScriptCompilationClass(options.className) || options.className === 'runtime-build');
    // Older paired launches and already parked controller offers lack hints.
    // They still need a cold reservation on their next worker admission.
    const legacyRequest = legacyExact && runEnv.HAPPIER_GIT_WORKER_REQUEST
      ? JSON.parse(await readFile(runEnv.HAPPIER_GIT_WORKER_REQUEST, 'utf8'))
      : undefined;
    const legacyRevisionInstall = legacyRequest === undefined ? undefined : legacyRequest.revisionInstalls?.[continuation[4]] ?? {};
    const admission = { ...identity, ...options, ...exactAdmission, commandArgs, settleStalledPayload,
      exactAdmission: !waitsForExactLaunch && exactAdmission?.focusedSourceRepo
        ? { ...exactAdmission, focusedSourceRepo: undefined } : exactAdmission,
      legacyExactBuildCheckout, legacyRevisionInstall, deferStallSettlement: waitsForExactLaunch || Boolean(preparedSetup),
      focusedWorktree: (exactAdmission ?? legacyRequest)?.focusedWorktree,
      cpuCost: exactAdmission?.cpuCost ?? resolveAdmissionCpuCost(options.className, authoredArgs ?? args),
    };
    const runPrepared = async (env, signal, onProgress, beginStallSettlement) => {
      phase = 'payload-preparation';
      let payloadCommand = command;
      let payloadArgs = args;
      // Routed validation has finished checkout, dependency and native setup.
      // Brokers started before 2026-12-24 let one writer run at a time, so tell
      // them this one is done. Newer brokers give no disk slot here: remove
      // this handoff once those are gone. Exact runs keep their own handoff.
      const ownsPreparedValidation = !exactAdmission && !options.requireInherited && !runEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT
        && !runEnv.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN && validationPreparation?.validationKind === 'source-test'
        && (FOCUSED_TEST_ADMISSION_CLASSES.includes(options.className) || options.className === 'validation')
        && authoredArgs;
      const localVitest = ownsPreparedValidation && await resolveRoutedLocalVitest(continuation, validationPreparation);
      if (localVitest) {
        const launchArgs = [...continuation.slice(0, 4), ...localVitest];
        payloadArgs = nativeReentry ? [...args.slice(0, 2), ...launchArgs] : launchArgs.slice(1);
      }
      if (ownsPreparedValidation && env.HAPPIER_ADMISSION_DISK_SLOT !== runEnv.HAPPIER_ADMISSION_DISK_SLOT) {
        await handOffPreparedVitestWriter(env, authoredArgs, validationPreparation, localVitest);
      }
      payloadStartedAt = Date.now();
      if (waitsForExactLaunch) {
        phase = 'exact-launch';
        const path = await receiveExactLaunch(options.failureId, env, signal);
        if (!path) return 130;
        if (nativeReentry) payloadArgs = [...args.slice(0, 2), 'bash', path];
        else { payloadCommand = 'bash'; payloadArgs = [path]; }
      }
      payloadStarted = true;
      phase = 'payload';
      beginStallSettlement?.();
      const boundedArgs = applyWorkerLimitToArgs(payloadCommand, payloadArgs, env);
      const startEnv = waitsForExactLaunch && inheritExactTestStart(env);
      const payloadOptions = { env: startEnv || env, signal, onProgress, ignoreStdin: waitsForExactLaunch, testStart: Boolean(startEnv) };
      // The launcher would only exec this known binary in the inherited jobs slice.
      if (nativeReentry && (waitsForExactLaunch || boundedArgs[2] === process.execPath) && isInAdmissionJobsSlice(process.pid)) {
        return runPayload({ ...payloadOptions, command: boundedArgs[2], args: boundedArgs.slice(3) });
      }
      return runPayload({ ...payloadOptions, command: payloadCommand, args: boundedArgs });
    };
    const withPreparedReplica = action => preparedReplica ? async (env, signal, ...rest) => {
      phase = 'dependency-view';
      // The grant brings the replica writer before remounting the pinned install.
      const { withRemoteValidationDependencies } = await import('../dev_targets/remote_validation_dependency_view.mjs');
      const payloadEnv = { ...env };
      delete payloadEnv.HAPPIER_PREPARED_VALIDATION_REPLICA;
      delete payloadEnv.HAPPIER_PREPARED_VALIDATION;
      return withRemoteValidationDependencies({
        repoDir: preparedReplica, workerRepoDir: options.repoDir, componentRelativeDir: validationPreparation?.componentRelativeDir,
        prepared: true, expectedInstallIdentity: preparedValidation.installIdentity, env: payloadEnv, signal,
      }, packet => action({ ...packet.env, HAPPIER_ROUTED_VALIDATION_BORROWED: packet.borrowed ? '1' : '0' }, signal, ...rest));
    } : action;
    const prepareAndRun = async (env, signal, onProgress, ...rest) => {
      phase = 'validation-setup';
      const [command, ...args] = preparedSetup;
      const status = await runPayload({ command, args, env, signal, onProgress });
      return status === 0 ? await runPrepared(env, signal, onProgress, ...rest) : status;
    };
    const nativeCustody = validationPreparation && !preparedSetup
      ? await import('../dev_targets/native_custody_preparation.mjs')
      : undefined;
    const nativeOptions = nativeCustody?.resolveCliNativeCustodyOptions(validationPreparation);
    const nativeRepoDir = validationPreparation?.repoDir ?? options.repoDir ?? process.cwd();
    const stale = Symbol('stale native custody');
    let priorityPreparation = {};
    const checkAndRun = async (env, signal, ...rest) => {
      phase = 'native-preparation';
      if (env.HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST === '1') {
        priorityPreparation = { HAPPIER_ADMISSION_PREPARATION_QUEUE_FIRST: '1' };
      }
      const current = await nativeCustody.isCliSourceNativeCustodyCurrent(nativeRepoDir, env, { ...nativeOptions, signal });
      if (!current) {
        if (!preparedReplica) return stale;
        // This grant acquired the writer needed by the remounted dependency
        // view. Native compiler leaves inherit its capacity and disk custody.
        await nativeCustody.prepareCliSourceNativeCustody(nativeRepoDir, env, { ...nativeOptions, signal });
      }
      return await runPrepared(env, signal, ...rest);
    };
    const validate = preparedSetup ? prepareAndRun : nativeOptions ? checkAndRun : runPrepared;
    phase = 'admission';
    let status = await runAdmittedTask(admission, withPreparedReplica(validate));
    if (status === stale) {
      // Release the first reservation before waiting for native-build capacity.
      // On readmission the payload's existing setup check owns the verdict.
      console.error('[native-custody] preparation became stale during validation admission; preparing current sources');
      await nativeCustody.prepareCliSourceNativeCustody(nativeRepoDir, {
        ...(options.env ?? process.env),
        ...priorityPreparation,
        HAPPIER_ADMISSION_PREPARES_CLASS: options.className,
      }, { ...nativeOptions, signal: options.signal });
      console.error('[native-custody] readmitting validation after native preparation');
      phase = 'readmission';
      status = await runAdmittedTask(admission, withPreparedReplica(runPrepared));
    }
    // The dispatcher's wall clock includes queue wait. Report the admitted run
    // time on this host's clock for its duration projection (overrun p99).
    if (options.failureId && payloadStartedAt !== undefined) console.error(`HSTACK_ADMISSION_RUN_MS:${options.failureId}:${Date.now() - payloadStartedAt}`);
    return status;
  } catch (error) {
    if (error instanceof StalledAdmission || error.cause instanceof StalledAdmission) return 124;
    if (error.name === 'AbortError') return 130;
    const refusal = error instanceof AdmissionRefusal ? error : null;
    if (exactAdmission && refusal) {
      // Only a definitive refusal precedes all launch traffic. Unexpected
      // contents or any other outcome leave retirement to normal custody.
      if (refusal.preGrant && !payloadStarted && runEnv.HAPPIER_REMOTE_EXEC_RESERVED_TEMP) {
        await rmdir(runEnv.HAPPIER_REMOTE_EXEC_RESERVED_TEMP).catch(() => {});
      }
      return failure(refusal.code, options.failureId, refusal.cause, { refusal, exact: true, payloadStarted, className: options.className });
    }
    if (refusal?.code === 'HSTACK_ADMISSION_INHERITANCE_REQUIRED') {
      console.error(`[preferred-execution] ${error.code}: nested command must inherit its parent’s admission grant`);
      return 1;
    }
    const env = options.env ?? process.env;
    const inherited = options.requireInherited || env.HAPPIER_HEAVYWEIGHT_ADMISSION_SLOT
      || env.HAPPIER_HEAVYWEIGHT_ADMISSION_TOKEN;
    if (inherited || !refusal) {
      const detail = refusal?.diagnosticCause;
      console.error(`[preferred-execution] admission client failed ${admissionErrorSummary(error, phase)}${detail ? `: ${detail}` : ''}`);
    }
    if (inherited) return 1;
    const preparedFailureCode = requirePreparedSetup || runEnv.HAPPIER_PREPARED_VALIDATION_REPLICA ? error.code : undefined;
    return failure(refusal?.code ?? preparedFailureCode, options.failureId, error.cause,
      { refusal, exact: Boolean(exactAdmission), payloadStarted, className: options.className });
  }
}

export async function resolveNativeHostAdmissionContext(env, signal) {
  // The native owner defines host identity. This one-shot metadata query runs
  // before cold mutation admission; a queued client never runs it again.
  const owner = fileURLToPath(new URL('./native_host_admission_state.sh', import.meta.url));
  return await new Promise((resolveContext, reject) => {
    const child = spawn('/bin/sh', ['-c',
      '. "$1" && resolve_native_host_admission_root && printf "\\n" && resolve_native_host_admission_machine',
      'host-admission-identity', owner], { env, signal, stdio: ['ignore', 'pipe', 'ignore'] });
    let stdout = '';
    child.stdout.on('data', value => { stdout += value; });
    child.once('error', reject);
    child.once('close', status => {
      const [root, machine] = stdout.trim().split('\n');
      if (status !== 0 || !root || !machine) {
        reject(new Error('Native host admission identity is unavailable'));
      } else resolveContext({ root, machine });
    });
  });
}

/** In-process mutation shares the native command's reservation and lifecycle. */
export async function runHostAdmittedTask({ className, repoDir = process.cwd(), locks = [],
  env = process.env, cacheBaseDir = env.HAPPIER_STACK_PM_CACHE_BASE_DIR, requiredAdditionalBytes, scratchRoot, outputRoot, signal,
  requireInherited, queueFirst, appSeatUnit, handleProcessSignals } = {}, action) {
  if (process.platform !== 'linux') return await action(env, signal);
  const hostIdentity = env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT
    && env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE;
  const context = hostIdentity ? { root: env.HAPPIER_HEAVYWEIGHT_ADMISSION_ROOT,
    machine: env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE } : await resolveNativeHostAdmissionContext(env, signal);
  const floorKiB = resolveHeavyweightMemoryFloorKiB(className);
  return await runAdmittedTask({ ...context, className, floorKiB, repoDir, cacheBaseDir, requiredAdditionalBytes, scratchRoot, outputRoot,
    locks, env, signal, requireInherited, queueFirst, appSeatUnit, handleProcessSignals }, action);
}

export async function runAdmissionClient(argv = process.argv.slice(2)) {
  const delimiter = argv.indexOf('--');
  const options = delimiter < 0 ? argv : argv.slice(0, delimiter);
  const value = name => options.find(item => item.startsWith(`--${name}=`))?.slice(name.length + 3);
  const root = value('root');
  if (!root) throw new Error('host admission root is required');
  const checkAdmittedAncestor = value('check-admitted-ancestor');
  if (checkAdmittedAncestor !== undefined) {
    const admitted = await hasLiveAdmittedAncestor(root, Number(checkAdmittedAncestor)).catch(() => false);
    process.exitCode = admitted ? 0 : 1;
    return;
  }
  // A routed dispatch admits its \`bash -c\` wrapper; the dispatcher forwards the
  // command's own argv and cwd so the identity is the command's, not the wrapper's.
  const identityArgs = options.filter(item => item.startsWith('--identity-arg=')).map(item => item.slice('--identity-arg='.length));
  const repoDir = value('repo') ?? process.cwd();
  const exactPreparationScope = options.includes('--sample') ? process.env.HAPPIER_ADMISSION_SAMPLE_EXACT_PREPARATION_SCOPE
    : value('judged-trees') ? value('preparation-scope') : undefined;
  const identity = identityArgs.length ? admissionCommandIdentity({ repoDir,
    cwd: resolve(repoDir, value('identity-cwd') ?? '.'), command: identityArgs[0], args: identityArgs.slice(1) }) : {};
  const projects = value('projects')?.split('\n').filter(Boolean);
  const measureFullCoherenceMemory = options.includes('--measure-full-coherence-memory');
  const measureCompilerMemory = options.includes('--measure-cli-compiler-memory');
  if (options.some(option => ['--sample', '--queue-snapshot', '--active-count', '--waiting-count', '--unreserved-memory', '--check'].includes(option))) {
    const resourceClass = value('class');
    // Retained brokers recognize a named placement probe by this field.
    // Zero asks for an offer projection without adding a host reserve.
    const workerMemoryPolicy = process.env.HAPPIER_ADMISSION_SAMPLE_HOST_RESERVE_KIB === undefined ? {}
      : isTypeScriptCompilationClass(resourceClass) ? { compilerBudget: { reserveKiB: 0 } } : { autoHostMemoryFloorKiB: 0 };
    const sample = await requestAdmissionSample(root, options.includes('--check')
      ? { kind: 'check', className: value('class'), floorKiB: Number(value('floor-kib')),
        cpuCost: resolveAdmissionCpuCost(value('class')) }
      // Placement's sample for a routed command: the broker answers the floor it would reserve for this identity.
      : { kind: 'sample', ...(options.includes('--queue-snapshot') ? { includeQueue: true } : {}),
        ...(options.includes('--sample') && resourceClass ? {
          arrivedAt: admissionArrival(process.env),
          queueFirst: process.env.HAPPIER_ADMISSION_SAMPLE_QUEUE_FIRST === '1',
          identity: { component: '.', entry: '', ...identity, ...workerMemoryPolicy,
            resourceClass, floorKiB: Number(value('floor-kib')), projects: projects ?? [], exactPreparationScope },
        } : {}) });
    if (options.includes('--check')) process.exitCode = sample.kind === 'admitted' ? 0 : 1;
    else {
      const selected = options.includes('--active-count') ? sample.activeCount
        : options.includes('--waiting-count') ? sample.waitingCount
          : options.includes('--unreserved-memory') ? sample.unreservedMemoryKiB
            : JSON.stringify(options.includes('--sample') && !value('class')
              ? { ...sample, hostAvailableMemoryKiB: readLinuxHostAvailableMemoryKiB() } : sample);
      process.stdout.write(String(selected) + '\n');
    }
    return;
  }
  // Older admission clients accept only --run. The required setup operation
  // must use its own entry so an older client cannot ignore the preparation.
  const requirePreparedSetup = options.includes('--run-prepared-validation');
  if ((!options.includes('--run') && !requirePreparedSetup) || delimiter < 0 || !argv[delimiter + 1]) {
    throw new Error('admission requires a command');
  }
  const validationKind = value('validation-kind');
  const validationPreparation = validationKind && {
    validationKind,
    componentRelativeDir: value('component-relative-dir'),
    requiredTools: value('required-tools'),
    preparationScope: value('preparation-scope'),
    repoDir: value('repo-dir'),
  };
  const judgmentSelectionFile = value('judged-files-file');
  const selectedFiles = options.filter(item => item.startsWith('--judged-file=')).map(item => item.slice('--judged-file='.length));
  if (judgmentSelectionFile) {
    const files = JSON.parse(await readFile(judgmentSelectionFile, 'utf8'));
    if (!Array.isArray(files) || !files.every(file => typeof file === 'string')) throw new Error('invalid admission file selection');
    for (const file of files) selectedFiles.push(file);
  }
  const exactEnvelope = value('exact-admission');
  const capacityWatchId = value('capacity-watch-id');
  const capacityHeadId = value('capacity-head-id');
  const failureId = value('failure-id');
  const noWait = options.includes('--no-wait');
  const requireInherited = options.includes('--require-inherited');
  let exactAdmission;
  if (capacityWatchId !== undefined && (!capacityWatchId || exactEnvelope === undefined)) {
    throw new Error('Capacity watch ID requires an exact no-wait admission');
  }
  if (capacityHeadId !== undefined && (!capacityWatchId || !capacityHeadId)) {
    throw new Error('Capacity head ID requires an exact no-wait admission watch');
  }
  if (exactEnvelope !== undefined) {
    if (!noWait || !failureId || requireInherited || validationPreparation || identityArgs.length || selectedFiles.length
      || value('judged-trees') !== undefined || measureFullCoherenceMemory || measureCompilerMemory) {
      throw new Error('Invalid exact admission invocation');
    }
    exactAdmission = readExactAdmission(JSON.parse(exactEnvelope), { className: value('class'), requiredTools: value('required-tools'),
      failureId, capacityWatchId });
  }
  process.exitCode = await runAdmissionCommand({ ...identity, root, className: value('class'), validationPreparation, requirePreparedSetup,
    exactAdmission, capacityWatchId, capacityHeadId, exactPreparationScope,
    floorKiB: Number(value('floor-kib')), machine: value('machine'),
    projects, treeIds: exactAdmission?.judgment.treeIds ?? value('judged-trees')?.split(','),
    selectedFiles,
    repoDir, locks: JSON.parse(value('workspace-locks') ?? '[]'),
    noWait, queueFirst: options.includes('--queue-first'),
    measureFullCoherenceMemory, measureCompilerMemory,
    arrivedAt: value('arrived-at'),
    requireInherited,
    failureId, command: argv[delimiter + 1], args: argv.slice(delimiter + 2),
    ...(identityArgs.length ? { authoredArgs: identityArgs } : {}) });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runAdmissionClient().catch(error => {
    console.error(`[preferred-execution] admission client unavailable ${admissionErrorSummary(error, 'client-input')}`);
    process.exitCode = 1;
  });
}
