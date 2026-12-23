import { randomUUID } from 'node:crypto';
import { readRetainedNamedQaCuts, RETAINED_QA_CUTS_ENV } from '../../stack/qa_green.mjs';
import { resolveStacksStorageRoot } from '../stack/repo_stack_identity.mjs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { readAdmissionNextServiceClass, resolveAdmissionCheckoutTree } from '../proc/admission_client.mjs';
import { killProcessTree, runCaptureResult, spawnProc } from '../proc/proc.mjs';
import {
  buildRemoteCancelCommand,
  buildRemoteExecCommand,
  buildSshWorkerArgs,
  resolvePackageCommandPolicy,
} from './remote_commands.mjs';
import {
  MUTAGEN_SYNC_LIST_JSON_TEMPLATE,
  describeDevTargetSyncRecovery,
  parseMutagenSyncList,
  resolveDevTargetMutagenRuntime,
  resolveDevTargetSshConfigFile,
} from './mutagen_runtime.mjs';
import { resolveMutagenSessionName } from './mutagen_project.mjs';
import { appendExecutionProvenance, readExecutionDurationP99 } from './execution_provenance.mjs';
import { buildDevTargetControlLaunch, formatDevTargetSyncServiceScope } from './sync_project.mjs';
import { classifyDevTargetSshDiagnostic, runDevTargetSshProcess } from './ssh_transport.mjs';
import { resolveRemoteStackStorageDir } from './stack_paths.mjs';

async function defaultRunCaptureResult({ command, args, env, streamLabel = '', stdoutDiagnosticStream, timeoutMs, forwardParentSignals }) {
  return await runCaptureResult(command, args, {
    env,
    forwardParentSignals,
    ...(streamLabel ? { streamLabel } : {}),
    ...(stdoutDiagnosticStream !== undefined ? { stdoutDiagnosticStream } : {}),
    ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
  });
}

export function defaultSpawnProcess({ label, command, args, env, tty, lifetimeStdin, onLine, silent, lineFilter, persistOutput }) {
  return spawnProc(label, command, args, env, { onLine, silent, lineFilter, persistOutput, ...(tty ? { stdio: 'inherit' } : lifetimeStdin ? { ownedProcessGroup: true, stdio: ['pipe', 'pipe', 'pipe'] } : {}) });
}

async function defaultStopProcess(child, signal) {
  return await killProcessTree(child, signal, { graceMs: 2_000 });
}

export class DevTargetSourceNotReadyError extends Error {
  name = 'DevTargetSourceNotReadyError';
}

function assertReadySyncStatus(status, options, { allowSynchronizing = false, allowRescan = false, allowNeedsFlush = false } = {}) {
  if (status.state === 'ready' || (allowSynchronizing && status.state === 'synchronizing')) return;
  if (allowNeedsFlush && status.state === 'needs-flush') return;
  if (allowRescan && status.recovery === 'rescan') return;
  const reason = status.lastError || status.error;
  const detail = reason ? `: ${reason}` : '';
  const { target, env = process.env, stackName = env.HAPPIER_STACK_STACK } = options;
  let recovery = describeDevTargetSyncRecovery(status, target.name);
  if (!recovery) {
    const { sourceDir } = resolveDevTargetMutagenRuntime(options);
    const scope = formatDevTargetSyncServiceScope({ stackName, sourceDir, targetNames: [target.name] });
    recovery = `run hstack dev-targets sync-service start --detached${scope} to resume synchronization, `
      + `or run hstack dev-targets sync-service status${scope} for details`;
  }
  throw new DevTargetSourceNotReadyError(
    `[dev-targets] ${status.sessionName} synchronization is ${status.state}${detail}; ${recovery}`,
  );
}

function isMissingNamedMutagenSession(result) {
  const detail = `${String(result?.err ?? '')}\n${String(result?.error?.message ?? '')}`;
  return /unable to locate requested sessions/i.test(detail)
    && /did not match any sessions/i.test(detail);
}

export async function inspectDevTargetSync(
  { target, stackBaseDir, sourceDir, ownerId, env = process.env, timeoutMs = null },
  { runCaptureResult: runCaptureResultImpl = defaultRunCaptureResult } = {},
) {
  const runtime = resolveDevTargetMutagenRuntime({ stackBaseDir, sourceDir, ownerId, env });
  const sessionName = resolveMutagenSessionName(target.name, runtime.sourceDir);
  const launch = buildDevTargetControlLaunch({
    command: 'mutagen',
    args: ['sync', 'list', sessionName, '--template', MUTAGEN_SYNC_LIST_JSON_TEMPLATE],
  });
  const result = await runCaptureResultImpl({
    command: launch.command,
    args: launch.args,
    env: runtime.env,
    ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
  });
  if (!result?.ok) {
    if (isMissingNamedMutagenSession(result)) {
      return { state: 'missing', sessionName };
    }
    return {
      state: 'unavailable',
      sessionName,
      exitCode: result?.exitCode ?? null,
      error: String(result?.err ?? '').trim() || result?.error?.message || 'Mutagen session query failed',
    };
  }
  try {
    return parseMutagenSyncList(result.out, sessionName);
  } catch (error) {
    return {
      state: 'unavailable',
      sessionName,
      exitCode: result?.exitCode ?? null,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

/** Shared source admission for commands and finite SSH control helpers. The
 * synchronization owner repairs missing/paused mirrors; consumers only admit
 * a ready mirror and use its existing causal flush barrier. */
export async function prepareDevTargetSourceCommand(options, dependencies = {}) {
  const { syncAlreadyVerified = false, flush = null } = options;
  let status = { state: 'unknown', successfulCycles: 0 };
  if (!syncAlreadyVerified) {
    status = await inspectDevTargetSync(options, dependencies);
    assertReadySyncStatus(status, options, { allowRescan: flush !== false, allowNeedsFlush: flush !== false });
  }
  if (flush === true || (flush === null && !syncAlreadyVerified)) {
    await flushDevTarget(options, dependencies);
  }
  return status;
}

/** Read-only worker observation, independent of admission and sync readiness. */
export async function inspectDevTargetAdmission({ target, env = process.env },
  { runCaptureResult: capture = defaultRunCaptureResult } = {}) {
  if (target.platform === 'windows') return { state: 'unsupported' };
  const remoteCommand = buildRemoteExecCommand(target, {
    executionId: randomUUID(), commandArgs: ['node', './apps/stack/scripts/utils/proc/service_memory.mjs', '--admission-status'],
    environment: { HAPPIER_STACK_PM_CACHE_BASE_DIR: `${target.cliHomeDir.replace(/[\\/]+$/, '')}/cache` },
  });
  try {
    const result = await capture({ command: 'ssh', args: buildSshWorkerArgs(target, {
      remoteCommand, tty: false, sshArgs: target.sshConfigFile ? ['-F', target.sshConfigFile] : [],
    }), env });
    if (!result?.ok) return { state: 'unavailable', error: result?.err || 'worker admission observation failed' };
    const progress = JSON.parse(result.out);
    if (progress?.state === 'unsupported') return { state: 'unsupported' };
    const fields = ['activeCount', 'waitingCount', 'sampleCount', 'availableMemoryKiB', 'totalMemoryKiB',
      'reservedMemoryKiB', 'unreservedMemoryKiB', 'achievableMemoryKiB', 'residentMemoryKiB', 'queuedMemoryKiB'];
    if (progress?.state !== 'observed' || fields.some(field => !Number.isSafeInteger(progress[field]) || progress[field] < 0)) {
      return { state: 'unavailable', error: 'invalid worker admission observation' };
    }
    return progress;
  } catch (error) {
    return { state: 'unavailable', error: error instanceof Error ? error.message : String(error) };
  }
}

/** The broker pushes observations; transport lifetime/cancellation stays with
 * the ordinary remote execution owner, independent of source readiness. */
export async function watchDevTargetAdmission({ target, stackBaseDir, env = process.env, signal, onSample }) {
  if (target.platform === 'windows') return { state: 'unsupported' };
  const result = await runDevTargetCommand({
    target, stackBaseDir, env, signal,
    commandArgs: ['node', './apps/stack/scripts/utils/proc/service_memory.mjs', '--admission-watch'],
    environment: { HAPPIER_STACK_PM_CACHE_BASE_DIR: `${target.cliHomeDir.replace(/[\\/]+$/, '')}/cache` },
    sourceAdmission: 'skip', dependencyAdmission: 'skip', workspacePreparation: 'skip', provenance: 'skip',
    silent: true, persistOutput: false,
    onLine: ({ stream, line }) => {
      if (stream !== 'stdout') return;
      let sample;
      try { sample = JSON.parse(line); } catch { return; }
      onSample(sample);
    },
  });
  if (result.code !== 0 && !signal?.aborted) {
    throw Object.assign(new Error('Worker admission watch unavailable'), { code: 'HSTACK_ADMISSION_WATCH_UNAVAILABLE' });
  }
  return result;
}

/** One existing SSH and custody lifetime carries the worker's offers. */
export function openDevTargetExactAdmission({ worker, env = process.env, signal, onCapacity, onUnavailable }, dependencies = {}) {
  const { name, connection } = worker;
  const { alias, config, cliHomeDir, executorRepoDir, remotePath, hostDiskFloorBytes } = connection;
  const target = { name, platform: 'posix', ssh: alias, sshConfigFile: config, cliHomeDir, repoDir: executorRepoDir, remotePath };
  const stop = new AbortController();
  const scopeSignal = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const ready = Promise.withResolvers();
  const attempts = new Map();
  let child;
  let endCode;
  let capacityWatchId;
  let placement;
  let nextServiceClass;
  let serviceClassSequence = -1;
  let ioPressure;
  let ioObservedAt;
  function observeIo({ ioFullPressureAvg10 }) {
    ioPressure = Number.isFinite(ioFullPressureAvg10) && ioFullPressureAvg10 >= 0 && ioFullPressureAvg10 <= 100
      ? ioFullPressureAvg10 : undefined;
    ioObservedAt = performance.now();
  }
  function observeNextServiceClass(value, sequence) {
    // The grant and placement frames travel on different broker connections.
    if (!Number.isSafeInteger(sequence) || sequence < 0 || sequence < serviceClassSequence) return;
    serviceClassSequence = sequence;
    nextServiceClass = readAdmissionNextServiceClass(value);
  }
  // The carrier already owns a remote lifeline. Closing it joins normal
  // custody teardown without opening another SSH session to send a cancel.
  const closeInput = () => child?.stdin.end();
  const send = frame => child.stdin.write(`${JSON.stringify(frame)}\n`, error => {
    if (error) stop.abort(error);
  });
  const settle = (attempt, result) => attempt.settling ??= (async () => {
    attempt.transfer.abort();
    await attempt.preparation;
    attempts.delete(attempt.id);
    attempt.done.resolve({ worker: name, ...result });
  })();
  const onLine = ({ stream, line }) => {
    if (stream !== 'stdout') return;
    let frame;
    try { frame = JSON.parse(line); } catch { return; }
    const { capacityWatchSequence } = frame ?? {};
    if (frame?.kind === 'baseline' && frame.offerVersion === 2 && !endCode
      && typeof frame.capacityWatchId === 'string' && frame.capacityWatchId && capacityWatchSequence === 0) {
      if (capacityWatchId !== frame.capacityWatchId) serviceClassSequence = -1;
      capacityWatchId = frame.capacityWatchId;
      placement = frame.placement;
      observeNextServiceClass(frame.nextServiceClass, capacityWatchSequence);
      observeIo(frame);
      ready.resolve(true);
      onCapacity?.({ kind: 'baseline', capacityWatchId, capacityWatchSequence, ...(nextServiceClass && { nextServiceClass }) });
      return;
    }
    if (capacityWatchId && frame?.capacityWatchId === capacityWatchId && frame.kind === 'placement') {
      placement = frame.placement;
      observeNextServiceClass(placement?.nextServiceClass, capacityWatchSequence);
      return;
    }
    if (capacityWatchId && frame?.capacityWatchId === capacityWatchId
      && Number.isSafeInteger(capacityWatchSequence) && capacityWatchSequence > 0) {
      if (frame.kind === 'edge' && typeof frame.capacityReason === 'string' && frame.capacityReason) {
        const { capacityOfferIds } = frame;
        const offerIds = Array.isArray(capacityOfferIds) && capacityOfferIds.length > 0
          && capacityOfferIds.every(id => typeof id === 'string' && id)
          ? new Set(capacityOfferIds) : undefined;
        observeIo(frame);
        onCapacity?.({ kind: 'edge', capacityWatchId, capacityWatchSequence, capacityReason: frame.capacityReason,
          ...(offerIds ? { offerIds } : {}) });
        return;
      }
      if (frame.kind === 'offer-retired' && typeof frame.retiredOfferSlotId === 'string' && frame.retiredOfferSlotId) {
        observeIo(frame);
        onCapacity?.({ kind: 'offer-retired', capacityWatchId, capacityWatchSequence, retiredOfferSlotId: frame.retiredOfferSlotId });
        return;
      }
    }
    if (frame?.kind === 'unknown' && !endCode) {
      capacityWatchId = undefined;
      nextServiceClass = undefined;
      serviceClassSequence = -1;
      ioPressure = undefined;
      const terminal = frame.terminal === true;
      if (terminal) endCode = frame.code ?? 'worker-exact-scope-ended';
      onUnavailable?.({ code: frame.code, terminal });
      return;
    }
    if ((frame?.kind === 'scope-ready' || frame?.kind === 'baseline') && !endCode && !capacityWatchId) {
      endCode = 'worker-admission-capacity-watch-unsupported';
      onUnavailable?.({ code: endCode, terminal: true });
      stop.abort();
      return;
    }
    const attempt = attempts.get(frame?.attemptId);
    if (!attempt) return;
    if (frame.kind === 'grant' && !attempt.granted) {
      observeIo(frame);
      attempt.granted = true;
      const grantWatch = frame.capacityWatchId === attempt.capacityWatchId
        && Number.isSafeInteger(capacityWatchSequence) && capacityWatchSequence >= 0;
      const service = readAdmissionNextServiceClass(frame.nextServiceClass);
      if (grantWatch && frame.capacityWatchId === capacityWatchId) observeNextServiceClass(service, capacityWatchSequence);
      attempt.onGrant?.({ slotId: frame.slotId, admittedAt: frame.admittedAt, ...(frame.paired === true && { paired: true }),
        ...(grantWatch && { capacityWatchId: frame.capacityWatchId, capacityWatchSequence,
          ...(service && { nextServiceClass: service }) }) });
    } else if (frame.kind === 'transfer' && attempt.granted && !attempt.preparation && !attempt.transfer.signal.aborted) {
      attempt.preparation = Promise.resolve().then(async () => {
        const launch = await attempt.preparePayload({ signal: attempt.transfer.signal });
        if (typeof launch !== 'string') throw new TypeError('Invalid exact payload');
        if (!attempt.transfer.signal.aborted) send({ kind: 'payload', attemptId: attempt.id, launch });
      }).catch(error => {
        if (attempt.transfer.signal.aborted) return;
        attempt.preparationError = error?.code ?? 'worker-exact-transfer-failed';
        send({ kind: 'cancel', attemptId: attempt.id });
      });
    } else if (frame.kind === 'test-start' && attempt.preparation && !attempt.transfer.signal.aborted) {
      const { workerElapsedMs } = frame;
      if (Number.isSafeInteger(workerElapsedMs) && workerElapsedMs >= 0) attempt.onTestStart?.({ workerElapsedMs });
    } else if (frame.kind === 'stream' && (frame.stream === 'stdout' || frame.stream === 'stderr')) {
      if (attempt.transfer.signal.aborted) return;
      // The per-attempt consumer can wait for its own pipe without pausing
      // the SSH reader or holding up grants and output for other attempts.
      void Promise.resolve().then(() => attempt.onOutput?.({ stream: frame.stream, data: frame.data })).then(() => {
        if (!attempt.transfer.signal.aborted && !scopeSignal.aborted) {
          send({ kind: 'output-written', attemptId: attempt.id, stream: frame.stream });
        }
      }, attempt.cancel);
    } else if (frame.kind === 'settled') {
      observeIo(frame);
      const code = attempt.preparationError ?? frame.code;
      void settle(attempt, { status: frame.status, ...(code ? { code } : {}),
        ...(!attempt.granted && frame.preGrant === true ? { preGrant: true,
          ...(frame.blockingOfferSlotId ? { blockingOfferSlotId: frame.blockingOfferSlotId } : {}),
          ...(frame.capacityWatchArmed === true && typeof frame.capacityReason === 'string' && frame.capacityReason
            && Number.isSafeInteger(capacityWatchSequence) && capacityWatchSequence >= 0
            ? { capacityWatchArmed: true, capacityReason: frame.capacityReason, capacityWatchSequence,
              ...(attempt.capacityHeadId && frame.capacityHeadHeld === true ? { capacityHeadHeld: true } : {}) } : {}),
        } : {}),
        ...(!attempt.granted && frame.ineligible ? { ineligible: true } : {}),
      });
    }
  };
  scopeSignal.addEventListener('abort', closeInput, { once: true });
  const completion = runDevTargetCommand({
    target, env, controlStdin: true, silent: true, persistOutput: false, onLine,
    sourceAdmission: 'skip', dependencyAdmission: 'skip', workspacePreparation: 'skip', provenance: 'skip',
    commandArgs: ['node', './apps/stack/scripts/utils/dev_targets/exact_admission_scope.mjs', '--scope', cliHomeDir, name],
    environment: {
      HAPPIER_DEV_TARGET_EXECUTION: '1',
      HAPPIER_STACK_STORAGE_DIR: resolveRemoteStackStorageDir(cliHomeDir),
      HAPPIER_STACK_PM_CACHE_BASE_DIR: `${cliHomeDir}/cache`,
    },
  }, { ...dependencies, spawnProcess: input => {
    scopeSignal.throwIfAborted();
    child = (dependencies.spawnProcess ?? defaultSpawnProcess)(input);
    child.stdin.on('error', () => {});
    return child;
  } }).catch(error => ({ code: 1, error })).then(async result => {
    scopeSignal.removeEventListener('abort', closeInput);
    const reportUnavailable = !endCode && !scopeSignal.aborted;
    endCode ??= result?.diagnosticReason ?? result?.error?.code ?? 'worker-exact-scope-ended';
    ready.resolve(false);
    await Promise.all([...attempts.values()].map(attempt => settle(attempt, { status: result?.code === 130 ? 130 : 255,
      code: 'HSTACK_ADMISSION_OUTCOME_UNKNOWN' })));
    if (reportUnavailable) onUnavailable?.({ code: endCode, terminal: true });
    return result;
  });
  return {
    completion,
    get placement() { return capacityWatchId ? placement : undefined; },
    get nextServiceClass() { return capacityWatchId ? nextServiceClass : undefined; },
    get ioSample() {
      if (!capacityWatchId || ioPressure === undefined) return undefined;
      const ageMs = performance.now() - ioObservedAt;
      // Ignore a sample older than the kernel's ten-second averaging window.
      return { ageMs: Math.floor(ageMs), pressure: ageMs < 10_000 ? ioPressure : undefined };
    },
    dropCapacityHead({ watchId, capacityHeadId }) {
      if (watchId === capacityWatchId && !endCode && !scopeSignal.aborted && child?.stdin.writable) {
        send({ kind: 'drop-capacity-head', capacityWatchId, capacityHeadId });
      }
    },
    async attempt({ attemptId, admission, pairGrant, arrivedAt, queueFirst, capacityHeadId, capacityOfferId, signal: attemptSignal,
      floors = { hostDiskFloorBytes }, onGrant, preparePayload, onTestStart, onOutput }) {
      const offeredWatchId = capacityWatchId;
      const cancelled = Promise.withResolvers();
      const cancel = () => cancelled.resolve(false);
      attemptSignal?.addEventListener('abort', cancel, { once: true });
      if (attemptSignal?.aborted) cancel();
      const opened = await Promise.race([ready.promise, cancelled.promise]);
      attemptSignal?.removeEventListener('abort', cancel);
      if (attemptSignal?.aborted) return { worker: name, status: 130 };
      if (!opened || endCode || scopeSignal.aborted || child?.stdin.destroyed) {
        return { worker: name, status: 255, code: endCode ?? 'worker-exact-scope-ended' };
      }
      if (!capacityWatchId || (offeredWatchId && offeredWatchId !== capacityWatchId)) {
        return { worker: name, status: 75, code: 'worker-admission-broker-disconnected' };
      }
      const attempt = { id: attemptId, capacityHeadId, capacityWatchId, done: Promise.withResolvers(), transfer: new AbortController(),
        onGrant, preparePayload, onTestStart, onOutput };
      attempt.cancel = () => {
        if (attempt.transfer.signal.aborted) return;
        attempt.transfer.abort();
        if (!scopeSignal.aborted) send({ kind: 'cancel', attemptId });
      };
      attempts.set(attemptId, attempt);
      try {
        send({ kind: 'offer', attemptId, admission, arrivedAt, queueFirst, capacityWatchId, capacityHeadId, capacityOfferId,
          ...(pairGrant && { pairGrant: true }),
          ...(onTestStart && { testStart: true }),
          hostDiskFloorBytes: floors.hostDiskFloorBytes });
        attemptSignal?.addEventListener('abort', attempt.cancel, { once: true });
        if (attemptSignal?.aborted) attempt.cancel();
        return await attempt.done.promise;
      } finally { attemptSignal?.removeEventListener('abort', attempt.cancel); }
    },
  };
}

async function flushDevTarget(
  options,
  { runCaptureResult: runCaptureResultImpl = defaultRunCaptureResult } = {},
) {
  const { target, timeoutMs = null } = options;
  const runtime = resolveDevTargetMutagenRuntime(options);
  const sessionName = resolveMutagenSessionName(target.name, runtime.sourceDir);
  const launch = buildDevTargetControlLaunch({
    command: 'mutagen',
    args: ['sync', 'flush', sessionName],
    syncFlushSession: sessionName,
  });
  for (let recoveryUsed = false; ; recoveryUsed = true) {
    const result = await runCaptureResultImpl({
      command: launch.command,
      args: launch.args,
      env: runtime.env,
      streamLabel: `sync:${target.name}`,
      stdoutDiagnosticStream: process.stderr,
      ...(Number.isFinite(timeoutMs) ? { timeoutMs } : {}),
    });
    if (!result?.ok) {
      const detail = String(result?.err ?? '').trim();
      throw new Error(
        `[dev-targets] ${target.name} synchronization flush failed`
          + (detail ? `: ${detail}` : ''),
      );
    }
    if (process.platform === 'win32') {
      const postFlushStatus = await inspectDevTargetSync(
        options,
        { runCaptureResult: runCaptureResultImpl },
      );
      if (postFlushStatus.recovery === 'rescan' && !recoveryUsed) {
        console.error(`[dev-targets] ${target.name} rescanning reported problems through one fresh flush`);
        continue;
      }
      assertReadySyncStatus(postFlushStatus, options);
    }
    return { state: 'ready', sessionName, flushed: true };
  }
}

export async function syncDevTarget(
  options,
  dependencies = {},
) {
  const status = await inspectDevTargetSync(options, dependencies);
  assertReadySyncStatus(status, options, { allowSynchronizing: true, allowRescan: true, allowNeedsFlush: true });
  return await flushDevTarget(options, dependencies);
}

export async function runDevTargetDependencyBootstrap(
  {
    target,
    stackBaseDir,
    validationKind = 'runtime',
    defaultBuildMode = 'strict',
    componentRelativeDir = '.',
    workspacePreparationFollows = false,
    syncAlreadyVerified = false,
    flush = false,
    silent,
    onLine,
    signal,
    env = process.env,
  },
  { runCommand = runDevTargetCommand } = {},
) {
  const result = await runCommand({
    target,
    stackBaseDir,
    commandArgs: [
      'node',
      './apps/stack/scripts/utils/dev_targets/remote_dependency_bootstrap.mjs',
      '--execution-placement=remote',
      `--validation-kind=${validationKind}`,
      `--component-relative-dir=${componentRelativeDir}`,
      `--default-build-mode=${env.HAPPIER_WORKSPACE_BUILD_MODE ?? defaultBuildMode}`,
      ...(workspacePreparationFollows ? ['--workspace-preparation-follows'] : []),
    ],
    environment: {
      HAPPIER_STACK_PM_CACHE_BASE_DIR: `${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`,
    },
    dependencyAdmission: 'skip',
    provenance: 'skip',
    onLine,
    signal,
    syncAlreadyVerified,
    ...(flush ? { flush: true } : {}),
    ...(silent !== undefined ? { silent } : {}),
    env,
  });
  return result;
}

export async function runDevTargetWorkspacePreparation(
  {
    target,
    stackBaseDir,
    cwd,
    validationKind = 'runtime',
    requiredTools = '',
    preparationScope = '',
    defaultBuildMode = 'strict',
    syncAlreadyVerified = false,
    env = process.env,
  },
  { runCommand = runDevTargetCommand } = {},
) {
  return await runCommand({
    target,
    stackBaseDir,
    commandArgs: [
      'node',
      './apps/stack/scripts/utils/dev_targets/remote_validation_preparation.mjs',
      `--component-relative-dir=${cwd}`,
      `--validation-kind=${validationKind}`,
      ...(preparationScope ? [`--preparation-scope=${preparationScope}`] : []),
      ...(requiredTools ? [`--required-tools=${requiredTools}`] : []),
      `--default-build-mode=${env.HAPPIER_WORKSPACE_BUILD_MODE ?? defaultBuildMode}`,
    ],
    environment: {
      HAPPIER_STACK_PM_CACHE_BASE_DIR: `${String(target.cliHomeDir).replace(/[\\/]+$/, '')}/cache`,
    },
    dependencyAdmission: 'skip',
    workspacePreparation: 'skip',
    provenance: 'skip',
    syncAlreadyVerified,
    env,
  });
}

export async function runDevTargetCommand(
  {
    target,
    stackBaseDir,
    commandArgs,
    cwd = '.',
    environment = {},
    flush = null,
    tty = false,
    controlStdin = false,
    sourceAdmission = 'auto',
    dependencyAdmission = 'auto',
    admissionMode = 'wait',
    workspacePreparation = 'auto',
    provenance = 'auto',
    syncAlreadyVerified = false,
    toolingRepoDir,
    sourceDir = fileURLToPath(new URL('../../../../../', import.meta.url)),
    onLine,
    silent = false,
    lineFilter,
    persistOutput,
    signal,
    env = process.env,
  },
  {
    runCaptureResult: runCaptureResultImpl = defaultRunCaptureResult,
    spawnProcess = defaultSpawnProcess,
    stopProcess = defaultStopProcess,
    signalSource = process,
    createExecutionId = randomUUID,
    runDependencyBootstrap = runDevTargetDependencyBootstrap,
    runWorkspacePreparation = runDevTargetWorkspacePreparation,
    recordExecutionProvenance = appendExecutionProvenance,
    now = Date.now,
  } = {},
) {
  signal?.throwIfAborted();
  const commandPolicy = await resolvePackageCommandPolicy(commandArgs, {
    cwd: resolve(sourceDir, cwd), repoRoot: sourceDir, env: { ...env, ...environment },
  });
  if (commandPolicy.placement === 'primary-only') {
    if (commandPolicy.generator === '1') {
      throw new Error('[dev-targets] tracked-source writer must execute on the authoritative primary checkout');
    }
    if (commandPolicy.commandClass === 'source-search') {
      throw new Error('[dev-targets] source searches must execute on the authoritative primary checkout');
    }
    throw new Error('[dev-targets] Git/index/worktree commands must execute on the authoritative primary checkout');
  }
  // Runtime-state observations do not consume a fresh source snapshot. Keep
  // their transport/cancellation without requiring mirror readiness or a flush.
  const syncStatus = sourceAdmission === 'skip' ? { state: 'not-required' } : await prepareDevTargetSourceCommand(
    { target, stackBaseDir, syncAlreadyVerified, flush, env },
    { runCaptureResult: runCaptureResultImpl },
  );

  // The committed tooling owner has already admitted this root's exact install.
  // Generic workspace preparation also refreshes dependencies and only runs on the mutable mirror.
  const usesAdmittedTooling = Boolean(toolingRepoDir);
  const bootstrapRequired = !usesAdmittedTooling && dependencyAdmission !== 'skip' && commandPolicy.bootstrap === '1';
  const preparationRequired = !usesAdmittedTooling && workspacePreparation !== 'skip'
    && commandPolicy.commandClass === 'targeted-validation';
  const validationKind = commandPolicy.kind;
  const defaultBuildMode = environment.HAPPIER_WORKSPACE_BUILD_MODE ?? env.HAPPIER_WORKSPACE_BUILD_MODE
    ?? commandPolicy.preparationBuildMode;
  // POSIX preparation shares the payload's execution custody, but completes
  // before its native admission. Windows retains its separate transport.
  if (target.platform === 'windows' && bootstrapRequired) {
    const bootstrap = await runDependencyBootstrap({
      target,
      stackBaseDir,
      validationKind,
      defaultBuildMode,
      componentRelativeDir: commandPolicy.component,
      workspacePreparationFollows: preparationRequired,
      syncAlreadyVerified: true,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_MODE: defaultBuildMode },
    });
    if (bootstrap?.code !== 0) return bootstrap;
  }

  if (
    target.platform === 'windows' && preparationRequired
  ) {
    const preparation = await runWorkspacePreparation({
      target,
      stackBaseDir,
      cwd: commandPolicy.component,
      validationKind,
      requiredTools: commandPolicy.requiredTools,
      preparationScope: commandPolicy.preparationScope,
      defaultBuildMode,
      syncAlreadyVerified: true,
      env: { ...env, HAPPIER_WORKSPACE_BUILD_MODE: defaultBuildMode },
    });
    if (preparation?.code !== 0) return preparation;
  }

  const executionId = createExecutionId();
  signal?.throwIfAborted();
  const lifetimeStdin = target.platform !== 'windows' && !tty;
  const durationP99 = commandPolicy.heavyClass
    ? await readExecutionDurationP99(stackBaseDir, commandPolicy.commandClass, target.name) : null;
  const sourceTree = target.platform !== 'windows' && (commandPolicy.heavyClass || commandPolicy.placementHeavyClass)
    ? await resolveAdmissionCheckoutTree(sourceDir, { env, signal }) : '';
  const remoteCommand = buildRemoteExecCommand(target, {
    executionId,
    arrivedAt: env.HAPPIER_COMMIT_GATE_ARRIVED_AT,
    cwd,
    toolingRepoDir,
    commandArgs,
    commandPolicy,
    ...(target.platform === 'windows' ? {} : {
      preparation: bootstrapRequired || preparationRequired ? {
        bootstrap: bootstrapRequired,
        bootstrapComponentRelativeDir: commandPolicy.component,
        ...(preparationRequired ? { componentRelativeDir: commandPolicy.component } : {}),
        validationKind,
        defaultBuildMode,
      } : null,
      admissionClass: commandPolicy.heavyClass,
    }),
    environment: {
      ...environment,
      ...(toolingRepoDir ? { HAPPIER_STACK_COMMITTED_TOOLING_REPO: toolingRepoDir } : {}),
      ...(target.platform === 'windows' ? {} : { HAPPIER_WORKER_MIRROR_DIR: target.executorRepoDir ?? target.repoDir }),
      [RETAINED_QA_CUTS_ENV]: JSON.stringify([...await readRetainedNamedQaCuts({
        repoDir: sourceDir, stacksRoot: resolveStacksStorageRoot(env), env,
      })]),
      ...(sourceTree ? { HAPPIER_ADMISSION_SOURCE_TREE: sourceTree } : {}),
      ...(durationP99 === null ? {} : {
        HAPPIER_ADMISSION_DURATION_CLASS: commandPolicy.commandClass,
        HAPPIER_ADMISSION_DURATION_P99_MS: String(durationP99),
      }),
    },
    admissionMode,
    lifetimeStdin,
    controlStdin,
  });
  const sshConfigFile = resolveDevTargetSshConfigFile(target, { stackBaseDir, env });
  const sshArgs = [
    ...(sshConfigFile ? ['-F', sshConfigFile] : []),
    '-o',
    'BatchMode=yes',
    '-o',
    'ConnectTimeout=10',
  ];
  const admittedAt = now();
  let admissionDeclined = false;
  let runMs;
  let child;
  let stopPromise = null;
  const completion = runDevTargetSshProcess({
    label: `remote:${target.name}`,
    command: 'ssh',
    args: buildSshWorkerArgs(target, { remoteCommand, sshArgs, tty }),
    env,
    tty,
    lifetimeStdin,
    silent,
    lineFilter,
    persistOutput,
  }, async input => {
    signal?.throwIfAborted();
    if (stopPromise) return { code: 130, signal: 'SIGINT' };
    let diagnosticReason = null;
    child = spawnProcess({ ...input, onLine: ({ stream, line }) => {
      onLine?.({ stream, line });
      if (stream === 'stderr') {
        diagnosticReason ??= classifyDevTargetSshDiagnostic(line);
        if ([`HSTACK_ADMISSION_BUSY:${executionId}`, `HSTACK_ADMISSION_DISK:${executionId}`, `HSTACK_ADMISSION_CAPACITY:${executionId}`].includes(line)) admissionDeclined = true;
        // Wall time below includes the worker queue; the admitted client reports run time.
        const reportedRunMs = line.startsWith(`HSTACK_ADMISSION_RUN_MS:${executionId}:`)
          ? Number(line.slice(`HSTACK_ADMISSION_RUN_MS:${executionId}:`.length)) : NaN;
        if (Number.isSafeInteger(reportedRunMs) && reportedRunMs > 0) runMs = reportedRunMs;
      }
    } });
    const result = await child.completion;
    return { ...result, ...(diagnosticReason ? { diagnosticReason } : {}) };
  });
  const recordProvenance = async (record) => {
    if (provenance === 'skip') return;
    try {
      await recordExecutionProvenance(stackBaseDir, record);
    } catch {
      // Diagnostics must never change command execution behavior.
    }
  };
  const listeners = new Map(
    ['SIGINT', 'SIGTERM', 'SIGHUP'].map((signal) => [signal, () => {
      stopPromise ??= Promise.resolve()
        .then(async () => {
          let cancellationError = null;
          try {
            const cancelCommand = buildRemoteCancelCommand(target, { executionId, toolingRepoDir });
            const cancelResult = await runCaptureResultImpl({
              command: 'ssh',
              args: buildSshWorkerArgs(target, {
                remoteCommand: cancelCommand,
                sshArgs,
                tty: false,
              }),
              env,
              // The executor already owns signals until the cancellation is confirmed.
              forwardParentSignals: false,
            });
            if (cancelResult?.err) process.stderr.write(cancelResult.err);
            if (!cancelResult?.ok) {
              const detail = String(cancelResult?.err ?? '').trim()
                || cancelResult?.error?.message
                || `SSH exited with code ${cancelResult?.exitCode ?? 'unknown'}`;
              cancellationError = new Error(
                `[dev-targets] remote cancellation was not confirmed: ${detail}`,
              );
            }
          } catch (error) {
            cancellationError = new Error(
              `[dev-targets] remote cancellation was not confirmed: ${error instanceof Error ? error.message : String(error)}`,
            );
          }
          try {
            await stopProcess(child, signal);
          } catch (error) {
            cancellationError ??= error;
          }
          return cancellationError;
        });
    }]),
  );
  for (const [signal, listener] of listeners) signalSource.on(signal, listener);
  const abortListener = () => listeners.get('SIGINT')();
  signal?.addEventListener('abort', abortListener, { once: true });
  if (signal?.aborted) abortListener();
  try {
    await recordProvenance({
      phase: 'admitted',
      executionId,
      timestamp: admittedAt,
      target: target.name,
      commandClass: commandPolicy.commandClass,
      syncStatus: syncStatus.state,
      syncSuccessfulCycles: syncStatus.session?.successfulCycles ?? 0,
    });
    const result = await completion;
    const stopError = stopPromise ? await stopPromise : null;
    if (stopError) throw stopError;
    const completedAt = now();
    await recordProvenance({
      phase: 'completed',
      executionId,
      timestamp: completedAt,
      target: target.name,
      commandClass: commandPolicy.commandClass,
      exitCode: result.code,
      signal: result.signal,
      durationMs: completedAt - admittedAt,
      ...(runMs === undefined ? {} : { runMs }),
    });
    return admissionMode === 'try' && result.code === 75 && admissionDeclined
      ? { ...result, admissionUnavailable: true }
      : result;
  } finally {
    signal?.removeEventListener('abort', abortListener);
    for (const [signal, listener] of listeners) {
      if (typeof signalSource.off === 'function') signalSource.off(signal, listener);
      else signalSource.removeListener(signal, listener);
    }
  }
}
