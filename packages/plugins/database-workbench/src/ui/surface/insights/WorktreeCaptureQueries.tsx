import * as React from 'react';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import {
  DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1,
  DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1,
  DATABASE_CAPTURE_RESOURCE_REF_V1,
  DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1,
  DatabaseCaptureQueriesListResultV1Schema,
  DatabaseCaptureQueryGetResultV1Schema,
  DatabaseCaptureResourceSnapshotV1Schema,
  DatabaseCaptureTraceGetResultV1Schema,
  type DatabaseActionIdV1,
  type DatabaseCaptureCursorV1,
  type DatabaseCaptureQueriesListResultV1,
  type DatabaseCaptureQueryGetResultV1,
  type DatabaseCaptureSummaryV1,
  type DatabaseCaptureTraceGetResultV1,
  type DatabaseFailureV1,
  type DatabaseWorktreeTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1 } from '@happier-dev/plugin-sdk/storage';
import { Action, Button, ContentInset, Item, ItemGroup, LoadingState, Stack, Text, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { CaptureQueries, CaptureQueryDetail as CapturedQueryDetail, displayDatabaseStatementShape, mergeCaptureHistory } from '@happier-dev/plugin-ui/components';
import { projectPluginActionRejectionV1, useLivePluginResourceProjection, usePluginHostApi } from '@happier-dev/plugin-ui/hostApi';
import { workbenchTargetKey } from '../../../targetIdentity.js';
import { WorkbenchOperationError } from '../../operationError.js';
import { CaptureFindingBrief } from './FindingBrief.js';

const limit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
const emptyQueries: readonly DatabaseCaptureSummaryV1[] = [];
const queryKey = (item: DatabaseCaptureSummaryV1) => item.id;
const utf8Decoder = new TextDecoder();
const MAX_CAPTURE_NUMBER_FORMATTERS = 32;
let lastCaptureNumberFormatCtor: typeof Intl.NumberFormat | undefined;
const captureNumberFormatters = new Map<string, Intl.NumberFormat>();

function formatLostObservationsCount(locale: string, count: number): string {
  const Ctor = typeof Intl === 'object' && Intl !== null ? Intl.NumberFormat : undefined;
  if (typeof Ctor !== 'function') return String(count);
  if (lastCaptureNumberFormatCtor !== Ctor) {
    captureNumberFormatters.clear();
    lastCaptureNumberFormatCtor = Ctor;
  }
  let formatter = captureNumberFormatters.get(locale);
  if (formatter === undefined) {
    if (captureNumberFormatters.size >= MAX_CAPTURE_NUMBER_FORMATTERS) {
      const oldest = captureNumberFormatters.keys().next().value;
      if (oldest !== undefined) captureNumberFormatters.delete(oldest);
    }
    formatter = new Ctor(locale);
    captureNumberFormatters.set(locale, formatter);
  }
  return formatter.format(count);
}

const queryListProjection = {
  decode({ bytes }: Readonly<{ bytes: Uint8Array }>) {
    const snapshot = DatabaseCaptureResourceSnapshotV1Schema.parse(JSON.parse(utf8Decoder.decode(bytes)));
    if (snapshot.view !== 'queries') throw new Error('Expected the Capture Queries snapshot');
    return snapshot;
  },
};

function selectedWorktree(databaseTarget: DatabaseWorktreeTargetV1) {
  const { workspace, projectKey } = databaseTarget;
  const machineId = workspace.kind === 'managed' ? workspace.controller.machineId : workspace.machineId;
  return {
    source: { kind: 'worktree' as const, serverId: workspace.serverId, machineId, workspaceId: workspace.workspaceId, projectId: projectKey },
    databaseTarget,
  };
}

type Selection = ReturnType<typeof selectedWorktree>;

type ReadState<TResult> =
  | { kind: 'pending' }
  | { kind: 'ready'; value: TResult }
  | { kind: 'failed'; error: unknown };

/** Mount a finite read with its demand. Changing the selected item or closing the panel ends that read. */
function useCaptureRead<TResult extends { ok: true }>(
  id: DatabaseActionIdV1,
  input: object | null,
  parse: (raw: unknown) => TResult | DatabaseFailureV1,
) {
  const host = usePluginHostApi();
  const [settled, setSettled] = React.useState<Readonly<{ input: object; attempt: number; state: ReadState<TResult> }> | null>(null);
  const [attempt, retry] = React.useReducer(value => value + 1, 0);
  React.useEffect(() => {
    if (input === null) return;
    const request = input;
    const controller = new AbortController();
    const { signal } = controller;
    async function read() {
      try {
        const result = parse(await host.executeAction({
          pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId, localId: databaseActionLocalIdV1(id),
        }, projectNativeJsonValueForTransport(request), { signal }));
        if (signal.aborted) return;
        setSettled({ input: request, attempt, state: result.ok ? { kind: 'ready', value: result } : {
          kind: 'failed', error: new WorkbenchOperationError(result),
        } });
      } catch (error) {
        if (signal.aborted) return;
        setSettled({ input: request, attempt, state: { kind: 'failed', error } });
      }
    }
    void read();
    return () => controller.abort();
  }, [host, id, input, parse, attempt]);
  const state: ReadState<TResult> = settled?.input === input && settled.attempt === attempt ? settled.state : { kind: 'pending' };
  return { state, retry };
}

function CaptureReadStatus({ state, retry }: Readonly<{
  state: Exclude<ReadState<unknown>, { kind: 'ready' }>;
  retry: () => void;
}>) {
  const t = usePluginTranslation();
  const error = state.kind === 'failed' ? state.error : undefined;
  const execution = React.useMemo(() => projectPluginActionRejectionV1(error, t), [error, t]);
  // The shared loading line, the shape of what is coming, rather than a sentence about reading.
  if (state.kind === 'pending') return <LoadingState layout="line" rows={2} />;
  return <Action.Failure execution={execution}
    onRetry={retry} retryLabel={t('plugins.database.retry', 'Try again')} />;
}

export function WorktreeCaptureQueries({ target }: Readonly<{ target: DatabaseWorktreeTargetV1 }>) {
  const selection = React.useMemo(() => selectedWorktree(target), [target]);
  // Another database starts its own list at the newest page.
  return <CaptureQueryList key={workbenchTargetKey(target)} selection={selection} />;
}

/**
 * The statements the app ran, through the capture owner's Queries list: a row opens its statement beside the list
 * (pushed in its place where both do not fit), and "Show older" adds the next page below the rows already read.
 */
function CaptureQueryList({ selection }: Readonly<{ selection: Selection }>) {
  const { locale } = useSurfaceContext();
  const t = usePluginTranslation();
  const [openId, setOpenId] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<Readonly<{
    before: DatabaseCaptureCursorV1;
    anchor: readonly DatabaseCaptureSummaryV1[];
    items: readonly DatabaseCaptureSummaryV1[];
  }> | null>(null);
  const { value: head, refresh } = useLivePluginResourceProjection({
    hostRead: 'telemetry.capture',
    input: {
      action: { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId,
        localId: databaseActionLocalIdV1(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1) },
      input: projectNativeJsonValueForTransport({ ...selection, page: { limit } }),
    },
  }, queryListProjection, snapshot => snapshot);
  const result = head.value?.result;
  const baseline = result?.ok ? result : null;
  const coverage = head.value?.coverage;
  const gap = coverage && coverage.lostObservations > 0
    ? [
      t('plugins.database.capture.lost', '{count} observations were missed',
        { count: formatLostObservationsCount(locale, coverage.lostObservations) }),
      coverage.reason === 'store_busy'
        ? t('plugins.database.capture.lastGapStoreBusy', 'The latest gap occurred while Capture was saving another batch.')
        : null,
    ].filter(Boolean).join('. ')
    : null;
  const newest = baseline?.items ?? emptyQueries;
  // A history page belongs to a contiguous current list. After a full turnover or
  // clear, start paging from the new head so its intervening rows remain reachable.
  const input = React.useMemo(() => history ? { ...selection, page: { limit, before: history.before } } : null, [selection, history]);
  const { state, retry } = useCaptureRead<Extract<DatabaseCaptureQueriesListResultV1, { ok: true }>>(
    DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, input, DatabaseCaptureQueriesListResultV1Schema.parse);
  const page = history && state.kind === 'ready' ? state.value : null;
  const retained = React.useMemo(() => page ? [...(history?.items ?? []), ...page.items] : history?.items ?? emptyQueries, [history, page]);
  const items = React.useMemo(() => {
    if (!history) return newest;
    return mergeCaptureHistory(newest, history.anchor, retained, queryKey);
  }, [history, newest, retained]);
  const detached = baseline && history && items === null;
  if (detached) setHistory(null);
  const held = detached ? null : history;
  const detail = React.useMemo(() => ({
    openId,
    onOpenChange: setOpenId,
    render: (query: DatabaseCaptureSummaryV1) => <CaptureQueryDetail key={query.id} selection={selection} query={query} />,
  }), [openId, selection]);
  const next = held ? page?.nextCursor : baseline?.nextCursor;
  const more = next
    ? { onPress: () => setHistory({ before: next, anchor: held?.anchor ?? newest, items: retained }), busy: false }
    : held && state.kind === 'pending' ? { onPress: () => undefined, busy: true } : null;
  const failure = React.useMemo(
    () => head.error ?? (result && !result.ok ? new WorkbenchOperationError(result) : null),
    [head.error, result],
  );
  if (!baseline && failure) {
    return <CaptureReadStatus state={{ kind: 'failed', error: failure }} retry={refresh} />;
  }
  return <Stack gap="medium" grow>
    {gap ? <ContentInset><Text tone="warning" value={gap} /></ContentInset> : null}
    <CaptureQueries items={items ?? newest} loading={!baseline} locale={locale} detail={detail} more={more} />
    {failure ? <CaptureReadStatus state={{ kind: 'failed', error: failure }} retry={refresh} /> : null}
    {held && state.kind === 'failed' ? <CaptureReadStatus state={state} retry={retry} /> : null}
  </Stack>;
}

function CaptureQueryDetail({ selection, query }: Readonly<{
  selection: Selection;
  query: DatabaseCaptureSummaryV1;
}>) {
  const t = usePluginTranslation();
  const input = React.useMemo(() => ({ ...selection, id: query.id }), [selection, query.id]);
  const { state, retry } = useCaptureRead<Extract<DatabaseCaptureQueryGetResultV1, { ok: true }>>(
    DATABASE_CAPTURE_QUERY_GET_ACTION_ID_V1, input, DatabaseCaptureQueryGetResultV1Schema.parse);
  const [inspect, setInspect] = React.useState(false);
  if (state.kind !== 'ready') return <CaptureReadStatus state={state} retry={retry} />;
  return <Stack gap="small">
    <CapturedQueryDetail detail={state.value.detail} />
    {query.traceId ? inspect
      ? <CaptureRequestDetail selection={selection} traceId={query.traceId} />
      : <Button size="small" variant="secondary"
        title={t('plugins.database.capture.inspectRequest', 'Inspect request')} onPress={() => setInspect(true)} />
      : null}
  </Stack>;
}

function CaptureRequestDetail({ selection, traceId }: Readonly<{ selection: Selection; traceId: string }>) {
  const t = usePluginTranslation();
  const input = React.useMemo(() => ({ ...selection, traceId, page: { limit } }), [selection, traceId]);
  const { state, retry } = useCaptureRead<Extract<DatabaseCaptureTraceGetResultV1, { ok: true }>>(
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, input, DatabaseCaptureTraceGetResultV1Schema.parse);
  const [selectedFindingId, setSelectedFindingId] = React.useState<string>();
  if (state.kind !== 'ready') return <CaptureReadStatus state={state} retry={retry} />;
  const title = t('plugins.database.capture.likelyNPlusOne', 'Likely N+1');
  const detailed = state.value.findings?.filter(finding => finding.kind === 'suspected_n_plus_one') ?? [];
  if (detailed.length) {
    const selected = detailed.find(finding => finding.evidenceIdentity === selectedFindingId)
      ?? (detailed.length === 1 ? detailed[0] : undefined);
    return <Stack gap="small">
      <ItemGroup title={title}>
        {detailed.map(finding => <Item key={finding.evidenceIdentity}
          title={finding.normalizedShape && finding.summary.calls !== undefined
            ? `${displayDatabaseStatementShape(finding.normalizedShape)} × ${finding.summary.calls}` : finding.title}
          identifier subtitle={finding.exercise}
          selected={detailed.length > 1 ? finding.evidenceIdentity === selectedFindingId : undefined}
          onPress={detailed.length > 1 ? () => setSelectedFindingId(finding.evidenceIdentity) : undefined} />)}
      </ItemGroup>
      {selected ? <ContentInset><CaptureFindingBrief key={selected.evidenceIdentity} finding={selected} /></ContentInset> : null}
    </Stack>;
  }
  const findings = state.value.repeatedQueries.filter(query => query.kind === 'suspected_n_plus_one');
  if (!findings.length) return <Text tone="secondary">
    {t('plugins.database.capture.noLikelyNPlusOne', 'No likely N+1 queries in this request')}
  </Text>;
  return <ItemGroup title={title}>
    {findings.map(query => <Item key={JSON.stringify([query.requestSpanId, query.shape])}
      title={`${displayDatabaseStatementShape(query.shape)} × ${query.repetitionCount}`} identifier subtitle={query.explanation} />)}
  </ItemGroup>;
}
