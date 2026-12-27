import { randomUUID } from 'node:crypto';

import { killProcessTree, runCaptureResult, spawnProc } from '../proc/proc.mjs';
import {
  buildRemoteCancelCommand,
  buildRemoteExecCommand,
  buildSshWorkerArgs,
} from './remote_commands.mjs';
import {
  MUTAGEN_SYNC_LIST_JSON_TEMPLATE,
  describeDevTargetSyncRecovery,
  parseMutagenSyncList,
  resolveDevTargetMutagenRuntime,
  resolveDevTargetSshConfigFile,
} from './mutagen_runtime.mjs';
import { resolveMutagenSessionName } from './mutagen_project.mjs';
import { buildDevTargetControlLaunch, formatDevTargetSyncServiceScope } from './sync_project.mjs';
import { classifyDevTargetSshDiagnostic, runDevTargetSshProcess } from './ssh_transport.mjs';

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

/** Read-only: free disk space on the worker. */
export async function inspectDevTargetStorage({ target, env = process.env },
  { runCaptureResult: capture = defaultRunCaptureResult } = {}) {
  if (target.platform === 'windows') return { state: 'unsupported' };
  const remoteCommand = buildRemoteExecCommand(target, {
    executionId: randomUUID(), commandArgs: ['node', './apps/stack/scripts/utils/dev_targets/worker_disk_budget.mjs', '--minimum-free-bytes=0'],
    environment: { HAPPIER_STACK_PM_CACHE_BASE_DIR: `${target.cliHomeDir.replace(/[\\/]+$/, '')}/cache` },
  });
  try {
    const result = await capture({ command: 'ssh', args: buildSshWorkerArgs(target, {
      remoteCommand, tty: false, sshArgs: target.sshConfigFile ? ['-F', target.sshConfigFile] : [],
    }), env });
    if (!result?.ok) return { state: 'unavailable', error: result?.err || 'worker storage observation failed' };
    return { state: 'observed', disk: { state: 'observed', ...JSON.parse(result.out) } };
  } catch (error) {
    return { state: 'unavailable', error: error instanceof Error ? error.message : String(error) };
  }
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
    onLine,
    signal,
    syncAlreadyVerified,
    ...(flush ? { flush: true } : {}),
    ...(silent !== undefined ? { silent } : {}),
    env,
  });
  return result;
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
    syncAlreadyVerified = false,
    toolingRepoDir,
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
  } = {},
) {
  signal?.throwIfAborted();
  // Runtime-state observations do not consume a fresh source snapshot. Keep
  // their transport/cancellation without requiring mirror readiness or a flush.
  // Shipped tooling carries its own source and never reads the mirror.
  if (sourceAdmission !== 'skip' && !toolingRepoDir) await prepareDevTargetSourceCommand(
    { target, stackBaseDir, syncAlreadyVerified, flush, env },
    { runCaptureResult: runCaptureResultImpl },
  );

  const executionId = createExecutionId();
  signal?.throwIfAborted();
  const lifetimeStdin = target.platform !== 'windows' && !tty;
  const remoteCommand = buildRemoteExecCommand(target, {
    executionId,
    cwd,
    toolingRepoDir,
    commandArgs,
    environment: {
      ...environment,
      ...(toolingRepoDir ? { HAPPIER_STACK_COMMITTED_TOOLING_REPO: toolingRepoDir } : {}),
    },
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
      }
    } });
    const result = await child.completion;
    return { ...result, ...(diagnosticReason ? { diagnosticReason } : {}) };
  });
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
    const result = await completion;
    const stopError = stopPromise ? await stopPromise : null;
    if (stopError) throw stopError;
    return result;
  } finally {
    signal?.removeEventListener('abort', abortListener);
    for (const [signal, listener] of listeners) {
      if (typeof signalSource.off === 'function') signalSource.off(signal, listener);
      else signalSource.removeListener(signal, listener);
    }
  }
}
