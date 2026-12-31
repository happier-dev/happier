import { setTimeout, clearTimeout } from 'node:timers';
import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import { classifyServerEndpointError } from '../client/classifyServerEndpointError';
type ProjectionWork = (signal: AbortSignal) => Promise<void>;

export type ConnectedServicesProjectionRetryScheduler = Readonly<{
  schedule(work: ProjectionWork, options?: Readonly<{ runImmediately?: boolean }>): void;
  cancel(): void;
  close(): void;
  waitForIdle(): Promise<void>;
  hasPendingWork(): boolean;
}>;

export function createConnectedServicesProjectionRetryScheduler(options: Readonly<{
  baseDelayMs?: number;
  maxDelayMs?: number;
  setTimer?: (callback: () => void, delayMs: number) => ReturnType<typeof setTimeout>;
  clearTimer?: (timer: ReturnType<typeof setTimeout>) => void;
}> = {}): ConnectedServicesProjectionRetryScheduler {
  const baseDelayMs = Math.max(1, Math.trunc(options.baseDelayMs ?? 1_000));
  const maxDelayMs = Math.max(baseDelayMs, Math.trunc(options.maxDelayMs ?? 30_000));
  const setTimer = options.setTimer ?? ((callback, delayMs) => setTimeout(callback, delayMs));
  const clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  let cancelTimer: (() => void) | null = null;
  let immediateRunQueued = false;
  let inFlight: Readonly<{
    epoch: number;
    controller: AbortController;
    promise: Promise<void>;
  }> | null = null;
  let attempt = 0;
  let epoch = 0;
  let latestWork: ProjectionWork | null = null;
  let latestWorkRunsImmediately = false;
  let closed = false;
  const idleWaiters = new Set<() => void>();

  const hasPendingWork = (): boolean => (
    cancelTimer !== null || immediateRunQueued || inFlight !== null || latestWork !== null
  );

  const resolveIdleWaiters = (): void => {
    if (hasPendingWork()) return;
    for (const resolve of idleWaiters) resolve();
    idleWaiters.clear();
  };

  const runLatest = (): void => {
    immediateRunQueued = false;
    if (inFlight || !latestWork) {
      resolveIdleWaiters();
      return;
    }

    const work = latestWork;
    latestWork = null;
    latestWorkRunsImmediately = false;
    const capturedEpoch = epoch;
    const controller = new AbortController();
    const promise = Promise.resolve().then(async () => await work(controller.signal));
    const currentRun = { epoch: capturedEpoch, controller, promise } as const;
    inFlight = currentRun;

    let retryAfterMs = 0;
    void promise.then(() => {
      if (capturedEpoch === epoch) attempt = 0;
    }).catch(error => {
      if (capturedEpoch !== epoch || controller.signal.aborted) return;
      retryAfterMs = classifyServerEndpointError(error, { allowMessageHeuristics: false }).retryAfterMs ?? 0;
      attempt += 1;
      if (!latestWork) latestWork = work;
      latestWorkRunsImmediately = false;
    }).finally(() => {
      if (inFlight === currentRun) inFlight = null;
      arm(retryAfterMs);
      resolveIdleWaiters();
    });
  };

  const arm = (retryAfterMs = 0): void => {
    if (closed || cancelTimer || immediateRunQueued || inFlight || !latestWork) return;
    if (latestWorkRunsImmediately && attempt === 0) {
      immediateRunQueued = true;
      queueMicrotask(runLatest);
      return;
    }
    const backoffMs = Math.min(maxDelayMs, baseDelayMs * (2 ** Math.min(attempt, 20)));
    const delayMs = Math.max(backoffMs, retryAfterMs);
    const capturedEpoch = epoch;
    const onDeadline = () => {
      cancelTimer = null;
      if (capturedEpoch !== epoch) {
        resolveIdleWaiters();
        return;
      }
      runLatest();
    };
    if (options.setTimer) {
      const timer = setTimer(onDeadline, delayMs);
      timer.unref?.();
      cancelTimer = () => clearTimer(timer);
    } else {
      cancelTimer = armDeadlineTimer(Date.now() + delayMs, onDeadline, { unref: true });
    }
  };

  return Object.freeze({
    schedule(work, scheduleOptions): void {
      if (closed) return;
      latestWork = work;
      latestWorkRunsImmediately ||= scheduleOptions?.runImmediately === true;
      arm();
    },
    cancel(): void {
      epoch += 1;
      cancelTimer?.();
      cancelTimer = null;
      immediateRunQueued = false;
      latestWork = null;
      latestWorkRunsImmediately = false;
      attempt = 0;
      inFlight?.controller.abort();
      resolveIdleWaiters();
    },
    close(): void {
      closed = true;
      epoch += 1;
      cancelTimer?.();
      cancelTimer = null;
      immediateRunQueued = false;
      latestWork = null;
      latestWorkRunsImmediately = false;
      attempt = 0;
      inFlight?.controller.abort();
      resolveIdleWaiters();
    },
    waitForIdle(): Promise<void> {
      if (!hasPendingWork()) return Promise.resolve();
      return new Promise((resolve) => idleWaiters.add(resolve));
    },
    hasPendingWork,
  });
}
