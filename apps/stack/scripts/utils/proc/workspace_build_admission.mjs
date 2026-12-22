import { readFileSync, readdirSync } from 'node:fs';
import { constants } from 'node:os';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { callerHoldsWorkspaceBundleLock, createWorkspaceBundleLockPriorityScope, isWorkspaceBundleLockPriorityChange,
  observeWorkspaceBundleLock, readWorkspaceBundleLockPriorityState, withWorkspaceBundleLock, WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE } from '../../../../../packages/cli-common/workspaceBundleLock.mjs';
import { parseWorkspaceLockLeaseValue } from '../../../../../packages/cli-common/workspaceLockLease.mjs';
import { createFileChangeObserver, DEFAULT_FILE_CHANGE_CATCH_UP_MS } from '../../../../../packages/cli-common/fileChangeObserver.mjs';
import { appendBoundedTail, formatFailureDiagnostic, getForegroundCommandResult, spawnForegroundCommand } from './proc.mjs';
import { callerHoldsDependencyConsumption, callerHoldsDependencyResourceBlocking, resolveDependencyRefreshLockPath, resolveLockedInstallEnv, withDependencyConsumption, withDependencyRefreshLock } from './dependency_refresh.mjs';
import { JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE } from './jsonOwnerFileLock.mjs';

const workerPath = fileURLToPath(import.meta.url);
const sourceRoot = fileURLToPath(new URL('../../../../../', import.meta.url));

function isWorkspaceResourceBusy(error) {
  return error?.code === WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE || error?.code === JSON_OWNER_FILE_LOCK_BUSY_ERROR_CODE;
}

export function workspaceBuildResourcePaths(lock) {
  return [lock.path, ...(lock.alternativePaths ?? [])];
}

export function isWorkspaceBuildResourceRequest(lock) {
  return typeof lock?.path === 'string' && lock.path.trim().length > 0
    && (lock.alternativePaths === undefined || ((lock.kind === undefined || lock.kind === 'workspace')
      && Array.isArray(lock.alternativePaths) && lock.alternativePaths.every(path => typeof path === 'string' && path.trim())));
}

export function createWorkspaceBuildResourcePriorityScope({ locks = [], env = process.env, signal } = {}) {
  const resources = locks.flatMap(lock => workspaceBuildResourcePaths(lock).map(path => ({ ...lock, path })));
  return createWorkspaceBundleLockPriorityScope({ resources, env, signal,
    isHeldResourceContinuation: callerHoldsDependencyResourceBlocking });
}

/** One nonblocking canonical resource attempt for the host admission broker.
 * The returned release closes every acquired lease; a busy attempt retains none.
 * A supplied soft-priority scope belongs to the waiting client across attempts.
 */
export async function tryWorkspaceBuildResources({ locks = [], env = process.env, signal,
  priorityScope: suppliedPriorityScope, publicationOffer } = {}) {
  let resolveAttempt;
  const attempt = new Promise(resolve => { resolveAttempt = resolve; });
  let finish;
  const held = new Promise(resolve => { finish = resolve; });
  const priorityScope = suppliedPriorityScope ?? createWorkspaceBuildResourcePriorityScope({ locks, env, signal });
  priorityScope.activate();
  let entered = false;
  let releaseError;
  const completion = withLocks(locks, env, signal, async acquiredEnv => {
    entered = true;
    // Resources can still unwind before the broker admits the payload. Keep a
    // client-owned scope reusable across that reconnect, without preference
    // files while the actual leases provide exclusion.
    if (suppliedPriorityScope) priorityScope.suspend();
    else priorityScope.dispose();
    resolveAttempt({ acquired: true, env: acquiredEnv,
      release: async () => { finish(); await completion; if (releaseError) throw releaseError; } });
    await held;
  }, priorityScope, publicationOffer).catch(error => {
    if (!entered && isWorkspaceResourceBusy(error)) {
      console.error(error.message.replace(/^HSTACK_WORKSPACE_ADMISSION_ORDER: /u, ''));
      resolveAttempt({ acquired: false });
    }
    else if (entered) releaseError = error;
    else resolveAttempt({ acquired: false, error });
  }).finally(() => {
    if (!suppliedPriorityScope) priorityScope.dispose();
  });
  const result = await attempt;
  if (result.error) throw result.error;
  return result;
}

/** The startup worker owns this policy for its entire finite construction,
 * including nested compiler leaves. Routing markers alone grant no exemption. */
export function isWorkspaceBuildStartup({ env = process.env, devStartup = false } = {}) {
  return devStartup || env.HAPPIER_WORKSPACE_BUILD_STARTUP === '1';
}

export async function hasInheritedPackageBuildCustody(env) {
  const { callerHoldsWorkspaceBundleLock } = await import('../../../../../packages/cli-common/workspaceBundleLock.mjs');
  let leases;
  try { leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES || '[]'); }
  catch { leases = []; }
  const values = [env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD,
    ...(Array.isArray(leases) ? leases : [])];
  return values.some(value => {
    const lease = parseWorkspaceLockLeaseValue(value);
    return lease !== null && callerHoldsWorkspaceBundleLock(lease.path, value);
  });
}

/** Finite build transport. The native owner decides capacity; this adapter
 * supplies only its existing canonical workspace leases and process boundary.
 */
export function resolveWorkspaceBuildAdmissionInvocation({ command, args = [], locks = [],
  repoDir = sourceRoot, launcherPath = resolve(repoDir, 'apps/stack/bin/hstack-exec'), env = process.env,
  admissionClass = 'package-dist', admissionRequired = true, devStartup = false,
  inheritedAdmission = false, waitForAdmission = true }) {
  if (inheritedAdmission) {
    const workerArgs = [workerPath, '--inherited-resources', JSON.stringify(locks), launcherPath, admissionClass, '--', command, ...args];
    return { command: process.execPath, args: workerArgs };
  }
  if (isWorkspaceBuildStartup({ env, devStartup })) {
    // Keep startup on its selected host. The worker coordinates Linux
    // capacity and publication custody before it starts the producer.
    const workerArgs = [workerPath, '--dev-startup', JSON.stringify(locks), launcherPath, admissionClass, '--', command, ...args];
    return process.platform === 'win32'
      ? { command: process.execPath, args: workerArgs }
      : { command: '/bin/sh', args: [launcherPath, '--local', '--local-reason=stack startup builds for its selected host', '--', process.execPath, ...workerArgs] };
  }
  return process.platform === 'win32' || !admissionRequired
    ? { command: process.execPath, args: [workerPath, '--standalone', JSON.stringify(locks), launcherPath, admissionClass, '--', command, ...args] }
    : { command: '/bin/sh', args: [launcherPath, '--heavyweight-admission', `--class=${admissionClass}`,
      `--machine=${env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? 'worker' : 'local'}`,
      `--workspace-locks=${JSON.stringify(locks)}`,
      ...(waitForAdmission ? [] : ['--no-wait']), '--', command, ...args] };
}

export async function runWorkspaceBuildAdmission({ command, args = [], locks = [], cwd = process.cwd(),
  repoDir = sourceRoot, launcherPath = resolve(repoDir, 'apps/stack/bin/hstack-exec'), env = process.env,
  signal, admissionClass = 'package-dist', admissionRequired = true, devStartup = false,
  inheritedAdmission = false, waitForAdmission, disk,
  stdio = 'inherit', onStdout, onStderr, captureStdout = true, captureStderr = true, stderrTail = false }) {
  // A worker whose result file is its outcome can still end before writing it
  // (an admission refusal, a crash, a signal). Its cause is on stderr: keep
  // streaming it to this process and retain a bounded tail for the error.
  const tailsStderr = stderrTail && (stdio === 'inherit' || (Array.isArray(stdio) && stdio[2] === 'inherit'));
  if (tailsStderr) stdio = Array.isArray(stdio) ? [stdio[0], stdio[1], 'pipe'] : ['inherit', 'inherit', 'pipe'];
  const launch = (invocation, env, signal) => new Promise(resolveResult => {
    const child = spawnForegroundCommand(invocation.command, invocation.args, {
      cwd, env, signal, stdio, ownedProcessGroup: true,
    });
    // Native admission settles interruption with a numeric shell status. Keep
    // the caller's actual signal distinct from an ordinary numeric child exit;
    // foreground custody still owns forwarding and waits for the tree to close.
    let callerSignal = null;
    const handlers = new Map(['SIGINT', 'SIGTERM', 'SIGHUP'].map(name =>
      [name, () => { callerSignal ??= name; }]));
    for (const [name, handler] of handlers) process.on(name, handler);
    let stdout = '', stderr = '', tail = '', tailTruncated = false, error;
    child.stdout?.on('data', value => { if (captureStdout) stdout += value; onStdout?.(value); });
    child.stderr?.on('data', value => {
      if (tailsStderr) {
        process.stderr.write(value);
        const next = appendBoundedTail(tail, value);
        tailTruncated ||= next.length < tail.length + String(value).length;
        tail = next;
        return;
      }
      if (captureStderr) stderr += value; onStderr?.(value);
    });
    child.once('error', value => { error = value; });
    child.once('close', (nativeStatus, nativeSignal) => {
      const { status, signal: terminalSignal } = getForegroundCommandResult(child, nativeStatus, nativeSignal);
      for (const [name, handler] of handlers) process.off(name, handler);
      resolveResult({ status: callerSignal ? null : status, signal: callerSignal ?? terminalSignal,
        ...(child.stdout ? { stdout } : {}), ...(child.stderr && !tailsStderr ? { stderr } : {}),
        ...(tailsStderr ? { stderrTail: tail, stderrTailTruncated: tailTruncated } : {}), ...(error ? { error } : {}) });
    });
  });
  if (disk) {
    const { runHostAdmittedTask } = await import('./admission_client.mjs');
    return await runHostAdmittedTask({ className: admissionClass, locks, repoDir, env, signal, ...disk },
      (env, signal) => launch({ command, args }, isWorkspaceBuildStartup({ env, devStartup })
        ? { ...env, HAPPIER_WORKSPACE_BUILD_STARTUP: '1' } : env, signal));
  }
  const invocation = resolveWorkspaceBuildAdmissionInvocation({ command, args, locks, repoDir,
    launcherPath, env, admissionClass, admissionRequired, devStartup, inheritedAdmission, waitForAdmission });
  if (isWorkspaceBuildStartup({ env, devStartup })) env = { ...env, HAPPIER_HSTACK_DISPATCH_CONTROL: '1' };
  return await launch(invocation, env, signal);
}

/** The error for an admitted worker that ended without its result: its exit and its stderr tail. */
export function incompleteWorkerError(message, terminal, env = process.env) {
  const exit = terminal.signal ? `signal ${terminal.signal}` : `exit ${terminal.status ?? 'unknown'}`;
  const stderr = terminal.stderrTail ?? '';
  // Exit 75 also has untyped callers. Carry the broker's reason only when
  // the native launcher emitted its refusal diagnostic.
  const refusalCode = terminal.status === 75 && !terminal.signal
    ? /^\[preferred-execution\] heavyweight admission refused \((HSTACK_[A-Z0-9_]+)(?=[:)])/mu.exec(stderr)?.[1]
    : undefined;
  const diagnostic = formatFailureDiagnostic({ err: stderr, truncated: terminal.stderrTailTruncated, env });
  return Object.assign(new Error(`${message} (${exit})${diagnostic}`),
    { code: refusalCode ?? 'EEXIT', exitCode: terminal.status, signal: terminal.signal });
}

function parseLocks(raw) {
  const locks = JSON.parse(raw);
  if (!Array.isArray(locks)) throw new Error('Workspace admission requires a lock array');
  const workspaceLocks = locks;
  for (const lock of workspaceLocks) {
    if (['dependency-input-writer', 'dependency'].includes(lock?.kind) && typeof lock.installDir === 'string' && lock.installDir.trim()
      && lock.path === resolveDependencyRefreshLockPath(lock.installDir)) continue;
    if (!isWorkspaceBuildResourceRequest(lock) || (lock.kind !== undefined && lock.kind !== 'workspace')) {
      throw new Error('Workspace admission requires canonical workspace lock paths');
    }
  }
  return workspaceLocks;
}

/** An admitted descendant cannot extend the batch's lock set, even when a
 * missing resource happens to be free. Reuse the owners' authentication. */
export function assertInheritedWorkspaceBuildResources({ locks = [], env = process.env } = {}) {
  let leases;
  try { leases = JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES || '[]'); }
  catch { throw new Error('Workspace producer requires valid inherited publication custody'); }
  if (!Array.isArray(leases)) throw new Error('Workspace producer requires valid inherited publication custody');
  const values = [env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD, ...leases];
  for (const lock of locks) {
    if (lock.kind === 'dependency') {
      if (!callerHoldsDependencyConsumption({ installDir: lock.installDir, env })) {
        throw Object.assign(new Error('Workspace producer requires inherited dependency consumption custody'),
          { code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED' });
      }
      continue;
    }
    const valid = workspaceBuildResourcePaths(lock).some(path =>
      values.some(value => typeof value === 'string' && callerHoldsWorkspaceBundleLock(resolve(path), value)));
    if (!valid) throw Object.assign(new Error('Workspace producer requires every exact inherited resource lease'), {
      code: 'HSTACK_WORKSPACE_BUILD_RESOURCES_CHANGED',
    });
  }
}

export function createWorkspaceBuildResourceObservation({ locks = [], env = process.env, priorityScope } = {}) {
  const lockPaths = locks.flatMap(workspaceBuildResourcePaths).flatMap(path => [resolve(path), resolve(path) + '.priority-claim']);
  const publicationGroups = locks.filter(lock => lock.kind === undefined || lock.kind === 'workspace')
    .map(lock => workspaceBuildResourcePaths(lock).map(path => resolve(path)));
  const publicationPaths = publicationGroups.flat();
  const readerDirectories = locks.filter(lock => lock.kind === 'dependency-input-writer').map(lock => `${resolve(lock.path)}.readers`);
  const directories = [...new Set([...lockPaths.map(dirname), ...readerDirectories])];
  const matches = (path, directory, filename) => dirname(path) === directory && basename(path) === String(filename);
  const isRelevant = (directory, filename, publicationBlocked = false) => {
    if (filename == null) return true;
    if (publicationBlocked) return publicationPaths.some(path => matches(path, directory, filename));
    return lockPaths.some(path => matches(path, directory, filename))
      || readerDirectories.includes(directory)
      || readerDirectories.some(path => matches(path, directory, filename))
      || publicationPaths.some(path => dirname(path) === directory && isWorkspaceBundleLockPriorityChange(path, filename, priorityScope));
  };
  // This snapshot is shared by standalone waits and the host broker. Heartbeat
  // writes do not change resource identity. Canonical liveness can change even
  // when a crashed holder leaves every byte untouched.
  const readState = ({ skipPriorityWhileHeld = false } = {}) => {
    const publications = publicationGroups.map(paths => paths.map(path => observeWorkspaceBundleLock(path)));
    const heldPublications = publications.filter(group => group.every(publication => publication.active));
    const publicationBlocked = heldPublications.length > 0;
    const publicationOwnerPids = [...new Set(heldPublications.flatMap(group =>
      group.flatMap(publication => publication.localOwnerPid === null ? [] : [publication.localOwnerPid])))];
    // Priority can only affect the next owner after a publication becomes available.
    if (skipPriorityWhileHeld && publicationBlocked) {
      return { publicationBlocked, publicationOwnerPids, snapshot: JSON.stringify(publications) };
    }
    const lockIdentities = lockPaths.map(path => {
      let value;
      try { value = readFileSync(path, 'utf8'); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      try {
        const { updatedAtMs, ...identity } = JSON.parse(value);
        return identity;
      } catch { return value; }
    });
    const priorities = publicationPaths.map(path => readWorkspaceBundleLockPriorityState(path, { priorityScope }));
    const snapshot = JSON.stringify([
      lockIdentities,
      publications,
      priorities.map(priority => priority.snapshot),
      readerDirectories.map(path => {
        try { return readdirSync(path).sort(); }
        catch (error) { if (error.code === 'ENOENT') return []; throw error; }
      }),
    ]);
    const observedPublications = publications.flat();
    const firstPreferences = priorities.flatMap(({ firstScopeId }, index) => firstScopeId && !observedPublications[index].active
      ? [[publicationPaths[index], firstScopeId]] : []);
    return { publicationBlocked, publicationOwnerPids, snapshot, firstPreferences };
  };
  const readSnapshot = () => readState().snapshot;
  return { directories, publicationGroups, publicationPaths, isRelevant, readSnapshot, readState };
}

/** Non-Linux and in-process publishers use the same all-resource attempt as
 * native admission. Contention unwinds every new scope before observation;
 * errors from an entered publisher are terminal and never replayed.
 */
export async function withWorkspaceBuildResources({ locks = [], env = process.env, signal,
  typecheckDeclarationPhase = false, admittedResourceWait = false }, run) {
  const priorityScope = createWorkspaceBuildResourcePriorityScope({ locks, env, signal });
  const resources = createWorkspaceBuildResourceObservation({ locks, env, priorityScope });
  const observation = { ...resources, observer: createFileChangeObserver(resources.directories, { isRelevant: resources.isRelevant }) };
  const inherited = await hasInheritedPackageBuildCustody(env);
  // Declaration emission reuses the containing compiler's capacity. It may
  // wait for publication without retaining another package writer. All partial
  // attempts unwind.
  const declarationWait = typecheckDeclarationPhase && !inherited;
  let waited = false;
  try {
    while (true) {
      signal?.throwIfAborted();
      priorityScope.activate();
      const snapshot = observation.observer.capture(observation.readSnapshot);
      let entered = false;
      try {
        return await withLocks(locks, env, signal, async acquiredEnv => {
          entered = true;
          priorityScope.dispose();
          return await run(acquiredEnv, { waited });
        }, priorityScope);
      } catch (error) {
        if (entered || !isWorkspaceResourceBusy(error)) throw error;
        if (!declarationWait && (inherited || (!admittedResourceWait
          && (env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED === '0'
            || process.env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_WAIT_ALLOWED === '0')))) {
          throw error;
        }
        if (!waited) console.error(error.message.replace(/^HSTACK_WORKSPACE_ADMISSION_ORDER: /u, ''));
        waited = true;
      }
      await observation.observer.wait({ snapshot, readSnapshot: observation.readSnapshot,
        maxWaitMs: DEFAULT_FILE_CHANGE_CATCH_UP_MS, signal });
    }
  } finally {
    observation.observer.close();
    priorityScope.dispose();
  }
}

async function withLocks(locks, env, signal, run, priorityScope, publicationOffer, index = 0) {
  if (index === locks.length) return await run(env);
  const lock = locks[index];
  if (lock.kind === 'dependency' || lock.kind === 'dependency-input-writer') {
    let entered = false;
    const next = acquiredEnv => {
      entered = true;
      return withLocks(locks, acquiredEnv, signal, run, priorityScope, publicationOffer, index + 1);
    };
    try {
      return lock.kind === 'dependency'
        ? await withDependencyConsumption({ installDir: lock.installDir, env, signal, wait: false,
          stableCheckout: lock.stableCheckout === true }, next)
        : await withDependencyRefreshLock({ installDir: lock.installDir, env, signal, wait: false },
          context => next(resolveLockedInstallEnv(env, context)));
    } catch (error) {
      if (!entered && isWorkspaceResourceBusy(error)) priorityScope.suspend();
      throw error;
    }
  }
  let busy;
  const paths = workspaceBuildResourcePaths(lock).map(path => resolve(path));
  for (const path of paths) {
    if (publicationOffer?.excludedPaths.has(path)) continue;
    let entered = false;
    try {
      return await withWorkspaceBuildLock(path, lock, env, signal, priorityScope, publicationOffer?.preferences, acquiredEnv => {
        entered = true;
        return withLocks(locks, acquiredEnv, signal, run, priorityScope, publicationOffer, index + 1);
      });
    } catch (error) {
      // Only a busy alternative may be skipped. Later resources and payload
      // failures retain their usual unwind behavior.
      if (entered || !isWorkspaceResourceBusy(error)) throw error;
      busy = error;
    }
  }
  throw busy ?? Object.assign(new Error(`Workspace publication turn is pending: ${paths[0]}`),
    { code: WORKSPACE_BUNDLE_LOCK_BUSY_ERROR_CODE });
}

async function withWorkspaceBuildLock(lockPath, lock, env, signal, priorityScope, offeredPublicationPreferences, run) {
  return await withWorkspaceBundleLock(async ({ heldLockValue }) => {
    const leases = env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES
      ? JSON.parse(env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES) : [];
    if (!Array.isArray(leases) || leases.some(value => typeof value !== 'string')) {
      throw new Error('Workspace admission requires an array of existing lock leases');
    }
    return await run({ ...env,
      HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD: env.HAPPIER_WORKSPACE_DIST_BUILD_LOCK_HELD || heldLockValue,
      HAPPIER_WORKSPACE_DIST_BUILD_LOCK_LEASES: JSON.stringify([...new Set([...leases, heldLockValue])]),
    });
  }, {
    lockPath, env, signal, wait: false, priorityScope, offeredPublicationPreferences,
    ...(lock.timeoutMs !== undefined ? { timeoutMs: lock.timeoutMs === null ? Infinity : lock.timeoutMs } : {}),
    ...(lock.staleAfterMs !== undefined ? { staleAfterMs: lock.staleAfterMs === null ? Infinity : lock.staleAfterMs } : {}),
    ...(lock.pollIntervalMs !== undefined ? { pollIntervalMs: lock.pollIntervalMs } : {}),
    ...(lock.errorLabel !== undefined ? { errorLabel: lock.errorLabel } : {}),
  });
}

/** Standalone platform adapter. Linux capacity and queue custody are owned
 * by admission_client; inherited producers consume their parent's resources. */
export async function runWorkspaceBuildAdmissionWorker(argv) {
  if (argv.length === 1 && argv[0] === '--held-lock-probe') {
    process.exitCode = await hasInheritedPackageBuildCustody(process.env) ? 0 : 1;
    return;
  }
  const [mode, rawLocks, launcherPath, admissionClass, delimiter, command, ...args] = argv;
  if (!['--standalone', '--dev-startup', '--inherited-resources'].includes(mode) || delimiter !== '--' || !command) {
    throw new Error('Invalid workspace admission worker invocation');
  }
  const locks = parseLocks(rawLocks);
  if (mode === '--inherited-resources') assertInheritedWorkspaceBuildResources({ locks, env: process.env });
  if (mode === '--dev-startup') process.env.HAPPIER_WORKSPACE_BUILD_STARTUP = '1';
  if (mode === '--standalone' && process.platform === 'linux') {
    const { requiresTypeScriptAdmission } = await import('../../../../../scripts/workspaces/resolveTypeScriptCliInvocation.mjs');
    if (requiresTypeScriptAdmission({ env: process.env, platform: process.platform })) {
      throw new Error('A workspace build requiring native admission cannot use standalone execution');
    }
  }
  const cancellation = new AbortController();
  const interrupt = () => cancellation.abort();
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, interrupt);
  try {
    const run = async env => {
      cancellation.signal.throwIfAborted();
      const invocation = mode === '--dev-startup' && process.platform === 'linux'
        ? { command: '/bin/sh', args: [launcherPath, '--heavyweight-admission', '--class=' + admissionClass,
          '--machine=' + (env.HAPPIER_DEV_TARGET_EXECUTION === '1' ? 'worker' : 'local'),
          '--workspace-locks=' + JSON.stringify(locks), '--', command, ...args] }
        : mode === '--inherited-resources' && process.platform === 'linux'
        ? { command: '/bin/sh', args: [launcherPath, '--heavyweight-admission', '--require-inherited', '--class=' + admissionClass,
          '--machine=' + (env.HAPPIER_HEAVYWEIGHT_ADMISSION_MACHINE || 'local'), '--', command, ...args] }
        : process.platform === 'win32'
          ? (await import('../process/resolveCommandInvocation.mjs')).resolveCommandInvocation({ command, args, env })
          : { command, args };
      const result = await new Promise((resolveResult, reject) => {
        const child = spawnForegroundCommand(invocation.command, invocation.args, { env, signal: cancellation.signal,
          stdio: 'inherit', ownedProcessGroup: true,
          ...(invocation.windowsVerbatimArguments !== undefined ? { windowsVerbatimArguments: invocation.windowsVerbatimArguments } : {}) });
        child.once('error', reject);
        child.once('close', (status, signal) => resolveResult(getForegroundCommandResult(child, status, signal)));
      });
      process.exitCode = result.signal ? 128 + (constants.signals[result.signal] ?? 0) : result.status ?? 1;
    };
    // Native admission releases resource attempts while capacity is pending.
    // Never wrap its wait in a startup worker's publication lease.
    if (mode === '--inherited-resources' || (mode === '--dev-startup' && process.platform === 'linux')) await run(process.env);
    else await withWorkspaceBuildResources({ locks, env: process.env, signal: cancellation.signal }, run);
  } catch (error) {
    if (!cancellation.signal.aborted) throw error;
    process.exitCode = 130;
  } finally {
    for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.off(signal, interrupt);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  runWorkspaceBuildAdmissionWorker(process.argv.slice(2)).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
