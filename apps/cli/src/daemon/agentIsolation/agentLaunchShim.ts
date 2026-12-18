import { constants } from 'node:fs';
import { access, lstat, mkdir, readdir, readFile, realpath, rm, rmdir, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { Readable, type Writable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { userInfo } from 'node:os';
import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
import { classifySpawnFailure } from '@/processes/spawnFailure/classifySpawnFailure';
import { isCanonicalConnectedServiceMaterializedRoot,
  ensurePrivateConnectedServiceMaterializedRoot } from '../connectedServices/materialize/privateMaterializedRoot';
import { writeBytesAtomic } from '../../utils/fs/writeJsonAtomic';
import { parseAgentLaunchPayload, type AgentLaunchPayload,
  type AgentLaunchCwdResolution, type AgentLaunchCwdResolutionResult, type AgentLaunchOperationCleanup } from './agentLaunchFrame';
import { prepareAgentLaunchNativeHome } from './agentLaunchNativeHome';
import { createBestEffortCleanupDirectory } from '../connectedServices/materialization/materializer';
import { grantExactUidPathAccess } from '@/utils/fs/unixPathAccess';
import { prepareAgentLaunchIdentityCache, retireAgentLaunchOperationRuntime, resolveAgentLaunchNativeEnvironment } from './agentLaunchRuntimeFs';
import { AgentLaunchDiagnosticError, type AgentLaunchFailure, type AgentLaunchFailureStage } from './agentLaunchDiagnostics';

// Aligned with canonical DEFAULT_PROCESS_TREE_GRACE_MS in apps/cli/scripts/process_tree.cjs
// without pulling daemon/packagedRuntime into the slim agent-launch bundle.
const DEFAULT_PROCESS_TREE_GRACE_MS = 1_000;
const DESCENDANT_POLL_INTERVAL_MS = 25;
const PROCFS_IO_CONCURRENCY = 8;

type LinuxPidTarget = Readonly<{ pid: number; startTicks: string | null }>;

export type LinuxProcfsIo = Readonly<{
  readDir(path: string): Promise<readonly string[]>;
  readText(path: string): Promise<string>;
}>;

const DEFAULT_LINUX_PROCFS_IO: LinuxProcfsIo = {
  readDir: (path) => readdir(path),
  readText: (path) => readFile(path, 'utf8'),
};

async function mapWithBoundedConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  if (items.length === 0) return [];
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  const runWorker = async (): Promise<void> => {
    for (;;) {
      const index = nextIndex;
      if (index >= items.length) return;
      nextIndex += 1;
      results[index] = await worker(items[index]!);
    }
  };
  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

async function readLinuxPidStartTicks(
  pid: number,
  readText: (path: string) => Promise<string> = DEFAULT_LINUX_PROCFS_IO.readText,
): Promise<Readonly<{ live: boolean; startTicks: string | null }>> {
  try {
    const statText = await readText(`/proc/${pid}/stat`);
    const closeParen = statText.lastIndexOf(')');
    if (closeParen < 0) return { live: false, startTicks: null };
    const fields = statText.slice(closeParen + 2).trim().split(/\s+/u);
    const state = fields[0];
    if (state === 'Z' || state === 'X') return { live: false, startTicks: null };
    return { live: true, startTicks: fields[19] ?? null };
  } catch {
    return { live: false, startTicks: null };
  }
}

export async function collectLinuxDescendantTargets(
  rootPid: number,
  io: LinuxProcfsIo = DEFAULT_LINUX_PROCFS_IO,
): Promise<LinuxPidTarget[]> {
  const seen = new Set<number>([rootPid]);
  const order: number[] = [];
  let frontier: number[] = [rootPid];

  while (frontier.length > 0) {
    const tasksByPid = await mapWithBoundedConcurrency(
      frontier,
      PROCFS_IO_CONCURRENCY,
      (pid) => io.readDir(`/proc/${pid}/task`).catch(() => [] as readonly string[]),
    );
    const taskPaths: string[] = [];
    for (let i = 0; i < frontier.length; i += 1) {
      const pid = frontier[i]!;
      for (const tid of tasksByPid[i]!) {
        if (!/^\d+$/u.test(tid)) continue;
        taskPaths.push(`/proc/${pid}/task/${tid}/children`);
      }
    }
    const childrenOutputs = await mapWithBoundedConcurrency(
      taskPaths,
      PROCFS_IO_CONCURRENCY,
      (path) => io.readText(path).catch(() => ''),
    );
    const nextFrontier: number[] = [];
    for (const children of childrenOutputs) {
      const trimmed = children.trim();
      if (!trimmed) continue;
      for (const token of trimmed.split(/\s+/u)) {
        if (!/^\d+$/u.test(token)) continue;
        const childPid = Number(token);
        if (!Number.isSafeInteger(childPid) || childPid <= 0 || seen.has(childPid)) continue;
        seen.add(childPid);
        order.push(childPid);
        nextFrontier.push(childPid);
      }
    }
    frontier = nextFrontier;
  }

  const reversed = order.reverse();
  const observedList = await mapWithBoundedConcurrency(
    reversed,
    PROCFS_IO_CONCURRENCY,
    (descPid) => readLinuxPidStartTicks(descPid, io.readText),
  );
  const targets: LinuxPidTarget[] = [];
  for (let i = 0; i < reversed.length; i += 1) {
    const observed = observedList[i]!;
    if (observed.live) targets.push({ pid: reversed[i]!, startTicks: observed.startTicks });
  }
  return targets;
}

async function isTrackedTargetStillLive(target: LinuxPidTarget): Promise<boolean> {
  const current = await readLinuxPidStartTicks(target.pid);
  if (!current.live) return false;
  if (target.startTicks !== null && current.startTicks !== null && current.startTicks !== target.startTicks) {
    return false;
  }
  return true;
}

function trySignalPid(pid: number, signal: NodeJS.Signals): void {
  try { process.kill(pid, signal); } catch { /* Already exited or unreachable. */ }
}

/** Pure Linux child-tree stopper for the RunAs terminal path (zero daemon/configuration imports). */
async function terminateNativeChildTree(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid || child.exitCode !== null || child.signalCode !== null) return;
  const trackedDescendants = new Map<number, LinuxPidTarget>();
  const initialDescendants = await collectLinuxDescendantTargets(pid);
  for (const target of initialDescendants) {
    trackedDescendants.set(target.pid, target);
    trySignalPid(target.pid, 'SIGTERM');
  }
  trySignalPid(pid, 'SIGTERM');

  const isChildExited = () => child.exitCode !== null || child.signalCode !== null;
  const anyTrackedDescendantLive = async (): Promise<boolean> => {
    const targets = [...trackedDescendants.values()];
    for (let offset = 0; offset < targets.length; offset += PROCFS_IO_CONCURRENCY) {
      const batch = targets.slice(offset, offset + PROCFS_IO_CONCURRENCY);
      const statuses = await Promise.all(batch.map((target) => isTrackedTargetStillLive(target)));
      if (statuses.some(Boolean)) return true;
    }
    return false;
  };

  if (isChildExited() && !(await anyTrackedDescendantLive())) return;

  const deadline = Date.now() + DEFAULT_PROCESS_TREE_GRACE_MS;
  await new Promise<void>((resolveWait) => {
    let settled = false;
    let pollTimer: NodeJS.Timeout | undefined;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(graceTimer);
      if (pollTimer) clearTimeout(pollTimer);
      child.off('exit', onChildSettled);
      child.off('close', onChildSettled);
      resolveWait();
    };
    const checkRemaining = () => {
      if (settled) return;
      if (!isChildExited()) return;
      if (trackedDescendants.size === 0) {
        finish();
        return;
      }
      void anyTrackedDescendantLive().then((alive) => {
        if (settled) return;
        if (!alive) {
          finish();
          return;
        }
        const remainingMs = deadline - Date.now();
        if (remainingMs <= 0) {
          finish();
          return;
        }
        pollTimer = setTimeout(checkRemaining, Math.min(DESCENDANT_POLL_INTERVAL_MS, remainingMs));
        pollTimer.unref();
      });
    };
    const onChildSettled = () => { checkRemaining(); };
    const graceTimer = setTimeout(finish, DEFAULT_PROCESS_TREE_GRACE_MS);
    graceTimer.unref();
    child.once('exit', onChildSettled);
    child.once('close', onChildSettled);
    if (isChildExited()) checkRemaining();
  });

  if (!isChildExited()) {
    for (const target of await collectLinuxDescendantTargets(pid)) {
      if (!trackedDescendants.has(target.pid)) trackedDescendants.set(target.pid, target);
    }
  }
  const remainingTargets = [...trackedDescendants.values()];
  const liveStatuses = await mapWithBoundedConcurrency(
    remainingTargets,
    PROCFS_IO_CONCURRENCY,
    (target) => isTrackedTargetStillLive(target),
  );
  for (let i = 0; i < remainingTargets.length; i += 1) {
    if (liveStatuses[i]) {
      trySignalPid(remainingTargets[i]!.pid, 'SIGKILL');
    }
  }
  if (!isChildExited()) {
    trySignalPid(pid, 'SIGKILL');
  }
}

async function prepareNativeSocketDirectory(payload: AgentLaunchPayload): Promise<() => Promise<void>> {
  const directory = payload.nativeSocketDirectory;
  if (!directory) return async () => {};
  await mkdir(directory.path, { mode: 0o700 }).catch((error: unknown) => {
    if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
  });
  const entry = await lstat(directory.path);
  if (!entry.isDirectory() || entry.isSymbolicLink() || entry.uid !== process.getuid?.()
    || (entry.mode & 0o777) !== 0o700) throw new AgentLaunchMaterialError();
  const cleanup = async () => { await rm(directory.path, { recursive: true, force: true }); };
  try {
    // Codex accepts a native-owned alias parent without group/other write.
    // Host traversal is sufficient for lstat(alias); its target stays private.
    await grantExactUidPathAccess({ path: directory.path, uid: directory.daemonUid, access: '--x', directory: true });
    return cleanup;
  } catch (error) { await cleanup(); throw error; }
}

export class AgentLaunchMaterialError extends Error {
  readonly code = 'agent_launch_material_invalid';
  constructor() { super('agent_launch_material_invalid'); }
}

async function assertMaterialParent(home: string, path: string): Promise<void> {
  if (!await isCanonicalConnectedServiceMaterializedRoot({ baseDir: home, rootDir: dirname(path), allowMissing: true })) {
    throw new AgentLaunchMaterialError();
  }
}

async function prepareAgentLaunchMaterials(input: AgentLaunchPayload, agentHome: string) {
  let payload: AgentLaunchPayload;
  try { payload = parseAgentLaunchPayload(input); } catch { throw new AgentLaunchMaterialError(); }
  const home = await realpath(agentHome);
  if (payload.runtimeHome !== resolve(payload.runtimeHome)
    || !await isCanonicalConnectedServiceMaterializedRoot({ baseDir: home, rootDir: payload.runtimeHome, allowMissing: true })) {
    throw new AgentLaunchMaterialError();
  }
  // Validate every selected destination before creating or publishing anything.
  // Provider-owned state is neither enumerated nor replaced by this projection.
  const uid = process.getuid?.();
  const entries = await Promise.all(payload.selectedMaterials.map(async file => {
    const path = join(payload.runtimeHome, file.relativePath);
    await assertMaterialParent(home, path);
    const current = await lstat(path).catch((error: unknown) => {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    });
    if (current && (!current.isFile() || current.isSymbolicLink() || uid !== undefined && current.uid !== uid)) {
      throw new AgentLaunchMaterialError();
    }
    return { path, current, bytes: Buffer.from(file.contentBase64, 'base64') };
  }));
  // Finish directory ownership/privacy admission before cleanup can acquire
  // selected bytes. A directory refusal must retain all preexisting files.
  await prepareAgentLaunchNativeHome(payload.runtimeHome);
  const uniqueMaterialDirs = new Set<string>();
  for (const entry of entries) uniqueMaterialDirs.add(dirname(entry.path));
  for (const dir of uniqueMaterialDirs) await ensurePrivateConnectedServiceMaterializedRoot(dir);
  return { payload, entries };
}

async function publishPreparedAgentLaunchMaterials({ entries }: Awaited<ReturnType<typeof prepareAgentLaunchMaterials>>): Promise<void> {
  await Promise.all(entries.map(async (entry) => {
    if (entry.current && (entry.current.mode & 0o777) === 0o600 && entry.bytes.equals(await readFile(entry.path))) return;
    await writeBytesAtomic(entry.path, entry.bytes);
  }));
}

/** The existing materialization lease supplies this complete, selected projection. */
export async function publishAgentLaunchMaterials(input: AgentLaunchPayload, agentHome: string): Promise<void> {
  await publishPreparedAgentLaunchMaterials(await prepareAgentLaunchMaterials(input, agentHome));
}

/** The command has already verified the OS identity against the retained binding. */
const nativeCwdFileSystem = { realpath, stat, access };

function isLexicallyInsideRoot(root: string, candidate: string): boolean {
  const rel = relative(resolve(root), resolve(candidate));
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
}

function isMissingRootErrno(error: unknown): boolean {
  const code = error && typeof error === 'object' ? (error as NodeJS.ErrnoException).code : undefined;
  return code === 'ENOENT' || code === 'ENOTDIR';
}

export async function resolveAgentLaunchCwd(input: AgentLaunchCwdResolution, signal: AbortSignal,
  fileSystem: typeof nativeCwdFileSystem = nativeCwdFileSystem): Promise<AgentLaunchCwdResolutionResult> {
  let cwd: string;
  try {
    cwd = await fileSystem.realpath(input.cwd);
    if (!(await fileSystem.stat(cwd)).isDirectory()) return { status: 'unavailable', reason: 'cwd_unavailable' };
    await fileSystem.access(cwd, constants.X_OK);
  } catch {
    return { status: 'unavailable', reason: 'cwd_unavailable' };
  }
  signal.throwIfAborted();
  const rootOutcomes = await Promise.all(input.workspaceRoots.map(async (root, rootIndex) => {
    try {
      return { ok: true as const, resolved: await fileSystem.realpath(root) };
    } catch (error) {
      const lexicalMatch = isLexicallyInsideRoot(root, input.cwd) || isLexicallyInsideRoot(root, cwd);
      if (!lexicalMatch && isMissingRootErrno(error)) {
        return { ok: true as const, resolved: null as string | null, missingIndex: rootIndex };
      }
      return { ok: false as const, rootIndex };
    }
  }));
  signal.throwIfAborted();
  const workspaceRoots: Array<string | null> = [];
  let resolvedRootCount = 0;
  let firstMissingRootIndex: number | undefined;
  for (const outcome of rootOutcomes) {
    if (!outcome.ok) {
      return { status: 'unavailable', reason: 'root_unavailable', rootIndex: outcome.rootIndex };
    }
    workspaceRoots.push(outcome.resolved);
    if (outcome.resolved !== null) {
      resolvedRootCount += 1;
    } else {
      firstMissingRootIndex ??= outcome.missingIndex;
    }
  }
  if (input.workspaceRoots.length > 0 && resolvedRootCount === 0) {
    return { status: 'unavailable', reason: 'root_unavailable', rootIndex: firstMissingRootIndex ?? 0 };
  }
  return { status: 'resolved', cwd, workspaceRoots };
}

export async function executeAgentLaunchPayload(input: AgentLaunchPayload | AgentLaunchOperationCleanup, io: Readonly<{
  agentHome: string; input: Readable; stdout: Writable; stderr: Writable; signal?: AbortSignal;
  /** Actual process terminal only; the fixed RunAs shim derives this from isTTY. */
  terminal?: Readonly<{ accepted(): void; operationRuntimeRetired?(): void }>;
}>): Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>> {
  if (io.signal?.aborted) throw new AgentLaunchDiagnosticError({ stage: 'caller_cancelled' });
  if ('action' in input) {
    await retireAgentLaunchOperationRuntime(await realpath(io.agentHome), input.runtimeHome);
    return { code: 0, signal: null };
  }
  const prepared = await prepareAgentLaunchMaterials(input, io.agentHome);
  const payload = prepared.payload;
  // Validation grants cleanup custody before the first selected write. Refused
  // destinations never gain it, while partial publication remains covered.
  // This finally runs as the Agent identity; the daemon never writes/removes Agent-owned material.
  const cleanupMaterial = createBestEffortCleanupDirectory(payload.runtimeHome, async root => {
    const home = await realpath(io.agentHome);
    // Selected files are launch material even when they live beside retained
    // native resume state. Unlink only those exact files, never the native tree.
    await Promise.all(payload.selectedMaterials.map(async (file) => {
      const path = join(root, file.relativePath);
      await assertMaterialParent(home, path);
      await rm(path, { force: true });
    }));
    if (payload.selectedMaterials.some(file => file.relativePath.startsWith('files/'))) {
      // Another invocation may share the retained runtime Home. Empty-only
      // removal cannot consume its selected files or primary Session context.
      await assertMaterialParent(home, join(root, 'files/entry'));
      await rmdir(join(root, 'files')).catch((error: unknown) => {
        if (!['ENOENT', 'ENOTEMPTY', 'EEXIST'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      });
    }
  }, { failureMode: 'reject' });
  let executionFailure: unknown;
  let cleanupNativeSocketDirectory = async () => {};
  try {
    const cacheHome = await prepareAgentLaunchIdentityCache(await realpath(io.agentHome));
    await publishPreparedAgentLaunchMaterials(prepared);
    cleanupNativeSocketDirectory = await prepareNativeSocketDirectory(payload);
    if (payload.accountSettingsApplication) {
      const { applyAgentLaunchAccountSettings } = await import('./agentLaunchAccountSettings');
      await applyAgentLaunchAccountSettings(payload, io.signal);
    }
    if (io.signal?.aborted) throw new AgentLaunchDiagnosticError({ stage: 'caller_cancelled' });
    const identity = userInfo();
    const scopedEnvironment = { ...resolveAgentLaunchNativeEnvironment(payload.runtimeHome), ...payload.environment,
      HOME: io.agentHome, USER: identity.username, LOGNAME: identity.username, SHELL: '/bin/sh',
      XDG_CACHE_HOME: cacheHome };
    const environment = payload.unsetEnvKeys?.length
      ? stripUnsetEnvironmentVariables(scopedEnvironment, payload.unsetEnvKeys, undefined, payload.preserveEnvKeys)
      : scopedEnvironment;
    if (io.terminal) {
      // Framing has finished. Close Node's duplicated TTY read handle while
      // the shim is still foreground; fd 0 remains available for inheritance.
      // Closing it at process teardown would restore termios from a background
      // group after shell job control, stopping the shim with SIGTTOU.
      io.input.destroy();
      // The payload shares the actual foreground terminal. Pipes would lose
      // isatty, job control and kernel window-size propagation.
      const mask = process.umask(0o002);
      const child = (() => {
        try { return spawn(payload.executable, [...payload.args], { cwd: payload.cwd, env: environment,
          stdio: 'inherit', detached: false }); }
        catch (error) { throw new AgentLaunchDiagnosticError({ stage: 'exec', errno: classifySpawnFailure(error).errno }); }
        finally { process.umask(mask); }
      })();
      let stop: Promise<void> | undefined;
      const interrupt = () => {
        if (child.pid && !stop) {
          stop = terminateNativeChildTree(child);
          // Preserve the failure for the awaited custody settlement below.
          void stop.catch(() => undefined);
        }
      };
      io.signal?.addEventListener('abort', interrupt, { once: true });
      if (io.signal?.aborted) interrupt();
      try {
        const result = await new Promise<Readonly<{ code: number | null; signal: NodeJS.Signals | null }>>((resolve, reject) => {
          child.once('error', error => reject(new AgentLaunchDiagnosticError({ stage: 'exec', errno: classifySpawnFailure(error).errno })));
          child.once('spawn', () => { io.terminal!.accepted(); });
          child.once('exit', (code, signal) => resolve({ code, signal }));
        });
        await stop;
        return result;
      } finally {
        io.signal?.removeEventListener('abort', interrupt);
        await stop;
      }
    }
    const [{ spawnSupervisedPluginProcess }, { createAgentLaunchStderr }] = await Promise.all([
      import('../../plugins/runtime/exec/processSupervisor'),
      import('./agentLaunchStderr'),
    ]);
    if (io.signal?.aborted) throw new AgentLaunchDiagnosticError({ stage: 'caller_cancelled' });
    const mask = process.umask(0o002);
    const supervised = (() => {
      try {
        return spawnSupervisedPluginProcess({ command: payload.executable, args: payload.args, cwd: payload.cwd,
          env: environment, signals: io.signal ? [io.signal] : [], spawnOptions: { detached: true },
          // Protocol stdout stays binary. The shim owns one redacted stderr
          // tail; forwarding noise would bury its failure in outer head capture.
          maxStdoutBytes: 0, maxStderrBytes: 0 });
      } catch (error) { throw new AgentLaunchDiagnosticError({ stage: 'exec', errno: classifySpawnFailure(error).errno }); }
      finally { process.umask(mask); }
    })();
    const stderr = createAgentLaunchStderr(payload);
    let firstFailure: AgentLaunchFailure | undefined;
    const record = (failure: AgentLaunchFailure) => { firstFailure ??= failure; };
    const cancelled = () => record({ stage: 'caller_cancelled' });
    const execFailed = (error: unknown) => record({ stage: 'exec', errno: classifySpawnFailure(error).errno });
    const exited = (exitCode: number | null, signal: NodeJS.Signals | null) => {
      if (exitCode !== 0 || signal) record({ stage: 'child_exit', exitCode, signal });
    };
    supervised.child.once('error', execFailed);
    supervised.child.once('exit', exited);
    io.signal?.addEventListener('abort', cancelled, { once: true });
    if (io.signal?.aborted) cancelled();
    const pipe = (stage: AgentLaunchFailureStage, work: Promise<void>) => work.catch(async () => {
      // A child exit can close stdin before its exit event is delivered. That
      // shutdown is a consequence; retain the native exit rather than EPIPE.
      if (stage !== 'stdin' || supervised.child.exitCode === null && supervised.child.signalCode === null) record({ stage });
      await supervised.dispose();
    });
    try {
      // The supervisor already observes output, making these streams flowing.
      // Attach forwarding before yielding: Bun can deliver a finite child's
      // output before the spawn continuation runs, and zero-byte capture drops it.
      const output = [
        pipe('stdout', pipeline(supervised.child.stdout, io.stdout, { end: false })),
        pipe('stderr', pipeline(supervised.child.stderr, stderr.stream)),
      ];
      // Keep stdin behind native cwd/exec admission so a failed spawn retains
      // its initiating exec diagnostic rather than consequent input shutdown.
      try { await once(supervised.child, 'spawn'); }
      catch { throw new AgentLaunchDiagnosticError(firstFailure ?? { stage: 'exec' }); }
      const [result] = await Promise.all([
        supervised.handle.wait(),
        pipe('stdin', pipeline(io.input, supervised.child.stdin)),
        ...output,
      ]);
      const observed = result.termination.observed;
      const tail = stderr.readTail();
      if (firstFailure) {
        const diagnostic = new AgentLaunchDiagnosticError(firstFailure, tail);
        if (firstFailure.stage !== 'child_exit') throw diagnostic;
        // A native nonzero exit is still a process result for readiness/finite
        // callers. Retain its diagnostic if subsequent material cleanup fails.
        executionFailure = diagnostic;
        try { await pipeline(Readable.from([`${diagnostic.message}\n`]), io.stderr, { end: false }); }
        catch { throw diagnostic; }
      } else if (tail) {
        try { await pipeline(Readable.from([tail]), io.stderr, { end: false }); }
        catch { throw new AgentLaunchDiagnosticError({ stage: 'stderr' }, tail); }
      }
      if (observed.kind === 'exit') return { code: observed.exitCode, signal: null };
      // This host supervisor observes Node child signals; the portable SDK widens their type.
      if (observed.kind === 'signal') return { code: null, signal: observed.signal as NodeJS.Signals };
      throw Object.assign(new Error('agent_launch_transport_unavailable'), { code: 'agent_launch_transport_unavailable' });
    } finally {
      io.signal?.removeEventListener('abort', cancelled);
      supervised.child.off('error', execFailed);
      supervised.child.off('exit', exited);
      try { await supervised.dispose(); } finally { stderr.close(); }
    }
  } catch (error) {
    executionFailure = error;
    throw error;
  } finally {
    const cleanupFailures: unknown[] = [];
    let operationRuntimeRetired = false;
    await cleanupMaterial().catch((error: unknown) => { cleanupFailures.push(error); });
    await cleanupNativeSocketDirectory().catch((error: unknown) => { cleanupFailures.push(error); });
    if (payload.retireOperationRuntime === true) {
      await realpath(io.agentHome)
        .then(home => retireAgentLaunchOperationRuntime(home, payload.runtimeHome))
        .then(() => { operationRuntimeRetired = true; })
        .catch((error: unknown) => { cleanupFailures.push(error); });
    }
    if (cleanupFailures.length) {
      if (executionFailure instanceof AgentLaunchDiagnosticError) {
        // Secondary cleanup must not replace the initiating native diagnostic.
        // Retain its failures as a cause; only the redacted preview is public.
        executionFailure.cause = new AggregateError(cleanupFailures, 'Agent launch cleanup failed');
        throw executionFailure;
      }
      if (executionFailure !== undefined) throw new AggregateError([executionFailure, ...cleanupFailures], 'Agent launch and cleanup failed');
      if (cleanupFailures.length === 1) throw cleanupFailures[0];
      throw new AggregateError(cleanupFailures, 'Agent launch cleanup failed');
    }
    if (operationRuntimeRetired) {
      io.terminal?.operationRuntimeRetired?.();
    }
  }
}
