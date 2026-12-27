/**
 * The request an exception occurrence happened in (P7 J2): its waterfall and the logs it wrote.
 *
 * Both come from the existing capture trace read by the occurrence's `traceId`, admitted once per
 * request for the Environment's telemetry. Trace summaries carry each log's bounded, redacted body
 * prefix (marked when cut), so the lines read at rest; a cut line reads its whole body through the
 * existing capture detail read only when the person opens it.
 */

import * as React from 'react';
import {
  Action,
  LoadingState,
  useExecutePluginAction,
  usePluginTranslation,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui';
import { projectPluginActionRejectionV1 } from '@happier-dev/plugin-ui/hostApi';
import { formatHappierDuration, requestLabelOf, type CapturedLogBodyReader } from '@happier-dev/plugin-ui/components';
import { DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, DatabaseCaptureQueryGetResultV1Schema, DatabaseCaptureTraceGetResultV1Schema, type DatabaseCaptureSourceV1, type DatabaseCaptureTraceGetResultV1 } from '@happier-dev/database-protocol';
import { databaseActionLocalIdV1 } from '@happier-dev/database-protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import type { DatabaseFailureV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';

import {
  TELEMETRY_PLUGIN_ID,
  type ExceptionOccurrenceV1,
} from './exceptionReads.js';
import { projectWaterfall } from './traceWaterfall.js';
import { CapturedRequestLogs, CapturedRequestWaterfall, projectCapturedLogBody } from './capture/CapturedRequest.js';

const TRACE_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1),
});
const DETAIL_ACTION = Object.freeze({
  pluginId: TELEMETRY_PLUGIN_ID,
  localId: databaseActionLocalIdV1(DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1),
});

type Trace = Extract<DatabaseCaptureTraceGetResultV1, { ok: true }>;
type TraceState =
  | Readonly<{ kind: 'loading' }>
  | Readonly<{ kind: 'ready'; trace: Trace }>
  | Readonly<{ kind: 'unavailable'; execution: PluginActionExecution }>;

function captureReadError(failure: DatabaseFailureV1): PluginError {
  const cause = 'cause' in failure ? failure.cause : undefined;
  const reason = 'reason' in failure ? failure.reason : undefined;
  return new PluginError({ code: failure.code, message: cause?.message ?? reason,
    details: projectNativeJsonValueForTransport(failure) });
}

const LOADING: TraceState = Object.freeze({ kind: 'loading' });

export function useOccurrenceTrace(
  source: DatabaseCaptureSourceV1 | null,
  traceId: string | null,
  signal: AbortSignal,
  memberCollectorId?: string,
) {
  const { execute } = useExecutePluginAction(TRACE_ACTION);
  const text = usePluginTranslation();
  type Address = { source: DatabaseCaptureSourceV1; traceId: string; memberCollectorId?: string };
  const requested = React.useRef<Address | null>(null);
  const [result, setResult] = React.useState<(Address & { state: TraceState }) | null>(null);
  const retry = React.useCallback(() => {
    if (source === null || traceId === null || signal.aborted) return;
    const request = { source, traceId, memberCollectorId };
    requested.current = request;
    const settle = (state: TraceState) => setResult({ ...request, state });
    settle(LOADING);
    void (async () => {
      const execution = await execute(
        {
          source,
          traceId,
          ...(memberCollectorId === undefined ? {} : { memberCollectorId }),
          // The host's own result-row bound for one read; the store pages beneath it.
          page: {
            limit: PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows,
          },
        },
        { signal },
      );
      if (
        requested.current !== request ||
        signal.aborted ||
        execution.status === 'pending' ||
        execution.status === 'idle'
      )
        return;
      if (execution.status !== 'success') {
        settle({ kind: 'unavailable', execution });
        return;
      }
      const parsed = DatabaseCaptureTraceGetResultV1Schema.safeParse(
        execution.result,
      );
      if (parsed.success && parsed.data.ok) {
        settle({ kind: 'ready', trace: parsed.data });
        return;
      }
      const failure = parsed.success && !parsed.data.ok ? captureReadError(parsed.data) : new PluginError({
        code: 'telemetry_trace_unreadable',
        message: text('plugins.telemetry.exceptions.requestUnavailable', 'The request isn’t available'),
      });
      settle({ kind: 'unavailable', execution: projectPluginActionRejectionV1(failure, text) });
    })();
  }, [execute, memberCollectorId, signal, source, text, traceId]);
  const demand = React.useCallback(() => {
    if (requested.current?.source === source && requested.current?.traceId === traceId
        && requested.current?.memberCollectorId === memberCollectorId) return;
    retry();
  }, [memberCollectorId, retry, source, traceId]);
  return { state: result?.source === source && result.traceId === traceId && result.memberCollectorId === memberCollectorId ? result.state : LOADING, demand, retry };
}

/** "The request": its route, time and version over the waterfall, the span this occurrence threw in tagged once. */
const RequestWaterfall = React.memo(function RequestWaterfall({
  trace,
  occurrence,
  locale,
}: Readonly<{
  trace: Trace;
  occurrence: ExceptionOccurrenceV1;
  locale: string;
}>): React.ReactElement {
  const text = usePluginTranslation();
  const root = React.useMemo(
    () => projectWaterfall(trace.summaries, trace.repeatedQueries).root,
    [trace],
  );
  const facts = [
    root === null ? null : requestLabelOf(root),
    root?.durationMs === null || root?.durationMs === undefined
      ? null
      : formatHappierDuration(root.durationMs, locale),
    occurrence.serviceVersion ?? null,
  ].filter(
    (part): part is string => typeof part === 'string' && part.length > 0,
  );
  return (
    <CapturedRequestWaterfall
      trace={trace}
      locale={locale}
      title={text('plugins.telemetry.exceptions.request', 'The request')}
      {...(facts.length === 0 ? {} : { description: facts.join(' · ') })}
      {...(occurrence.spanId
        ? { flag: { spanId: occurrence.spanId, label: text('plugins.telemetry.exceptions.threw', 'threw') } }
        : {})}
    />
  );
});

/** A cut line's whole body, through the existing capture detail read, only when the person opens it. */
function RequestLogs({
  trace,
  memberCollectorId,
  locale,
  signal,
}: Readonly<{
  trace: Trace;
  memberCollectorId?: string;
  locale: string;
  signal: AbortSignal;
}>): React.ReactElement | null {
  const { execute } = useExecutePluginAction(DETAIL_ACTION);
  const text = usePluginTranslation();
  const readBody = React.useCallback<CapturedLogBodyReader>(async (id) => {
    const execution = await execute({ source: trace.source, id, kind: 'log',
      ...(memberCollectorId === undefined ? {} : { memberCollectorId }) }, { signal });
    if (execution.status === 'error' || execution.status === 'outcomeUnknown') throw execution;
    const parsed = execution.status === 'success' ? DatabaseCaptureQueryGetResultV1Schema.safeParse(execution.result) : null;
    if (!parsed?.success) throw new PluginError({ code: 'telemetry_log_unavailable', message: text('plugins.telemetry.exceptions.logUnavailable', 'The collector didn’t return this line.') });
    if (!parsed.data.ok) throw captureReadError(parsed.data);
    return projectCapturedLogBody(parsed.data.detail);
  }, [execute, memberCollectorId, signal, text, trace.source]);
  return (
    <CapturedRequestLogs
      trace={trace}
      locale={locale}
      readBody={readBody}
      testIDPrefix="telemetry.exception"
    />
  );
}

/** The selected occurrence's request, read from the collector while its panel is open. */
export function OccurrenceRequest({
  read,
  occurrence,
  memberCollectorId,
  locale,
  signal,
}: Readonly<{
  read: ReturnType<typeof useOccurrenceTrace>;
  occurrence: ExceptionOccurrenceV1;
  memberCollectorId?: string;
  locale: string;
  signal: AbortSignal;
}>): React.ReactElement | null {
  if (!occurrence.traceId) return null;
  const { state, retry } = read;
  if (state.kind === 'loading')
    return (
      <LoadingState
        title="Reading the request"
        titleKey="plugins.telemetry.exceptions.readingRequest"
      />
    );
  if (state.kind === 'unavailable')
    return <Action.Failure execution={state.execution} onRetry={retry} />;
  return (
    <>
      <RequestWaterfall
        trace={state.trace}
        occurrence={occurrence}
        locale={locale}
      />
      <RequestLogs trace={state.trace} memberCollectorId={memberCollectorId} locale={locale} signal={signal} />
    </>
  );
}
