/**
 * The Telemetry widgets' finite Action reads and shared Environment caption.
 *
 * A widget reads only while the host presents it (the surface's activity is the host's presented
 * demand): mounting on a hidden Board, a scrolled-away card or a closed pane reads nothing, and coming
 * back reads again while the last answer stays on screen. The telemetry Actions admit the viewer
 * for each finite Environment request.
 */

import * as React from 'react';
import { telemetryComparisonReasons } from '../comparisonReasons.js';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import type { ProtocolSchemaOutput } from '@happier-dev/plugin-sdk/protocol';
import {
  usePluginHostApi,
  useLivePluginResource,
  usePluginSurfaceActivity,
  usePluginTranslation,
  type PluginActionReference,
} from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import {
  DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
  TELEMETRY_ANALYTICS_SCHEMAS_V1,
  TELEMETRY_EVENTS_TREND_ACTION_ID_V1,
  TELEMETRY_FUNNEL_READ_ACTION_ID_V1,
  TELEMETRY_METRICS_READ_ACTION_ID_V1,
  TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1,
  type TelemetryMetricsReadInputV1,
  type DatabaseCaptureEndpointsListInputV1,
  type DatabaseCaptureEndpointV1,
  type TelemetryMetricsReadResultV1,
} from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import type { regressionCompareResultSchema } from '../../regressionSchemas.js';

import {
  TELEMETRY_PLUGIN_ID,
  projectTelemetryEnvironment,
  type TelemetryWidgetEnvironmentV1,
} from './telemetryWidgetModel.js';

const ENDPOINTS_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(
    DATABASE_CAPTURE_ENDPOINTS_LIST_ACTION_ID_V1,
  ),
});
const METRICS_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(TELEMETRY_METRICS_READ_ACTION_ID_V1),
});
const COMPARE_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(TELEMETRY_REGRESSIONS_COMPARE_ACTION_ID_V1),
});
export const EVENTS_TREND_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(TELEMETRY_EVENTS_TREND_ACTION_ID_V1),
});
const FUNNEL_READ_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(TELEMETRY_FUNNEL_READ_ACTION_ID_V1),
});
const { trend, funnelRead } = TELEMETRY_ANALYTICS_SCHEMAS_V1;

export function telemetryWidgetAnalyticsFilters(surface: string | null): Pick<ReturnType<typeof funnelRead.input.parse>, 'filters'> {
  return surface === null ? {} : { filters: [{ kind: 'service', operator: 'is', value: surface }] };
}

export type TelemetryWidgetFailureV1 = Readonly<{
  code: string;
  message: string;
}>;

/** What a widget's own read asks of the collector, once per presented read. */
export type TelemetryWidgetComparison =
  | Readonly<{ kind: 'ready'; result: ProtocolSchemaOutput<typeof regressionCompareResultSchema> }>
  | Readonly<{ kind: 'unavailable'; failure: TelemetryWidgetFailureV1 }>;

export type TelemetryWidgetReader = Readonly<{
  /** The window this read covers, authored once at demand. */
  window: Readonly<{ since: number; until: number }>;
  /** One bounded selection of the Environment's routes for the window. */
  endpoints: (limit: number, selection?: Pick<DatabaseCaptureEndpointsListInputV1, 'route' | 'orderBy'>)
    => Promise<readonly DatabaseCaptureEndpointV1[]>;
  /** One measure for the window: the whole service's, a route's, or a runtime metric. */
  metrics: (
    measure: TelemetryMetricsReadInputV1['measure'],
  ) => Promise<TelemetryMetricsReadResultV1>;
  /**
   * The live version against the one before it, over the same window on each side of the deploy (the regression
   * comparison). It answers in its own words: comparable, or inconclusive with reasons.
   */
  compare: (
    serviceName: string,
    measure: Exclude<TelemetryMetricsReadInputV1['measure'], { kind: 'http' }>,
  ) => Promise<TelemetryWidgetComparison>;
  eventsTrend: (
    selection: Pick<ReturnType<typeof trend.input.parse>, 'bucketMs' | 'event'>,
  ) => Promise<ReturnType<typeof trend.result.parse>>;
  funnel: () => Promise<ReturnType<typeof funnelRead.result.parse>>;
}>;

export type TelemetryWidgetReadState<T> =
  | Readonly<{ kind: 'unbound' }>
  | Readonly<{ kind: 'loading' }>
  /** No request reached the collector in the window: nothing to draw yet. */
  | Readonly<{ kind: 'quiet' }>
  | Readonly<{ kind: 'unavailable'; failure: TelemetryWidgetFailureV1 }>
  /** `failure` is a later read that failed; the numbers above stay at full strength. */
  | Readonly<{
      kind: 'ready';
      data: T;
      readAtMs: number;
      failure: TelemetryWidgetFailureV1 | null;
    }>;

class TelemetryWidgetReadError extends Error {
  constructor(readonly failure: TelemetryWidgetFailureV1) {
    super(failure.message);
  }
}

/** Thrown by a widget's read when the Environment has no traffic in the window. */
export class TelemetryWidgetQuiet extends Error {}

function settleResult<T>(value: unknown): T {
  const result = value as Readonly<{
    ok?: unknown;
    code?: unknown;
    message?: unknown;
  }> | null;
  // Collector reads answer typed failures in-band ({ ok: false, code }).
  if (result && typeof result === 'object' && result.ok === false) {
    throw new TelemetryWidgetReadError({
      code:
        typeof result.code === 'string'
          ? result.code
          : 'telemetry_unavailable',
      message:
        typeof result.message === 'string'
          ? result.message
          : 'Telemetry is unavailable.',
    });
  }
  return value as T;
}

function telemetryFailureMessage(reason: string, translate: ReturnType<typeof usePluginTranslation>): string {
  return telemetryComparisonReasons([reason], (key, fallback) =>
    translate('plugins.telemetry.comparison.' + key, fallback),
  )[0]!;
}

function readFailure(error: unknown): TelemetryWidgetFailureV1 {
  return error instanceof TelemetryWidgetReadError
    ? error.failure
    : { code: 'telemetry_unreadable', message: 'The collector answered in a shape this build cannot read.' };
}

export function useTelemetryWidgetRead<T>(
  input: Readonly<{
    environment: TelemetryWidgetEnvironmentV1 | null;
    /** The window length; the read authors since/until at demand. */
    windowMs: number;
    /** Product reads can narrow the Environment to events from one service. */
    surface?: string | null;
    /** Everything else that changes what is read (the metric); a new value reads again. */
    readKey: string;
    read: (reader: TelemetryWidgetReader) => Promise<T>;
    requiresMetrics?: boolean;
    enabled?: boolean;
  }>,
): Readonly<{
  state: TelemetryWidgetReadState<T>;
  caption: string | null;
  retry: () => void;
}> {
  const active = usePluginSurfaceActivity().active;
  const enabled = input.enabled !== false;
  const hostApi = usePluginHostApi();
  const translate = usePluginTranslation();
  const translateRef = React.useRef(translate);
  translateRef.current = translate;
  const [state, setState] = React.useState<TelemetryWidgetReadState<T>>({
    kind: 'loading',
  });
  const [attempt, setAttempt] = React.useState(0);
  const readRef = React.useRef(input.read);
  readRef.current = input.read;
  const serverId = input.environment?.serverId ?? null;
  const environmentId = input.environment?.environmentId ?? null;
  const surface = input.surface ?? null;
  const { resource: captionResource, refresh: refreshCaption } = useLivePluginResource({
    hostRead: 'deployments.environments.list',
    input: { serverId: serverId ?? '', environmentIds: environmentId === null ? [] : [environmentId] },
  }, { enabled: active && serverId !== null && environmentId !== null });
  const captionBytes = captionResource.value?.bytes;
  const environment = React.useMemo(() => captionBytes && environmentId !== null
    ? projectTelemetryEnvironment(captionBytes, environmentId)
    : null, [captionBytes, environmentId]);
  // When Metrics are off, the setting also clears the collector. Settle the existing Environment
  // read first so that an absent collector doesn't mask an explicitly disabled setting.
  const metricsDisabled = input.requiresMetrics === true && environment?.metricsEnabled === false;
  const waitingForEnvironment = input.requiresMetrics === true && captionBytes === undefined && captionResource.error === undefined;
  const canRead = enabled && !metricsDisabled && !waitingForEnvironment;

  // What is on screen belongs to one Environment and measure: a different one starts from loading,
  // while a re-read of the same one keeps the last answer until the new one lands.
  const subject = JSON.stringify([serverId, environmentId, input.windowMs, input.readKey, surface]);
  const shownSubject = React.useRef(subject);

  React.useEffect(() => {
    if (!active || !canRead || serverId === null || environmentId === null) return;
    if (shownSubject.current !== subject) {
      shownSubject.current = subject;
      setState({ kind: 'loading' });
    }
    const controller = new AbortController();
    const { signal } = controller;
    const source = { kind: 'environment' as const, serverId, environmentId };
    const until = Date.now();
    const window = { since: Math.max(0, until - input.windowMs), until };
    const analyticsScope = telemetryWidgetAnalyticsFilters(surface);
    const callAction = async <TResult,>(action: PluginActionReference, payload: JsonValue): Promise<TResult> => {
      try {
        return settleResult<TResult>(await hostApi.executeAction(action, payload, { signal }));
      } catch (error) {
        if (error instanceof TelemetryWidgetReadError) throw error;
        const rejected = projectPluginActionRejectionV1(error, translateRef.current);
        if (rejected.status === 'error' || rejected.status === 'outcomeUnknown') {
          const message = rejected.code === 'machine_unavailable'
            ? telemetryFailureMessage('collector_unavailable', translateRef.current)
            : rejected.message;
          throw new TelemetryWidgetReadError({ code: rejected.code, message });
        }
        throw new TelemetryWidgetReadError({
          code: 'telemetry_read_cancelled',
          message: 'The read did not finish.',
        });
      }
    };
    const reader: TelemetryWidgetReader = {
      window,
      endpoints: async (limit, selection) => {
        const page = await callAction<Readonly<{ items: readonly DatabaseCaptureEndpointV1[] }>>(
          ENDPOINTS_ACTION,
          { source, page: { limit }, ...selection, ...window } as unknown as JsonValue,
        );
        return page.items;
      },
      metrics: async (measure) => {
        const read = await callAction<TelemetryMetricsReadResultV1>(
          METRICS_ACTION,
          { serverId, environmentId, ...window, measure } as unknown as JsonValue,
        );
        const reason = read.result.cause?.reason;
        if (reason === 'metrics_disabled') {
          throw new TelemetryWidgetReadError({ code: reason, message: telemetryFailureMessage(reason, translateRef.current) });
        }
        return read;
      },
      compare: async (serviceName, measure) => {
        try {
          const result = await callAction<ProtocolSchemaOutput<typeof regressionCompareResultSchema>>(
            COMPARE_ACTION,
            { serverId, environmentId, serviceName, measure, windowMs: input.windowMs } as unknown as JsonValue,
          );
          return { kind: 'ready', result };
        } catch (error) {
          return { kind: 'unavailable', failure: readFailure(error) };
        }
      },
      // The host already validated each Action result against its declared resultSchema.
      eventsTrend: (selection) =>
        callAction<ReturnType<typeof trend.result.parse>>(
          EVENTS_TREND_ACTION,
          { serverId, environmentId, ...window, ...selection, ...analyticsScope } as unknown as JsonValue,
        ),
      funnel: () =>
        callAction<ReturnType<typeof funnelRead.result.parse>>(
          FUNNEL_READ_ACTION,
          { serverId, environmentId, ...window, ...analyticsScope } as unknown as JsonValue,
        ),
    };
    readRef.current(reader).then(
      (data) => {
        if (!signal.aborted)
          setState({ kind: 'ready', data, readAtMs: until, failure: null });
      },
      (error: unknown) => {
        if (signal.aborted) return;
        if (error instanceof TelemetryWidgetQuiet) {
          setState((current) => (current.kind === 'quiet' ? current : { kind: 'quiet' }));
          return;
        }
        const failure = readFailure(error);
        setState((current) => {
          if (current.kind === 'ready') {
            return current.failure?.code === failure.code && current.failure?.message === failure.message
              ? current
              : { ...current, failure };
          }
          if (current.kind === 'unavailable'
            && current.failure.code === failure.code
            && current.failure.message === failure.message) {
            return current;
          }
          return { kind: 'unavailable', failure };
        });
      },
    );
    return () => controller.abort();
    // `read` is held in a ref: a new closure per render is not a new read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, canRead, hostApi, serverId, environmentId, input.windowMs, input.readKey, surface, attempt]);

  const retry = React.useCallback(() => {
    if (captionResource.error || metricsDisabled) void refreshCaption({ supersede: false });
    if (canRead) setAttempt((value) => value + 1);
  }, [captionResource.error, metricsDisabled, canRead, refreshCaption]);
  const presentedState: TelemetryWidgetReadState<T> = serverId === null ? { kind: 'unbound' }
    : metricsDisabled ? { kind: 'unavailable', failure: {
      code: 'metrics_disabled', message: telemetryFailureMessage('metrics_disabled', translate),
    } } : state;
  return { state: presentedState, caption: environment?.caption ?? null, retry };
}
