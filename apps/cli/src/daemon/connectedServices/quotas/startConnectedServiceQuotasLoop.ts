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
  coordinator: Readonly<{ tickOnce: (signal?: AbortSignal) => Promise<void | SingleFlightLoopSchedule> }>;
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
  const settledTickListeners = new Set<(signal?: AbortSignal) => void | Promise<void>>();
  const loop = startSingleFlightIntervalLoop<ConnectedServiceQuotaWakeReason>({
    intervalMs: params.tickMs,
    startWhen: params.readiness,
    task: async signal => {
      const schedule = await params.coordinator.tickOnce(signal);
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
  const unsubscribeWake = params.subscribeWake?.((event, wakeReason = 'invalidation') => {
    loop.trigger(event?.quotaRefreshRecordIds?.length
      ? { bypassFailureDeadline: true, wakeReason: 'record-refresh' }
      : { wakeReason });
  });
  if (params.runImmediately) loop.trigger({ wakeReason: params.startupWakeReason ?? 'daemon-startup' });

  return {
    readiness: params.readiness,
    stop: async () => {
      stopped = true;
      unsubscribeWake?.();
      settledTickListeners.clear();
      await loop.stop();
    },
    pause: loop.pause,
    resume: () => { loop.trigger({ wakeReason: 'reconnect' }); loop.resume(); },
    wake: () => loop.trigger({ wakeReason: 'invalidation' }),
    subscribeAfterTick: listener => {
      if (!stopped) settledTickListeners.add(listener);
      return () => { settledTickListeners.delete(listener); };
    },
  };
}
