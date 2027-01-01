import { armDeadlineTimer } from '@happier-dev/protocol/common/deadlineTimer';
import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

type ObservationDeadline = NonNullable<WorkflowProgressEnvelopeV1['observationDeadline']>;

type PausableWorkflowDeadline = Readonly<{
  signal: AbortSignal;
  expired(): boolean;
  resume(initialMs?: number): number | undefined;
  pause(): number | undefined;
  stop(): void;
}>;

/** Count only the time between resume and pause, using a monotonic clock. */
export function createPausableWorkflowDeadline(reason: string): PausableWorkflowDeadline {
  const controller = new AbortController();
  let remainingMs: number | undefined;
  let end = 0;
  let cancelTimer: (() => void) | undefined;
  const expire = () => controller.abort(new Error(reason));
  const stop = () => {
    cancelTimer?.();
    cancelTimer = undefined;
  };
  const expired = () => {
    if (cancelTimer && performance.now() >= end) expire();
    return controller.signal.aborted;
  };
  return {
    signal: controller.signal,
    expired,
    resume(initialMs = remainingMs) {
      if (initialMs === undefined || cancelTimer || controller.signal.aborted) return;
      if (initialMs <= 0) {
        expire();
        return;
      }
      end = performance.now() + initialMs;
      cancelTimer = armDeadlineTimer(end, expire, { unref: true, now: () => performance.now() });
      return initialMs;
    },
    pause() {
      if (!cancelTimer || expired()) return;
      remainingMs = end - performance.now();
      stop();
      return remainingMs;
    },
    stop,
  };
}

export type WorkflowObservationClock = Readonly<{
  signal: AbortSignal;
  expired(): boolean;
  readExpiresAt(): number | undefined;
  arm(expiresAt: number): void;
  observeAttention(waiting: boolean): ObservationDeadline | undefined;
  dispose(): void;
}>;

/** The Workflow alone owns the serialized working-time budget for its exact input. */
export function createWorkflowObservationClock(initial: ObservationDeadline | undefined): WorkflowObservationClock {
  const timer = createPausableWorkflowDeadline('workflow_step_timeout');
  let retained = initial;
  let disposed = false;
  const resumeAt = (deadline: Extract<ObservationDeadline, { kind: 'at' }>) => {
    timer.resume(Date.parse(deadline.expiresAt) - Date.now());
  };
  if (initial?.kind === 'at') resumeAt(initial);
  return {
    signal: timer.signal,
    expired: timer.expired,
    readExpiresAt: () => retained?.kind === 'at' ? Date.parse(retained.expiresAt) : undefined,
    arm(expiresAt: number) {
      if (retained || disposed) return;
      retained = { kind: 'at', expiresAt: new Date(expiresAt).toISOString() };
      resumeAt(retained);
    },
    observeAttention(waiting: boolean): ObservationDeadline | undefined {
      if (!retained || disposed || timer.expired()) return;
      if (waiting && retained.kind === 'at') {
        const remainingMs = timer.pause();
        if (remainingMs === undefined) return;
        retained = { kind: 'waiting_for_person', remainingMs: Math.ceil(remainingMs) };
        return retained;
      }
      if (!waiting && retained.kind === 'waiting_for_person') {
        const remainingMs = retained.remainingMs;
        retained = { kind: 'at', expiresAt: new Date(Date.now() + remainingMs).toISOString() };
        timer.resume(remainingMs);
        return retained;
      }
      return undefined;
    },
    dispose() {
      disposed = true;
      timer.stop();
    },
  };
}
