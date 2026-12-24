import { isSameConnectedServiceSwitchTarget } from '@/daemon/connectedServices/sessionAuthSwitch/connectedServiceSwitchDeferralQueue';
import type { TrackedSession } from '@/daemon/types';
import type { PlannedRunnerRestartIntent } from './types';
import type { RestartSessionRunnerCompletion } from './restartSessionRunnerOnCurrentRuntime';

export type RestartCompletionWaiter = Readonly<{
  tracked: TrackedSession;
  promise: Promise<RestartSessionRunnerCompletion>;
  cancel: () => void;
}>;

export type RestartCompletionWaiters = Readonly<{
  /** Registers one completion for a restart of `previousPid`; an existing waiter cannot be replaced. */
  create: (sessionId: string, previousPid: number, intent: PlannedRunnerRestartIntent) => RestartCompletionWaiter;
  /** Returns the in-flight completion for a restart of `previousPid`, if one is pending. */
  join: (sessionId: string, previousPid: number, intent?: PlannedRunnerRestartIntent) => Promise<RestartSessionRunnerCompletion> | null;
  transferPid: (sessionId: string, previous: TrackedSession, promoted: TrackedSession) => void;
  settle: (sessionId: string, previousPid: number, completion: RestartSessionRunnerCompletion) => void;
  /** True while any restart completion is still pending (signalled runner not yet respawned or timed out). */
  hasPending: () => boolean;
}>;

type PendingWaiter = {
  key: string;
  intent: PlannedRunnerRestartIntent;
  promise: Promise<RestartSessionRunnerCompletion>;
  settle: (completion: RestartSessionRunnerCompletion) => void;
};

const CANCELLED_BEFORE_SIGNAL_REASON = 'cancelled_before_signal';

/** True when the restart behind this completion was abandoned before its runner was ever signalled. */
export function isRestartCancelledBeforeSignal(completion: RestartSessionRunnerCompletion): boolean {
  return completion.ok === false
    && completion.diagnostics?.respawnTerminalReason === CANCELLED_BEFORE_SIGNAL_REASON;
}

export function isSamePlannedRunnerRestartIntent(a: PlannedRunnerRestartIntent, b: PlannedRunnerRestartIntent): boolean {
  if (a.reason !== b.reason || a.tracked !== b.tracked) return false;
  if (!a.target || !b.target) return !a.target && !b.target;
  return isSameConnectedServiceSwitchTarget(a.target, b.target);
}

function waiterKey(sessionId: string, previousPid: number): string {
  return `${sessionId}\u0000${previousPid}`;
}

/**
 * Tracks the completion of planned runner restarts per (session, previous pid) so a restart request can await
 * the respawn that its signal triggers. Completions are settled by the respawn manager, cancelled by a request
 * that never signalled, or timed out after `timeoutMs`.
 */
export function createRestartCompletionWaiters(params: Readonly<{ timeoutMs: number }>): RestartCompletionWaiters {
  const waiters = new Map<string, PendingWaiter>();

  const settle = (sessionId: string, previousPid: number, completion: RestartSessionRunnerCompletion): void => {
    waiters.get(waiterKey(sessionId, previousPid))?.settle(completion);
  };

  const create = (sessionId: string, previousPid: number, intent: PlannedRunnerRestartIntent): RestartCompletionWaiter => {
    const key = waiterKey(sessionId, previousPid);
    if (waiters.has(key)) throw new Error('Restart completion is already pending for this runner');
    let resolveCompletion!: (completion: RestartSessionRunnerCompletion) => void;
    const promise = new Promise<RestartSessionRunnerCompletion>((resolve) => {
      resolveCompletion = resolve;
    });
    const timer = setTimeout(() => {
      settleOnce({
        ok: false,
        status: 'partial_failure',
        diagnostics: { respawnTerminalReason: 'timeout', timeoutMs: params.timeoutMs },
      });
    }, params.timeoutMs) as NodeJS.Timeout & { unref?: () => void };
    timer.unref?.();
    const settleOnce = (completion: RestartSessionRunnerCompletion) => {
      if (waiters.get(pending.key) !== pending) return;
      waiters.delete(pending.key);
      clearTimeout(timer);
      resolveCompletion(completion);
    };
    const pending: PendingWaiter = { key, promise, settle: settleOnce, intent };
    waiters.set(key, pending);
    return {
      get tracked() { return pending.intent.tracked; },
      promise,
      cancel: () => {
        settleOnce({
          ok: false,
          status: 'partial_failure',
          diagnostics: { respawnTerminalReason: CANCELLED_BEFORE_SIGNAL_REASON },
        });
      },
    };
  };

  const join = (sessionId: string, previousPid: number, intent?: PlannedRunnerRestartIntent): Promise<RestartSessionRunnerCompletion> | null => {
    const pending = waiters.get(waiterKey(sessionId, previousPid));
    if (!pending) return null;
    if (intent && !isSamePlannedRunnerRestartIntent(pending.intent, intent)) return null;
    return pending.promise;
  };

  const transferPid: RestartCompletionWaiters['transferPid'] = (sessionId, previous, promoted) => {
    const pending = waiters.get(waiterKey(sessionId, previous.pid));
    if (!pending || pending.intent.tracked !== previous || previous.pid === promoted.pid) return;
    settle(sessionId, promoted.pid, {
      ok: false,
      status: 'partial_failure',
      diagnostics: { respawnTerminalReason: 'superseded_waiter' },
    });
    waiters.delete(pending.key);
    pending.key = waiterKey(sessionId, promoted.pid);
    pending.intent = { ...pending.intent, tracked: promoted };
    waiters.set(pending.key, pending);
  };

  return { create, join, settle, transferPid, hasPending: () => waiters.size > 0 };
}
