import { createRequire } from 'node:module';
import {
  execFileWithDeadline,
  isPidPresent,
  probeProcessGroupLiveness,
} from '@happier-dev/cli-common/process';
import { createProcessCensusReader, readProcessCensus, type ProcessCensusDependencies, type ProcessStartIdentity, type ProcessCensusSnapshot } from '@/processes/census/processCensus';
import { descendantsOf, indexCensus, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid } from '@/processes/tree/processTree';

import { resolveCliRuntimeAssetPath } from '@/packagedRuntime/assets/resolveCliRuntimeAssetPath';
import { taskkillWindowsProcessTree } from '@/subprocess/supervision/taskkillWindowsProcessTree';
import { isSessionHolderChild, isSessionHolderStreamProcess } from '@/subprocess/supervision/sessionHolderTags';

export type ProcessTreeRoot = Readonly<{
  pid?: number;
  start?: ProcessStartIdentity;
  exitCode?: number | null;
  signalCode?: NodeJS.Signals | null;
}>;
export type ProcessTreeOptions = Readonly<{
  graceMs?: number;
  firstSignal?: 'SIGHUP' | 'SIGINT' | 'SIGTERM' | 'SIGKILL';
  tree?: boolean;
  terminateWindowsTree?: typeof taskkillWindowsProcessTree;
  /** Retained caller custody fact; a missing/recycled root still refuses discovery. */
  ownedProcessGroup?: boolean;
  /** The whole group is the caller's own work (a service, a setup command): also end members whose parent has ended.
   * Never for Agents and terminals, where a person may leave a program running on purpose. */
  endsWholeProcessGroup?: boolean;
  untilExit?: AbortSignal;
}>;
export type ProcessTreeSnapshotAuthorization<T = boolean> = (snapshot: Extract<ProcessCensusSnapshot, { status: 'ok' }>,
  targets?: readonly Readonly<{ pid: number; start: ProcessStartIdentity }>[]) => T | Promise<T>;

export type ProcessTreeTerminationInput = Readonly<{
  targets: readonly Readonly<{ pid: number; start?: ProcessStartIdentity }>[];
  tree?: boolean;
  policy?: 'stop' | 'kill';
  rootKind?: 'pty' | 'service' | 'dev_server' | 'process';
  firstSignal?: 'SIGHUP' | 'SIGINT' | 'SIGTERM' | 'SIGKILL';
  graceMs?: number;
  containment?: Readonly<{ kind: 'linux_unit'; prefix: string }> | Readonly<{ kind: 'windows_job'; name: string }>
    | Readonly<{ kind: 'process_group'; pgid: number }>;
  /** Shared census for policy checks. Independent targets can return just the refused PIDs. */
  authorizeSnapshot?: ProcessTreeSnapshotAuthorization<boolean | Set<number>>;
  /** Current custody immediately before a signal. Containment signals have no individual target. */
  authorizeSignal?: (target?: Readonly<{ pid: number; start: ProcessStartIdentity }>) => boolean | Promise<boolean>;
  /** Runner lifecycle owns its existing grace/wait budget; this sends only the first signal. */
  waitForExit?: boolean;
  /** A process ended by force (POSIX) can take a while to exit on a busy computer: wait for that exit until this signal,
   * the caller's own deadline, ends the wait. */
  untilExit?: AbortSignal;
  /** Preserve a pre-exit tree for an existing root-first graceful lifecycle. */
  captureDescendants?: boolean;
  /** Preserve a retained tree for retry when descendants change during admission. */
  verifyDescendantsBeforeSignal?: boolean;
  /** Checkpoint admitted native identities before a signal can sever their ancestry. */
  retainBeforeSignal?: (targets: readonly Readonly<{ pid: number; start: ProcessStartIdentity }>[]) => Promise<void>;
}>;
export type ProcessTreeTerminationOutcome = Readonly<{
  pid: number;
  outcome: 'ended' | 'survived' | 'gone_before' | 'refused';
  reason?: string;
  freedBytes?: number;
}>;
export type ProcessTreeTerminationResult = Readonly<{
  status: 'complete' | 'incomplete' | 'unavailable';
  outcomes: readonly ProcessTreeTerminationOutcome[];
  capturedTargets?: readonly Readonly<{ pid: number; start: ProcessStartIdentity }>[];
}>;
export type ProcessTreeCapture = Readonly<{
  status: 'ok'; capturedAtMs: number;
  capturedTargets: readonly Readonly<{ pid: number; start: ProcessStartIdentity }>[];
}> | Readonly<{ status: 'unavailable' | 'refused'; reason: string }>;
type ProcessTreeAdapters = Readonly<{
  readProcessCensus: typeof readProcessCensus;
  indexCensus: typeof indexCensus;
  descendantsOf: typeof descendantsOf;
  protectedSet: typeof protectedSet;
  membersOfCgroup: typeof membersOfCgroup;
  membersOfJob: typeof membersOfJob;
  membersOfPgid: typeof membersOfPgid;
  execFileWithDeadline: typeof execFileWithDeadline;
  isPidPresent: typeof isPidPresent;
  probeProcessGroupLiveness: typeof probeProcessGroupLiveness;
  taskkillWindowsProcessTree: typeof taskkillWindowsProcessTree;
  terminateWindowsJob: (input: Readonly<{ jobName: string; timeoutMs?: number }>) => Promise<unknown>;
  platform?: NodeJS.Platform;
  kill?: (pid: number, signal: NodeJS.Signals) => unknown;
  wait?: (ms: number) => Promise<void>;
}>;

type ProcessTreeModule = {
  DEFAULT_PROCESS_TREE_GRACE_MS: number;
  createProcessTreeOwner(adapters: ProcessTreeAdapters): {
    terminateProcessTree(proc: ProcessTreeRoot, opts?: ProcessTreeOptions): Promise<void>;
    terminateTargets(input: ProcessTreeTerminationInput): Promise<ProcessTreeTerminationResult>;
    captureTargets(root: Readonly<{ pid: number; start?: ProcessStartIdentity }>): Promise<ProcessTreeCapture>;
    captureEndedGroup(pgid: number): Promise<readonly Readonly<{ pid: number; start: ProcessStartIdentity }>[]>;
  };
};

// One shipped CJS owner is consumed by both the CLI and its surviving terminal
// launcher. It is a large self-contained bundle in packaged builds, so every
// process that imports this module loads it only when it first needs the owner.
let moduleOwner: ProcessTreeModule | undefined;
function loadModuleOwner(): ProcessTreeModule {
  moduleOwner ??= createRequire(import.meta.url)(resolveCliRuntimeAssetPath('scripts', 'process_tree.cjs')) as ProcessTreeModule;
  return moduleOwner;
}

const adapters: ProcessTreeAdapters = {
  readProcessCensus, indexCensus, descendantsOf, protectedSet, membersOfCgroup, membersOfJob, membersOfPgid, execFileWithDeadline, isPidPresent, probeProcessGroupLiveness, taskkillWindowsProcessTree,
  terminateWindowsJob: input => terminateWindowsJob(input),
};

async function terminateWindowsJob(input: Readonly<{ jobName: string; timeoutMs?: number }>,
  terminate?: (input: Readonly<{ jobName: string; timeoutMs: number }>) => Promise<unknown>) {
  const custody = await import('@/subprocess/supervision/processCustody');
  // Keep the custody owner's budget at the native boundary, including injected
  // platform adapters. Linux internal stop never needs Account configuration.
  const request = { ...input, timeoutMs: input.timeoutMs ?? custody.CUSTODY_TERMINATE_TIMEOUT_MS };
  if (terminate) return await terminate(request);
  const executablePath = custody.resolveProcessCustodySupportExecutable('win32');
  if (!executablePath) return 'unavailable';
  return await custody.terminateProcessCustodyByJob({ executablePath, ...request });
}
let defaultOwner: ReturnType<ProcessTreeModule['createProcessTreeOwner']> | undefined;
function getDefaultOwner() {
  defaultOwner ??= loadModuleOwner().createProcessTreeOwner(adapters);
  return defaultOwner;
}

/** Observation-only native identities, for existing root/owner lifecycle retention. */
export async function captureProcessTree(root: Readonly<{ pid: number; start?: ProcessStartIdentity }>): Promise<ProcessTreeCapture> {
  return await getDefaultOwner().captureTargets(root);
}

/** The programs a root that has just ended left in the group it led (POSIX). */
export async function captureEndedProcessGroup(pgid: number): Promise<readonly Readonly<{ pid: number; start: ProcessStartIdentity }>[]> {
  return await getDefaultOwner().captureEndedGroup(pgid);
}

/** Let an owned root finish its shutdown before its captured descendants are stopped. */
export async function waitForGracefulRootExitBeforeTreeStop(input: Readonly<{
  target: ProcessTreeTerminationInput['targets'][number] | undefined;
  exited: Promise<unknown>;
  graceMs?: number;
}>): Promise<Readonly<{ requested: ProcessTreeTerminationResult; graceElapsed: boolean }>> {
  const requested = await terminateProcessTree({
    targets: input.target ? [input.target] : [],
    tree: false, captureDescendants: true, waitForExit: false,
  });
  if (requested.status === 'unavailable' || requested.outcomes.some(row => row.outcome === 'refused')) {
    return { requested, graceElapsed: false };
  }
  if (input.graceMs === undefined) {
    await input.exited;
    return { requested, graceElapsed: false };
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const graceElapsed = await Promise.race([
      input.exited.then(() => false),
      new Promise<boolean>(resolve => { timer = setTimeout(() => resolve(true), input.graceMs); }),
    ]);
    return { requested, graceElapsed };
  } finally { clearTimeout(timer); }
}

/** System adapters use the same owner with their OS boundaries, never another signal loop. */
export function createProcessTreeTerminator(input: Readonly<{
  platform?: NodeJS.Platform;
  kill?: (pid: number, signal: NodeJS.Signals) => unknown;
  wait?: (ms: number) => Promise<void>;
  censusDependencies?: ProcessCensusDependencies;
  terminateWindowsJob?: (input: Readonly<{ jobName: string; timeoutMs: number }>) => Promise<unknown>;
  terminateWindowsTree?: typeof taskkillWindowsProcessTree;
}> = {}): (input: ProcessTreeTerminationInput) => Promise<ProcessTreeTerminationResult> {
  // A caller constructs its terminator with the object it owns; the owner loads on first termination.
  let adapted: ReturnType<ProcessTreeModule['createProcessTreeOwner']> | undefined;
  const createAdapted = () => loadModuleOwner().createProcessTreeOwner({ ...adapters,
    ...(input.platform ? { platform: input.platform } : {}),
    ...(input.kill ? { kill: input.kill } : {}),
    ...(input.wait ? { wait: input.wait } : {}),
    ...(input.terminateWindowsJob ? { terminateWindowsJob: (job: Parameters<ProcessTreeAdapters['terminateWindowsJob']>[0]) =>
      terminateWindowsJob(job, input.terminateWindowsJob) } : {}),
    ...(input.terminateWindowsTree ? { taskkillWindowsProcessTree: input.terminateWindowsTree } : {}),
    ...(input.censusDependencies ? { readProcessCensus: createProcessCensusReader(input.censusDependencies) } : {}),
  });
  return async (termination) => {
    adapted ??= createAdapted();
    return await adapted.terminateTargets(termination);
  };
}

export function terminateProcessTree(input: ProcessTreeTerminationInput): Promise<ProcessTreeTerminationResult>;
export function terminateProcessTree(proc: ProcessTreeRoot, opts?: ProcessTreeOptions): Promise<void>;
export async function terminateProcessTree(proc: ProcessTreeRoot | ProcessTreeTerminationInput, opts?: ProcessTreeOptions): Promise<void | ProcessTreeTerminationResult> {
  if (isSessionHolderStreamProcess(proc)) {
    await proc.terminateTree(opts?.graceMs ?? loadModuleOwner().DEFAULT_PROCESS_TREE_GRACE_MS);
    return;
  }
  if (isSessionHolderChild(proc)) {
    if (proc.target || proc.windowsJob) {
      await proc.terminateGroup({ graceMs: opts?.graceMs ?? loadModuleOwner().DEFAULT_PROCESS_TREE_GRACE_MS,
        ...(opts?.firstSignal ? { firstSignal: opts.firstSignal } : {}) });
      return;
    }
    // A local holder publishes its Agent PID asynchronously. Attachment also
    // settles on startup failure, when there's no PID for the terminator.
    if (proc.pid === undefined) await proc.attached;
  }
  try {
    if ('targets' in proc) return await getDefaultOwner().terminateTargets(proc);
    await getDefaultOwner().terminateProcessTree(proc, opts);
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'plugin_exec_termination_incomplete') {
      const { logger } = await import('@/ui/logger');
      // The CJS owner attaches its structured result; project categories without native identities.
      const result = 'result' in error ? error.result as Partial<ProcessTreeTerminationResult> : undefined;
      logger.infoFile('[process-tree] Owned process cleanup could not be verified', {
        code: 'plugin_exec_termination_incomplete',
        outcomes: [...new Set(result?.outcomes?.map(row => row.outcome) ?? [])],
        reasons: [...new Set(result?.outcomes?.flatMap(row => row.reason ? [row.reason] : []) ?? [])],
      });
    }
    throw error;
  }
}

/** One owned handle shares its current attempt, retains success, and permits retry after failure. */
export function createProcessTreeStopper(
  terminate: (options?: ProcessTreeOptions) => Promise<void>,
): Readonly<{
  stop(options?: ProcessTreeOptions): Promise<void>;
  readonly currentAttempt: Promise<void> | null;
}> {
  let termination: Promise<void> | null = null;
  return {
    get currentAttempt() { return termination; },
    stop(options) {
      if (!termination) {
        const attempt = Promise.resolve().then(() => terminate(options));
        const guardedAttempt = attempt.catch((error) => {
          if (termination === guardedAttempt) termination = null;
          throw error;
        });
        termination = guardedAttempt;
      }
      return termination;
    },
  };
}
