import type { RequesterConnectedAccountObservation } from '@/api/client/accountEncryptionCurrentnessObservation';
import { startSingleFlightIntervalLoop, type SingleFlightLoopSchedule } from '@/daemon/lifecycle/singleFlightIntervalLoop';

type ConnectedServiceQuotaStartupWakeReason = 'daemon-startup' | 'requester-startup';
type ConnectedServiceQuotaSubscribedWakeReason = 'registration' | 'invalidation';
type ConnectedServiceQuotaWakeReason = ConnectedServiceQuotaStartupWakeReason | ConnectedServiceQuotaSubscribedWakeReason
  | 'record-refresh' | 'reconnect' | 'scheduled';

export type ConnectedServiceQuotasLoopHandle = Readonly<{
  readiness?: Promise<boolean>;
  stop: () => Promise<void>;
  pause: () => void;
  resume: () => void;
  wake: () => void;
  subscribeAfterTick: (listener: (signal?: AbortSignal) => void | Promise<void>) => () => void;
}>;

export function startConnectedServiceQuotasLoop(params: Readonly<{
  enabled: boolean;
  tickMs: number;
  coordinator: Readonly<{ tickOnce: (signal?: AbortSignal, refreshRecordIds?: ReadonlySet<string>) => Promise<void | SingleFlightLoopSchedule> }>;
  subscribeWake?: (listener: (event?: RequesterConnectedAccountObservation, wakeReason?: ConnectedServiceQuotaSubscribedWakeReason) => void) => () => void;
  runImmediately?: boolean;
  startupWakeReason?: ConnectedServiceQuotaStartupWakeReason;
  /** Native Machine registration proceeds while persisted usage is restored. */
  readiness?: Promise<boolean>;
  onTickError: (error: unknown, wakeReason: ConnectedServiceQuotaWakeReason) => void;
  setTimeoutFn?: (fn: () => void, ms: number) => unknown;
  clearTimeoutFn?: (handle: unknown) => void;
}>): ConnectedServiceQuotasLoopHandle | null {
  if (!params.enabled) return null;

  let stopped = false;
  let pendingRefreshRecordIds: Set<string> | null | undefined;
  const settledTickListeners = new Set<(signal?: AbortSignal) => void | Promise<void>>();
  const loop = startSingleFlightIntervalLoop<ConnectedServiceQuotaWakeReason>({
    intervalMs: params.tickMs,
    startWhen: params.readiness,
    task: async signal => {
      const refreshRecordIds = pendingRefreshRecordIds;
      pendingRefreshRecordIds = undefined;
      const schedule = refreshRecordIds
        ? await params.coordinator.tickOnce(signal, refreshRecordIds)
        : await params.coordinator.tickOnce(signal);
      signal.throwIfAborted();
      if (!stopped) await Promise.all([...settledTickListeners].map(listener => listener(signal)));
      return schedule;
    },
    onError: (error, wakeReason) => params.onTickError(error, wakeReason ?? 'scheduled'),
    unref: true,
    respectFailureDeadlineForTriggers: true,
    setTimeoutFn: params.setTimeoutFn,
    clearTimeoutFn: params.clearTimeoutFn,
  });
  // A durable request identifies a person's Refresh even on a mixed change page.
  const trigger = (wakeReason: ConnectedServiceQuotaWakeReason, event?: RequesterConnectedAccountObservation) => {
    const ids = event?.quotaRefreshRecordIds;
    if (event?.quotaRefreshOnly && !event.resetQuotaSchedule && !event.services?.length && ids?.length) {
      // A pending broad wake absorbs addressed work without losing its other consumers.
      if (pendingRefreshRecordIds !== null) {
        pendingRefreshRecordIds ??= new Set();
        for (const id of ids) pendingRefreshRecordIds.add(id);
      }
    } else pendingRefreshRecordIds = null;
    loop.trigger(ids?.length
      ? { bypassFailureDeadline: true, wakeReason: 'record-refresh' }
      : { wakeReason });
  };
  const unsubscribeWake = params.subscribeWake?.((event, wakeReason = 'invalidation') => trigger(wakeReason, event));
  if (params.runImmediately) trigger(params.startupWakeReason ?? 'daemon-startup');

  return {
    readiness: params.readiness,
    stop: async () => {
      stopped = true;
      unsubscribeWake?.();
      settledTickListeners.clear();
      await loop.stop();
    },
    pause: loop.pause,
    resume: () => { trigger('reconnect'); loop.resume(); },
    wake: () => trigger('invalidation'),
    subscribeAfterTick: listener => {
      if (!stopped) settledTickListeners.add(listener);
      return () => { settledTickListeners.delete(listener); };
    },
  };
}
