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
import { Action, Badge, Button, CodeBlock, ContentInset, Item, ItemGroup, LoadingState, Metric, Row, Stack, Text, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import {
  CaptureQueries, CaptureQueryDetail as CapturedQueryDetail, Collection, displayDatabaseStatementShape,
  formatHappierDataValue, formatHappierDuration, useHappierCollection, type CollectionAnatomy,
} from '@happier-dev/plugin-ui/components';
import { projectPluginActionRejectionV1, useLivePluginResourceProjection, usePluginHostApi } from '@happier-dev/plugin-ui/hostApi';
import { workbenchTargetKey } from '../../../targetIdentity.js';
import { WorkbenchOperationError } from '../../operationError.js';
import { CaptureFindingBrief } from './FindingBrief.js';
import { formatDuration } from './format.js';

const limit = PLUGIN_DAEMON_DATABASE_DEFAULT_LIMITS_V1.maximumResultRows;
const emptyQueries: readonly DatabaseCaptureSummaryV1[] = [];
type QueryPage = Extract<DatabaseCaptureQueriesListResultV1, { ok: true }>;
type QueryGroup = NonNullable<QueryPage['groups']>[number];
type ExampleRequest = NonNullable<QueryGroup['exampleRequest']>;
const emptyGroups: readonly QueryGroup[] = [];
const groupKey = (group: QueryGroup) => JSON.stringify(group.shape);
const noCollapsedGroups: ReadonlySet<string> = new Set();

function requestRoute(request: ExampleRequest | null) {
  return request?.route ? [request.method, request.route].filter(Boolean).join(' ') : null;
}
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

type DetailIsPageChange = (isPage: boolean) => void;

export function WorktreeCaptureQueries({ target, onDetailIsPageChange }: Readonly<{
  target: DatabaseWorktreeTargetV1;
  onDetailIsPageChange: DetailIsPageChange;
}>) {
  const selection = React.useMemo(() => selectedWorktree(target), [target]);
  // Another database starts its own list at the newest page.
  return <CaptureQueryList key={workbenchTargetKey(target)} selection={selection} onDetailIsPageChange={onDetailIsPageChange} />;
}

/** The capture owner computes the statistics across the retained Worktree member. */
function CaptureQueryList({ selection, onDetailIsPageChange }: Readonly<{
  selection: Selection;
  onDetailIsPageChange: DetailIsPageChange;
}>) {
  const { locale } = useSurfaceContext();
  const t = usePluginTranslation();
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const [history, setHistory] = React.useState<Readonly<{
    offset: number;
    anchor: QueryPage;
    groups: readonly QueryGroup[];
  }> | null>(null);
  const { value: head, refresh } = useLivePluginResourceProjection({
    hostRead: 'telemetry.capture',
    input: {
      action: { pluginId: DATABASE_CAPTURE_RESOURCE_REF_V1.pluginId,
        localId: databaseActionLocalIdV1(DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1) },
      input: projectNativeJsonValueForTransport({ ...selection, page: { limit }, queryView: { kind: 'groups' } }),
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
  // Offsets belong to one ordering. A live update can move a statement across the page boundary.
  const held = history?.anchor === baseline ? history : null;
  if (history && !held) setHistory(null);
  const input = React.useMemo(() => held
    ? { ...selection, page: { limit }, queryView: { kind: 'groups', offset: held.offset } }
    : null, [selection, held]);
  const { state, retry } = useCaptureRead<QueryPage>(
    DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, input, DatabaseCaptureQueriesListResultV1Schema.parse);
  const page = held && state.kind === 'ready' ? state.value : null;
  const newest = baseline?.groups ?? emptyGroups;
  const groups = React.useMemo(() => {
    if (!held) return newest;
    // An arrival may land between a snapshot and its finite continuation. Keep the first occurrence of each shape.
    const accumulated = new Map(newest.map(group => [groupKey(group), group]));
    for (const group of [...held.groups, ...(page?.groups ?? emptyGroups)]) {
      const key = groupKey(group);
      if (!accumulated.has(key)) accumulated.set(key, group);
    }
    return [...accumulated.values()];
  }, [held, newest, page]);
  const groupsByKey = React.useMemo(() => new Map(groups.map(group => [groupKey(group), group])), [groups]);
  const selectedKey = openKey !== null && groupsByKey.has(openKey) ? openKey : null;
  if (openKey !== selectedKey) setOpenKey(selectedKey);
  const model = useHappierCollection({ items: groups, keyOf: groupKey, openKey: selectedKey, onOpenChange: setOpenKey });
  const label = t('plugins.telemetry.capture.queries', 'Queries');
  const anatomy = React.useMemo<CollectionAnatomy<QueryGroup>>(() => {
    const title = (group: QueryGroup) => group.shape === null
      ? t('plugins.telemetry.capture.unnamedQuery', 'Statement')
      : displayDatabaseStatementShape(group.shape);
    const where = (group: QueryGroup) => requestRoute(group.exampleRequest) ?? group.callsite;
    const calls = (group: QueryGroup) => formatHappierDataValue(group.calls, locale);
    const p95 = (group: QueryGroup) => formatDuration(group.p95Ms) ?? '—';
    const perRequest = (group: QueryGroup) => group.executionsPerRequest === null
      ? '—' : formatHappierDataValue(group.executionsPerRequest, locale);
    const likely = t('plugins.database.capture.likelyNPlusOne', 'Likely N+1');
    const facts = (group: QueryGroup) => [
      t('plugins.database.capture.callsValue', '{count} calls', { count: calls(group) }),
      t('plugins.database.capture.p95Value', '{duration} p95', { duration: p95(group) }),
      group.executionsPerRequest === null ? null
        : t('plugins.database.capture.perRequestValue', '{count} per request', { count: perRequest(group) }),
    ];
    const tag = (group: QueryGroup) => group.likelyNPlusOne
      ? <Badge value={likely} tone="warning" variant="tinted" /> : null;
    return {
      glyph: () => null,
      loadingGlyph: false,
      title,
      titleIdentifier: true,
      titleMinWidth: 200,
      byline: where,
      listDetail: group => facts(group).filter(Boolean).join(' · '),
      titleSuffix: group => where(group) || group.likelyNPlusOne ? <Row gap="small" align="center">
        {tag(group)}
        {where(group) ? <Text variant="meta" tone="secondary" value={where(group) ?? undefined} /> : null}
      </Row> : null,
      bylineLead: tag,
      accessibilityLabel: group => [title(group), ...facts(group), group.likelyNPlusOne ? likely : null, where(group)]
        .filter(Boolean).join(', '),
      columnTitles: { title: t('plugins.telemetry.capture.statement', 'Statement') },
      fields: [
        { key: 'calls', title: t('plugins.database.capture.calls', 'Calls'), minWidth: 64, priority: 3, align: 'end',
          render: group => <Text value={calls(group)} /> },
        { key: 'p95', title: t('plugins.database.capture.p95', 'p95'), minWidth: 72, priority: 2, align: 'end',
          render: group => <Text value={p95(group)} /> },
        { key: 'perRequest', title: t('plugins.database.capture.perRequest', 'Per request'), minWidth: 96, priority: 1, align: 'end',
          render: group => <Text value={perRequest(group)} /> },
      ],
    };
  }, [locale, t]);
  const failure = React.useMemo(
    () => head.error ?? (result && !result.ok ? new WorkbenchOperationError(result) : null),
    [head.error, result],
  );
  if (!baseline && failure) {
    return <CaptureReadStatus state={{ kind: 'failed', error: failure }} retry={refresh} />;
  }
  const next = held ? page?.nextGroupOffset : baseline?.nextGroupOffset;
  const loadingMore = held !== null && state.kind === 'pending';
  return <Stack gap="medium" grow>
    {gap ? <ContentInset><Text tone="warning" value={gap} /></ContentInset> : null}
    <Collection
      testID="telemetry.capture.queryGroups"
      accessibilityLabel={label}
      model={model}
      anatomy={anatomy}
      presentation="table"
      scroll="page"
      collapsedGroups={noCollapsedGroups}
      loading={!baseline}
      empty={<Text tone="secondary" value={t('plugins.telemetry.capture.noQueries', 'No queries in this window')} />}
      detail="auto"
      detailBackLabel={label}
      detailHeader={key => {
        const group = groupsByKey.get(key);
        return group ? { title: anatomy.title(group), subtitle: requestRoute(group.exampleRequest) ?? group.callsite ?? undefined }
          : { title: label };
      }}
      renderDetail={(key, context) => {
        const group = groupsByKey.get(key);
        return group ? <CaptureGroupDetail key={key} selection={selection} group={group}
          isPage={context.pushed} onDetailIsPageChange={onDetailIsPageChange} /> : null;
      }}
      minListWidth={460}
      minDetailWidth={380}
      preferredListRatio={0.65}
      afterRows={baseline && (next !== undefined || loadingMore) ? <Button
        title={t('plugins.database.capture.moreStatements', 'Show more')}
        variant="secondary" size="small" busy={loadingMore} disabled={loadingMore}
        onPress={() => {
          if (next !== undefined) setHistory({
            anchor: baseline, offset: next, groups: [...(held?.groups ?? emptyGroups), ...(page?.groups ?? emptyGroups)],
          });
        }}
      /> : undefined}
    />
    {failure ? <CaptureReadStatus state={{ kind: 'failed', error: failure }} retry={refresh} /> : null}
    {held && state.kind === 'failed' ? <CaptureReadStatus state={state} retry={retry} /> : null}
  </Stack>;
}

/** One opened group owns its finite execution cursor and the selected execution. */
function CaptureGroupDetail({ selection, group, isPage, onDetailIsPageChange }: Readonly<{
  selection: Selection;
  group: QueryGroup;
  isPage: boolean;
  onDetailIsPageChange: DetailIsPageChange;
}>) {
  React.useLayoutEffect(() => {
    onDetailIsPageChange(isPage);
    return () => onDetailIsPageChange(false);
  }, [isPage, onDetailIsPageChange]);
  const t = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const [history, setHistory] = React.useState<Readonly<{
    before: DatabaseCaptureCursorV1;
    items: readonly DatabaseCaptureSummaryV1[];
  }> | null>(null);
  const [selected, setSelected] = React.useState<DatabaseCaptureSummaryV1 | null>(null);
  const { shape } = group;
  const before = history?.before;
  const input = React.useMemo(() => ({
    ...selection,
    page: { limit, ...(before ? { before } : {}) },
    queryView: { kind: 'executions', shape },
  }), [selection, before, shape]);
  const { state, retry } = useCaptureRead<QueryPage>(
    DATABASE_CAPTURE_QUERIES_LIST_ACTION_ID_V1, input, DatabaseCaptureQueriesListResultV1Schema.parse);
  const page = state.kind === 'ready' ? state.value : null;
  const items = React.useMemo(() => history
    ? [...history.items, ...(page?.items ?? emptyQueries)]
    : page?.items ?? emptyQueries, [history, page]);
  if (selected) return <Stack gap="medium">
    <ContentInset>
      <Stack gap="medium">
        <Button size="small" variant="secondary" title={t('plugins.database.capture.backToExecutions', 'Back to executions')}
          onPress={() => setSelected(null)} />
        <CaptureQueryDetail key={selected.id} selection={selection} query={selected} />
      </Stack>
    </ContentInset>
  </Stack>;
  const next = page?.nextCursor;
  const example = group.likelyNPlusOne ? group.exampleRequest : null;
  const exampleRoute = requestRoute(group.exampleRequest);
  const statement = group.shape === null ? null : displayDatabaseStatementShape(group.shape);
  // One statement reads like the Statements detail (lab dbInsights/localN1): the SQL, what it costs, where it is
  // called from, the request evidence, then its executions.
  return <Stack gap="large">
    {statement ? <CodeBlock code={statement} language="sql" wrap
      copyLabel={t('plugins.database.insights.copyStatement', 'Copy statement')}
      copiedLabel={t('plugins.database.insights.copied', 'Copied')} /> : null}
    <ContentInset>
      <Stack gap="large">
        <Row gap="large" wrap>
          <Metric size="stat" showLabel label={t('plugins.database.capture.calls', 'Calls')}
            value={formatHappierDataValue(group.calls, locale)} />
          <Metric size="stat" showLabel label={t('plugins.database.capture.p95', 'p95')}
            value={formatDuration(group.p95Ms) ?? '—'} />
          {group.executionsPerRequest === null ? null : <Metric size="stat" showLabel
            label={t('plugins.database.capture.perRequest', 'Per request')}
            value={formatHappierDataValue(group.executionsPerRequest, locale)} />}
        </Row>
        {group.callsite || exampleRoute ? <Stack gap="small">
          {group.callsite ? <Stack gap="xsmall">
            <Text variant="meta" tone="secondary" value={t('plugins.database.capture.calledFrom', 'Called from')} />
            <Text variant="code" value={group.callsite} />
          </Stack> : null}
          {exampleRoute ? <Text variant="meta" tone="secondary" value={t(
            'plugins.database.capture.exampleRequest', 'Example request: {route}', { route: exampleRoute },
          )} /> : null}
        </Stack> : null}
        {example ? <CaptureRequestDetail selection={selection} traceId={example.traceId} example={{ shape, spanId: example.spanId }} /> : null}
      </Stack>
    </ContentInset>
    <ContentInset><Text variant="label" value={t('plugins.database.capture.executions', 'Executions')} /></ContentInset>
    <CaptureQueries items={items} loading={state.kind === 'pending'} locale={locale} onOpen={setSelected}
      more={next ? { onPress: () => setHistory({ before: next, items }), busy: false }
        : history && state.kind === 'pending' ? { onPress: () => undefined, busy: true } : null} />
    {state.kind === 'failed' ? <CaptureReadStatus state={state} retry={retry} /> : null}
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

function CaptureRequestDetail({ selection, traceId, example }: Readonly<{
  selection: Selection;
  traceId: string;
  example?: Readonly<{ shape: string | null; spanId: string }>;
}>) {
  const t = usePluginTranslation();
  const { locale } = useSurfaceContext();
  const input = React.useMemo(() => ({ ...selection, traceId, page: { limit } }), [selection, traceId]);
  const { state, retry } = useCaptureRead<Extract<DatabaseCaptureTraceGetResultV1, { ok: true }>>(
    DATABASE_CAPTURE_TRACE_GET_ACTION_ID_V1, input, DatabaseCaptureTraceGetResultV1Schema.parse);
  const [selectedFindingId, setSelectedFindingId] = React.useState<string>();
  if (state.kind !== 'ready') return <CaptureReadStatus state={state} retry={retry} />;
  const title = t('plugins.database.capture.likelyNPlusOne', 'Likely N+1');
  const repetitions = state.value.repeatedQueries.filter(query => query.kind === 'suspected_n_plus_one');
  const findings = example ? repetitions.filter(query => query.shape === example.shape && query.requestSpanId === example.spanId)
    : repetitions;
  const traceFindings = state.value.findings?.filter(finding => finding.kind === 'suspected_n_plus_one') ?? [];
  // A database-scoped trace omits the request span summaries. It still returns the exact
  // repetition for a span, but its finding brief has only the request's internal observation key.
  // Attach that brief only when the trace has one repetition and one brief for this shape.
  const matchingBriefs = example && findings.length === 1 && repetitions.filter(query => query.shape === example.shape).length === 1
    ? traceFindings.filter(finding => finding.normalizedShape === example.shape) : [];
  const detailed = example ? (matchingBriefs.length === 1 ? matchingBriefs : []) : traceFindings;
  if (detailed.length) {
    const selected = detailed.find(finding => finding.evidenceIdentity === selectedFindingId)
      ?? (detailed.length === 1 ? detailed[0] : undefined);
    return <Stack gap="small">
      <ItemGroup title={title}>
        {detailed.map(finding => <Item key={finding.evidenceIdentity}
          title={finding.normalizedShape && finding.summary.calls !== undefined
            ? `${displayDatabaseStatementShape(finding.normalizedShape)} × ${finding.summary.calls}` : finding.title}
          identifier subtitle={example && finding.summary.totalTimeMs !== undefined
            ? `${formatHappierDuration(finding.summary.totalTimeMs, locale)} · ${finding.exercise}` : finding.exercise}
          selected={detailed.length > 1 ? finding.evidenceIdentity === selectedFindingId : undefined}
          onPress={detailed.length > 1 ? () => setSelectedFindingId(finding.evidenceIdentity) : undefined} />)}
      </ItemGroup>
      {selected ? <ContentInset><CaptureFindingBrief key={selected.evidenceIdentity} finding={selected} /></ContentInset> : null}
    </Stack>;
  }
  if (!findings.length) return <Text tone="secondary">
    {t('plugins.database.capture.noLikelyNPlusOne', 'No likely N+1 queries in this request')}
  </Text>;
  return <ItemGroup title={title}>
    {findings.map(query => <Item key={JSON.stringify([query.requestSpanId, query.shape])}
      title={`${displayDatabaseStatementShape(query.shape)} × ${query.repetitionCount}`} identifier subtitle={example
        ? `${formatHappierDuration(query.totalDatabaseTimeMs, locale)} · ${query.explanation}` : query.explanation} />)}
  </ItemGroup>;
}
