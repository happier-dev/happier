import * as React from 'react';
import type { TelemetryKeyFlowConfigV1, TelemetryMetricsReadResultV1 } from '@happier-dev/database-protocol';

import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import { readCurrentServerCredentialAccountScopeLifetime } from '@/sync/domains/scope/serverCredentialAccountScope';

import { SERVICE_CHECK_RESPONSE_WINDOW_MS, type ServiceCheckCollectorTrend } from './serviceCheckPresentation';
import { readTelemetryCheckHistory } from './telemetryMetricSeries';

type CollectorTrend = Awaited<ReturnType<typeof readTelemetryCheckHistory>>;
type CollectorTrendFailure = Readonly<{ error: unknown; retry: () => void }>;

export type ServiceCheckCollectorTrendRead =
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'unavailable'; failure: CollectorTrendFailure }>
  | Readonly<{ kind: 'ready'; read: CollectorTrend; failure?: CollectorTrendFailure }>;

export type ServiceCheckCollectorTrendReader = (
  input: Parameters<typeof readTelemetryCheckHistory>[0],
  signal: AbortSignal,
) => Promise<CollectorTrend>;

/** The collector read through the Action front door, on the Machine the check runs on. */
const readThroughFrontDoor: ServiceCheckCollectorTrendReader = (input, signal) =>
  readTelemetryCheckHistory(input, undefined, { signal });

/** The network edge of every collector trend read; dev specimens supply fixture reads here, as other specimens do. */
export const ServiceCheckCollectorTrendReaderContext = React.createContext<ServiceCheckCollectorTrendReader>(readThroughFrontDoor);

/** The latency a flow's trend draws: its saved p50 or p95, else the p95 the collector reports beside an error-rate flow. */
export function serviceCheckCollectorLatency(config: TelemetryKeyFlowConfigV1,
  interval: TelemetryMetricsReadResultV1['trend'][number]): number | null {
  if (config.measure.kind !== 'route') return interval.value ?? null;
  if (interval.count === 0) return null;
  if (config.measure.statistic === 'p50') return interval.p50 ?? interval.value ?? null;
  return interval.p95 ?? (config.measure.statistic === 'p95' ? interval.value ?? null : null);
}

const IDLE: ServiceCheckCollectorTrendRead = { kind: 'idle' };
const LOADING: ServiceCheckCollectorTrendRead = { kind: 'loading' };

/**
 * A Key flow check's 24-hour trend, read from the collector that runs it (D33, R2-B) while the surface that draws it is
 * presented. Each new persisted result moves the window's end, so the trend follows pushed results without a timer; the
 * last read stays drawn while the next one settles. Every other kind has no collector trend and reads nothing.
 */
export function useServiceCheckCollectorTrend(
  scope: Readonly<{ serverId: string; accountId: string }>,
  trend: ServiceCheckCollectorTrend | null,
): ServiceCheckCollectorTrendRead {
  const [state, setState] = React.useState<Readonly<{ key: string; selectionKey: string; read: CollectorTrend | null;
    failure?: Readonly<{ error: unknown }> }> | null>(null);
  const presented = useLayoutPresentationActive();
  const demanded = presented ? trend : null;
  const configKey = demanded ? JSON.stringify(demanded.config) : null;
  const key = demanded ? JSON.stringify([scope.serverId, scope.accountId, demanded.collectorMachineId, configKey, demanded.until]) : null;
  const selectionKey = demanded ? JSON.stringify([scope.serverId, scope.accountId, demanded.collectorMachineId, configKey]) : null;
  const reader = React.useContext(ServiceCheckCollectorTrendReaderContext);
  const latest = React.useRef(demanded);
  const currentRead = React.useRef<Readonly<{ key: string; run: () => void }> | null>(null);
  latest.current = demanded;
  React.useEffect(() => {
    const selected = latest.current;
    if (!key || !selectionKey || !selected) return;
    const lifetime = readCurrentServerCredentialAccountScopeLifetime(scope.serverId);
    let activeRead: AbortController | null = null;
    const run = () => {
      if (activeRead || lifetime?.isCurrent() === false) return;
      const controller = new AbortController();
      activeRead = controller;
      const settle = () => {
        activeRead = null;
        return !controller.signal.aborted && (lifetime?.isCurrent() ?? true);
      };
      void reader({ scope: { serverId: scope.serverId, accountId: scope.accountId }, collectorMachineId: selected.collectorMachineId,
        config: selected.config, since: selected.until - SERVICE_CHECK_RESPONSE_WINDOW_MS, until: selected.until }, controller.signal).then(
        read => { if (settle()) setState({ key, selectionKey, read }); },
        (error: unknown) => {
          if (settle()) setState(previous => ({ key, selectionKey,
            read: previous?.selectionKey === selectionKey ? previous.read : null, failure: { error } }));
        },
      );
    };
    currentRead.current = { key, run };
    run();
    return () => {
      currentRead.current = null;
      activeRead?.abort();
    };
    // The selection and window end decide the read; the scope object's identity does not.
  }, [key, selectionKey, reader, scope.serverId, scope.accountId]);
  const retry = React.useCallback(() => {
    const attempt = currentRead.current;
    if (attempt && attempt.key === key) attempt.run();
  }, [key]);
  if (!key) return IDLE;
  if (!state || state.selectionKey !== selectionKey) return LOADING;
  const failure = state.key === key && state.failure ? { ...state.failure, retry } : undefined;
  if (state.read) return { kind: 'ready', read: state.read, ...(failure ? { failure } : {}) };
  return failure ? { kind: 'unavailable', failure } : LOADING;
}
