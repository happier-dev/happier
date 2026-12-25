import { logger } from '@/ui/logger';
import type { ExecutionRunHeldChildJobs, HeldChildJobTerminal } from './heldChildJobs';

export type ExecutionRunControllerFailureSignal = Readonly<{
  promise: Promise<never>;
  readError: () => Error | null;
  fail: (error: Error) => void;
}>;

const NEVER_FAILURE_PROMISE = new Promise<never>(() => {});

export function failureSignal(): ExecutionRunControllerFailureSignal {
  let failedError: Error | null = null;
  let rejectFailure!: (error: Error) => void;

  const promise = new Promise<never>((_resolve, reject) => {
    rejectFailure = reject;
  });

  return {
    promise,
    readError: () => failedError,
    fail(error) {
      if (failedError) {
        return;
      }
      failedError = error;
      rejectFailure(error);
    },
  };
}

export function appendExecutionRunControllerHostBarrier(
  controller: { pendingHostBarrier?: Promise<void>; hostWorkPending?: boolean },
  nextBarrier: Promise<unknown> | (() => Promise<unknown>),
  onSettled?: () => void,
): Promise<void> {
  const startNext = async (): Promise<void> => {
    await (typeof nextBarrier === 'function' ? nextBarrier() : nextBarrier);
  };
  controller.hostWorkPending = true;
  const next = (controller.pendingHostBarrier ? controller.pendingHostBarrier.then(startNext) : startNext()).finally(() => {
    // A later append owns the whole remaining chain. An older completion must
    // neither announce idle nor wake replacement before that work settles.
    if (controller.pendingHostBarrier !== next) return;
    controller.hostWorkPending = false;
    onSettled?.();
  });
  // Nobody may be waiting for this turn. Its failure stays with the chain, and never ends the whole Session host.
  void next.catch(() => logger.warn('[EXECUTION RUN] The end of a turn could not be written', { code: 'execution_run_host_work_failed' }));
  return next;
}

export function readExecutionRunControllerHostBarrier(ctrl: Readonly<{
  pendingHostBarrier?: Promise<void>;
}>): Promise<void> | null {
  return ctrl.pendingHostBarrier ?? null;
}

export async function raceExecutionRunControllerFailure<T>(
  ctrl: Readonly<{
    failureSignal?: ExecutionRunControllerFailureSignal;
  }>,
  task: Promise<T>,
): Promise<T> {
  const failurePromise = ctrl.failureSignal?.promise ?? NEVER_FAILURE_PROMISE;
  return await Promise.race([task, failurePromise]);
}

/** Observe host publication and then, for bounded settlement, the child's own terminal event. */
export async function readExecutionRunControllerHeldChildTerminal(ctrl: Readonly<{
  heldChildJobs?: ExecutionRunHeldChildJobs;
  pendingHostBarrier?: Promise<void>;
  failureSignal?: ExecutionRunControllerFailureSignal;
}>): Promise<HeldChildJobTerminal | null> {
  const jobs = ctrl.heldChildJobs;
  if (!jobs) return null;
  const publication = readExecutionRunControllerHostBarrier(ctrl);
  if (publication) await publication;
  return raceExecutionRunControllerFailure(ctrl, jobs.nextTerminal());
}

export function throwIfExecutionRunControllerFailed(ctrl: Readonly<{
  failureSignal?: ExecutionRunControllerFailureSignal;
}>): void {
  const error = ctrl.failureSignal?.readError() ?? null;
  if (error) {
    throw error;
  }
}
