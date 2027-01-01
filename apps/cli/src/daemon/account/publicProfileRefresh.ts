import { ActionApprovalRequestCreatedResultAnswerSchema } from '@happier-dev/protocol/actions/actionApprovalRequestCreatedResultV1';
import type { ActionExecuteResult } from '@happier-dev/protocol';
import { PublicProfileMutationResultV1Schema } from '@happier-dev/protocol/account/publicProfilePublication';
import { PublicProfileRefreshSkippedSchema } from '@happier-dev/protocol/actions/executor/publicProfileActions';

import { startSingleFlightIntervalLoop, type SingleFlightIntervalLoopHandle } from '../lifecycle/singleFlightIntervalLoop';
import type { DaemonServerWorkScheduler } from '../serverWork';

type RefreshContext = Readonly<{ surface: 'cli'; signal: AbortSignal }>;

/** The shared Action executor owns CLI authorization, due state and facts-only preparation. */
export type PublicProfileRefreshActions = Readonly<{
  refresh(context: RefreshContext, intervalMs?: number): Promise<ActionExecuteResult>;
}>;

export function startPublicProfileRefresh(params: Readonly<{
  actions: PublicProfileRefreshActions;
  scheduler: DaemonServerWorkScheduler;
  signal: AbortSignal;
  onError?: (error: unknown) => void;
}>): SingleFlightIntervalLoopHandle {
  const dayMs = 24 * 60 * 60 * 1_000;
  const loop = startSingleFlightIntervalLoop({
    intervalMs: dayMs,
    unref: true,
    onError: params.onError,
    task: async loopSignal => {
      const signal = AbortSignal.any([loopSignal, params.signal]);
      let nextAutomaticRunAfterMs: number | null = dayMs;
      const outcome = await params.scheduler.enqueue({
        key: 'publicProfileRefresh',
        purpose: 'accountMaintenance',
        kind: 'latestStateWrite',
        payload: null,
        payloadBytes: 0,
        run: async () => {
          if (signal.aborted) {
            nextAutomaticRunAfterMs = null;
            return { status: 'suppressed', reason: 'account_retired' };
          }
          const result = await params.actions.refresh({ surface: 'cli', signal }, dayMs);
          if (signal.aborted) {
            nextAutomaticRunAfterMs = null;
            return { status: 'suppressed', reason: 'account_retired' };
          }
          if (!result.ok) return { status: 'suppressed', reason: result.errorCode };
          const skipped = PublicProfileRefreshSkippedSchema.safeParse(result.result);
          if (skipped.success) {
            nextAutomaticRunAfterMs = skipped.data.nextAutomaticRunAfterMs;
            return { status: 'suppressed', reason: nextAutomaticRunAfterMs === null ? 'not_published' : 'not_due' };
          }
          if (ActionApprovalRequestCreatedResultAnswerSchema.safeParse(result.result).success) {
            return { status: 'suppressed', reason: 'approval_required' };
          }
          const mutation = PublicProfileMutationResultV1Schema.safeParse(result.result);
          if (!mutation.success) return { status: 'suppressed', reason: 'invalid_action_output' };
          if (mutation.data.kind !== 'updated') return { status: 'suppressed', reason: mutation.data.reason };
          const record = mutation.data.record;
          if (!record || record.state !== 'published' || record.restriction || !record.snapshot || !record.policy || !record.query) {
            return { status: 'suppressed', reason: 'not_published' };
          }
          const delayMs = record.snapshot.computedAtMs + dayMs - Date.now();
          // A still-old source is retried on the daily cadence, never a hot loop.
          nextAutomaticRunAfterMs = delayMs > 0 ? delayMs : dayMs;
          return { status: 'written' };
        },
      });
      if (signal.aborted) return { nextAutomaticRunAfterMs: null };
      return { nextAutomaticRunAfterMs: outcome.status === 'deferred' && outcome.retryAfterMs !== undefined
        ? outcome.retryAfterMs : nextAutomaticRunAfterMs };
    },
  });
  const stop = async () => {
    params.signal.removeEventListener('abort', onRetired);
    await loop.stop();
  };
  const onRetired = () => { void stop(); };
  const handle = { ...loop, stop, resume: () => { loop.resume(); loop.trigger(); } };
  if (params.signal.aborted) void stop();
  else {
    params.signal.addEventListener('abort', onRetired, { once: true });
    loop.trigger();
  }
  return handle;
}
