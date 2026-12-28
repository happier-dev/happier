import { Collection, displayDatabaseStatementShape, useHappierCollection, type CollectionAnatomy, type CollectionField } from '@happier-dev/plugin-ui/components';
import * as React from 'react';
import {
  DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
  databaseActionLocalIdV1,
} from '@happier-dev/database-protocol';
import {
  DatabaseFindingDismissResultV1ProtocolSchema,
  DatabaseFindingReadResultV1Schema,
  DatabaseFindingsListResultV1Schema,
  type DatabaseFindingsListResultV1,
  type DatabaseRelationV1,
  type DatabaseStatsReadV1,
  type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { isPluginError } from '@happier-dev/plugin-sdk';
import { Action, Button, CodeBlock, ContentInset, ErrorState, Icon, IconButton, LoadingState, Metric, Row, ScrollArea, Select, Stack, Text, usePluginTranslation, type PluginTranslate } from '@happier-dev/plugin-ui';
import { type PluginActionExecution, useExecutePluginAction } from '@happier-dev/plugin-ui/hostApi';
import { databaseMeanTimeMs, type DatabaseFindingReason } from '../../../insights/presentation.js';
import { workbenchTargetKey } from '../../../targetIdentity.js';
import { statsContinuationOffset, useSchemaStatsPage, useWorkbenchInstance, WorkbenchProvider } from '../../hooks.js';
import { databaseFailureDetails } from '../../operationError.js';
import { createResource } from '../../resource.js';
import { useResource } from '../../resourceHooks.js';
import { ACTIVITY_READ } from './ActivityView.js';
import { describeTableFigures, tableFigureFields } from './TablesView.js';
import { useDetailIsPage } from './detailIsPage.js';
import { InsightsSetup } from './InsightsSetup.js';
import { MountedNativeFindingBrief, type FindingBriefMenuEntry } from './FindingBrief.js';
import { formatCount, formatDuration, formatMoment, formatPercent, ratio } from './format.js';
import { useCopyText } from './CopyText.js';
import { STATEMENTS_BY_TOTAL_TIME, statementExplainHint } from './statements.js';
import { InsightsSchemaSelection } from './TablesView.js';
import { CataloguePagination } from '../CataloguePagination.js';

const listAction = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_LIST_ACTION_ID_V1);
const readAction = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1);
const dismissAction = databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1);
type EvidenceGroup = 'statements' | 'tables' | 'indexes' | 'activity';

function useFindingAction(action: typeof listAction | typeof readAction,
  target: DatabaseTargetV1, request: DatabaseStatsReadV1, recordKey?: string) {
  const instance = useWorkbenchInstance();
  const { client } = instance;
  const { execute } = useExecutePluginAction(action);
  const resource = React.useMemo(() => createResource(async signal => {
    const subscriptionId = await client.readDemandSubscriptionId?.(target, signal);
    signal.throwIfAborted();
    return execute(projectNativeJsonValueForTransport({ target, request,
      ...(recordKey === undefined ? {} : { recordKey }),
      ...(subscriptionId === undefined ? {} : { subscriptionId }),
    }), { signal });
  }, undefined, () => {
    instance.renewStatisticsDemand(workbenchTargetKey(target), request.group);
  }), [instance, client, execute, target, request, recordKey]);
  const snapshot = useResource(resource);
  React.useEffect(() => () => resource.cancel(), [resource]);
  const execution = snapshot.data ?? { status: 'idle' as const };
  const error = snapshot.error;
  const demandError = snapshot.status !== 'failed' ? null : {
    details: isPluginError(error) ? `${error.code} (${error.message})` : error instanceof Error ? error.message : undefined,
  };
  return { execution, refresh: resource.refresh, demandError };
}

function Failure({ details, retry }: Readonly<{ details?: string; retry: () => void }>) {
  const t = usePluginTranslation();
  return <ErrorState layout="line" title={t('plugins.database.insights.findingsUnavailable', 'Findings could not be read')}
    details={details} onRetry={retry} retryLabel={t('plugins.database.retry', 'Try again')} />;
}

export function NativeFindings({ target, targetKey, onOpenConsole, onDetailIsPageChange }: Readonly<{
  target: DatabaseTargetV1; targetKey: string;
  onOpenConsole?: (sql: string) => void;
  /** A phone's opened finding is the page: what stands above the list steps aside. */
  onDetailIsPageChange?: (isPage: boolean) => void;
}>) {
  const t = usePluginTranslation();
  const [group, setGroup] = React.useState<EvidenceGroup>('statements');
  const groups = [
    { value: 'statements', label: t('plugins.database.insights.statements', 'Statements') },
    { value: 'tables', label: t('plugins.database.insights.tables', 'Tables') },
    { value: 'indexes', label: t('plugins.database.insights.indexes', 'Indexes') },
    { value: 'activity', label: t('plugins.database.insights.activity', 'Activity') },
  ] as const;
  const choice = <Select presentation="segmented" label={t('plugins.database.insights.findingGroup', 'Evidence')} options={groups} value={group}
    onChange={value => { const selected = groups.find(option => option.value === value); if (selected) setGroup(selected.value); }} />;
  const shared = { target, choice, onOpenConsole, onDetailIsPageChange };
  return group === 'tables' || group === 'indexes' ? (
    <InsightsSchemaSelection targetKey={targetKey}>
      {schema => <SchemaFindings key={JSON.stringify([group, schema])} {...shared} group={group} schema={schema} />}
    </InsightsSchemaSelection>
  ) : <FindingsGroup key={group} {...shared}
    request={group === 'statements' ? STATEMENTS_BY_TOTAL_TIME : ACTIVITY_READ} />;
}

type FindingsView = Readonly<{
  target: DatabaseTargetV1;
  /** Which evidence the list reads, at the list's head. */
  choice: React.ReactNode;
  onOpenConsole?: (sql: string) => void;
  onDetailIsPageChange?: (isPage: boolean) => void;
}>;

function SchemaFindings({ group, schema, ...view }: FindingsView & Readonly<{
  group: 'tables' | 'indexes'; schema: string;
}>) {
  const { request, next, previousPage } = useSchemaStatsPage(workbenchTargetKey(view.target), schema, group);
  return <FindingsGroup {...view} request={request} page={{ kind: group, next, previousPage }} />;
}

/** The figures behind a finding and any advice they support. */
function describeReason(reason: DatabaseFindingReason, summary: Finding['summary'], t: PluginTranslate, listTimeMs?: number): {
  why: string; next?: string;
} {
  switch (reason) {
    case 'high_total_time':
      return { why: t('plugins.database.insights.reasonHighTotalTime', '{count} calls took {time}, {share} of the time in this list', {
        count: formatCount(summary.calls, { full: true }) ?? '—',
        time: formatDuration(summary.totalTimeMs) ?? '—',
        share: formatPercent(ratio(summary.totalTimeMs, listTimeMs)) ?? '—',
      }) };
    case 'slow': {
      const time = formatDuration(databaseMeanTimeMs(BigInt(summary.calls ?? '0'), summary.totalTimeMs ?? 0)) ?? '';
      return { why: t('plugins.database.insights.reasonSlow', 'Takes {time} on average', { time }),
        next: t('plugins.database.insights.nextSlow', 'Ask an agent to find what slows it down, such as a missing index.') };
    }
    case 'dead_rows':
      return { why: t('plugins.database.insights.reasonDeadRows', 'This table has many dead rows'),
        next: t('plugins.database.insights.nextDeadRows', 'Consider running VACUUM or reviewing automatic vacuum settings for this table.') };
    case 'full_scans':
      return { why: t('plugins.database.insights.reasonFullScans', 'Most scans read the whole table'),
        next: t('plugins.database.insights.nextFullScans', 'An index on the columns it is filtered by may help.') };
    case 'unused_index':
      return { why: t('plugins.database.insights.reasonUnusedIndex', 'No read has used it since statistics started'),
        next: t('plugins.database.insights.nextUnusedIndex', 'It still costs every write. Check replicas and rare jobs before removing it.') };
    case 'blocked':
      return { why: t('plugins.database.insights.reasonBlocked', 'Waits for another session'),
        next: t('plugins.database.insights.nextBlocked', 'Open Activity to see the session that holds the lock.') };
  }
}

type Finding = Extract<DatabaseFindingsListResultV1, { ok: true }>['findings'][number];
const findingKey = (finding: Finding) => finding.recordKey;
const NO_FINDINGS: readonly Finding[] = [];
const EMPTY_SET: ReadonlySet<string> = new Set();

const tableFigures = ({ summary }: Pick<Finding, 'summary'>) => ({ ...summary.maintenance, size: summary.size });

/** The choice of evidence, when it was read, and Refresh, in one line above the findings. */
function FindingsLead({ choice, asOfMs, refresh }: Readonly<{ choice: React.ReactNode; asOfMs?: number; refresh: () => void }>) {
  const t = usePluginTranslation();
  return <ContentInset>
    <Row gap="small" align="center" justify="space-between" wrap>
      {choice}
      <Row gap="small" align="center">
        {asOfMs === undefined ? null : <Text tone="secondary" variant="meta"
          value={t('plugins.database.insights.asOf', 'as of {time}', { time: formatMoment(asOfMs) })} />}
        <IconButton accessibilityLabel={t('plugins.database.refresh', 'Refresh')} icon={<Icon name="refresh" />} onPress={refresh} />
      </Row>
    </Row>
  </ContentInset>;
}

function FindingsGroup({ target, request, choice, onOpenConsole, onDetailIsPageChange, page }: FindingsView & Readonly<{
  request: DatabaseStatsReadV1;
  page?: Readonly<{ kind: 'tables' | 'indexes'; next: (offset: number) => void; previousPage?: () => void }>;
}>) {
  const t = usePluginTranslation();
  const instance = useWorkbenchInstance();
  const [openKey, setOpenKey] = React.useState<string | null>(null);
  const [detailIsPage, setDetailIsPage] = React.useState(false);
  const reportDetailIsPage = React.useCallback((isPage: boolean) => {
    setDetailIsPage(isPage);
    onDetailIsPageChange?.(isPage);
  }, [onDetailIsPageChange]);
  const [hidden, setHidden] = React.useState<ReadonlySet<string>>(() => new Set());
  const { execution, refresh, demandError } = useFindingAction(listAction, target, request);
  const parsed = React.useMemo(
    () => (execution.status === 'success' ? DatabaseFindingsListResultV1Schema.safeParse(execution.result) : null),
    [execution],
  );
  const listed = parsed?.success && parsed.data.ok ? parsed.data : null;
  const setup = request.group === 'statements' && parsed?.success && !parsed.data.ok && 'observation' in parsed.data
    ? parsed.data.observation : undefined;
  const listTimeMs = listed?.observation.summary.totalTimeMs;
  const listReason = React.useCallback((finding: Finding) => describeReason(finding.reason, finding.summary, t, listTimeMs),
    [listTimeMs, t]);
  const findings = React.useMemo(
    () => listed?.findings.filter(finding => !finding.dismissalKey || !hidden.has(finding.dismissalKey)) ?? NO_FINDINGS,
    [hidden, listed],
  );
  const byKey = React.useMemo(() => new Map(findings.map(finding => [finding.recordKey, finding])), [findings]);
  const model = useHappierCollection({
    items: findings, keyOf: findingKey, openKey: openKey !== null && byKey.has(openKey) ? openKey : null, onOpenChange: setOpenKey,
  });
  const anatomy = React.useMemo<CollectionAnatomy<Finding>>(() => {
    const calls = ({ summary }: Finding) => summary.calls === undefined ? null : formatCount(summary.calls, { full: true }) ?? summary.calls;
    const time = ({ summary }: Finding) => formatDuration(summary.totalTimeMs);
    const name = ({ object, normalizedShape }: Finding) => object ? object.kind === 'index' ? object.name : object.relation.name
      : normalizedShape ? displayDatabaseStatementShape(normalizedShape) || undefined : undefined;
    const title = (finding: Finding) => name(finding)
      ?? (request.group === 'statements' ? t('plugins.database.insights.shapeHiddenTitle', 'Statement text hidden')
        : finding.summary.blocking ? t('plugins.database.insights.findingBlockers', '{count} blockers', { count: String(finding.summary.blocking.blockers) })
          : t('plugins.database.insights.sourceRecords', '{count} records', { count: String(finding.summary.records) }));
    const why = (finding: Finding) => listReason(finding).why;
    return {
      glyph: () => null,
      loadingGlyph: false,
      title,
      titleIdentifier: finding => name(finding) !== undefined,
      byline: why,
      accessibilityLabel: finding => `${title(finding)}, ${why(finding)}`,
      columnTitles: { title: request.group === 'statements' ? t('plugins.database.insights.statement', 'Statement')
        : request.group === 'tables' ? t('plugins.database.insights.table', 'Table')
          : t('plugins.database.insights.findings', 'Findings') },
      fields: [
        { key: 'reason', title: t('plugins.database.insights.reason', 'What’s wrong'), minWidth: 220, priority: 5,
          render: finding => <Text variant="body" value={why(finding)} /> },
        ...request.group === 'tables' ? tableFigureFields(tableFigures, t) : request.group !== 'statements' ? [] : [
        { key: 'calls', title: t('plugins.database.insights.calls', 'Calls'), minWidth: 92, priority: 1, align: 'end',
          render: finding => <Text variant="body" value={calls(finding) ?? '—'} /> },
        { key: 'total', title: t('plugins.database.insights.totalTime', 'Total time'), minWidth: 110, priority: 2, align: 'end',
          render: finding => <Text variant="body" numberOfLines={1} value={time(finding) ?? '—'} /> },
      ] satisfies CollectionField<Finding>[]],
    };
  }, [request.group, listReason, t]);
  const offset = statsContinuationOffset(listed?.completeness);
  const lead = detailIsPage ? null : <FindingsLead choice={choice} asOfMs={listed?.observation.observedWindow.toMs} refresh={refresh} />;
  const failure = demandError ? <Failure details={demandError.details} retry={refresh} />
    : execution.status === 'idle' || execution.status === 'pending' || listed ? null
      : execution.status !== 'success' ? <Action.Failure execution={execution} onRetry={refresh} retryLabel={t('plugins.database.retry', 'Try again')} />
        : <Failure {...(parsed?.success && !parsed.data.ok ? { details: databaseFailureDetails(parsed.data) } : {})} retry={refresh} />;
  return <Stack gap="medium" grow>
    {lead}
    {setup ? <InsightsSetup observation={setup} descriptor={instance.target(workbenchTargetKey(target))} onRetry={refresh} />
      : failure ?? <Collection
      testID="database-insights-findings"
      accessibilityLabel={t('plugins.database.insights.findings', 'Findings')}
      model={model}
      anatomy={anatomy}
      presentation="table"
      detail="auto"
      detailOpenIntent="explicit"
      collapsedGroups={EMPTY_SET}
      loading={listed === null}
      empty={listed ? <ContentInset><Text tone="secondary" value={page && (!listed.completeness.complete || page.previousPage)
        ? t('plugins.database.insights.nothingFoundOnPage', 'Nothing found on this page')
        : t('plugins.database.insights.nothingFound', 'Nothing found')} /></ContentInset> : null}
      minListWidth={420}
      minDetailWidth={340}
      preferredListRatio={0.62}
      detailBackLabel={t('plugins.database.insights.findings', 'Findings')}
      detailHeader={key => {
        const object = byKey.get(key)?.object;
        const title = object
          ? object.kind === 'index' ? object.name : object.relation.name
          : request.group === 'statements' ? t('plugins.database.insights.statement', 'Statement')
            : t('plugins.database.insights.findings', 'Findings');
        return { title };
      }}
      renderDetail={(key, { pushed }) => {
        const finding = byKey.get(key);
        return finding === undefined ? null : <WorkbenchProvider instance={instance}>
          <NativeFinding key={key} target={target} request={request} recordKey={key} isPage={pushed}
            statementReason={request.group === 'statements' ? listReason(finding) : undefined}
            onOpenConsole={onOpenConsole} onDetailIsPageChange={reportDetailIsPage} relation={finding.object?.relation} dismissalKey={finding.dismissalKey}
            onDismiss={dismissed => {
              setHidden(current => new Set([...current, dismissed]));
              setOpenKey(null);
            }} />
        </WorkbenchProvider>;
      }}
    />}
    {page && !detailIsPage && (page.previousPage || offset !== undefined) ? <ContentInset><CataloguePagination kind={page.kind} previousPage={page.previousPage}
      nextPage={offset === undefined ? undefined : () => page.next(offset)} /></ContentInset> : null}
  </Stack>;
}

function NativeFinding({ target, request, recordKey, isPage, onOpenConsole, onDetailIsPageChange, relation, dismissalKey, onDismiss,
  statementReason }: Readonly<{
  target: DatabaseTargetV1; request: DatabaseStatsReadV1; recordKey: string;
  /** Pushed over its list (a phone): the finding is the page. */
  isPage: boolean;
  onOpenConsole?: (sql: string) => void;
  onDetailIsPageChange: (isPage: boolean) => void;
  relation?: DatabaseRelationV1;
  dismissalKey?: string; onDismiss: (key: string) => void;
  statementReason?: ReturnType<typeof describeReason>;
}>) {
  const t = usePluginTranslation();
  useDetailIsPage(isPage, onDetailIsPageChange);
  const selectedRequest = React.useMemo(() => {
    if (relation && (request.group === 'tables' || request.group === 'indexes')) {
      return { ...request, selection: { relation } };
    }
    return request;
  }, [relation, request]);
  const { execution, refresh, demandError } = useFindingAction(readAction, target, selectedRequest, recordKey);
  const dismiss = useExecutePluginAction(dismissAction);
  const [dismissError, setDismissError] = React.useState<string | PluginActionExecution | null>(null);
  const parsed = React.useMemo(
    () => (execution.status === 'success' ? DatabaseFindingReadResultV1Schema.safeParse(execution.result) : null),
    [execution],
  );
  const rawShape = parsed?.success && parsed.data.ok ? parsed.data.finding.normalizedShape : undefined;
  const shape = rawShape ? displayDatabaseStatementShape(rawShape) : undefined;
  const copy = useCopyText(shape, t('plugins.database.insights.copyStatement', 'Copy statement'));
  if (demandError) return <Failure details={demandError.details} retry={refresh} />;
  if (execution.status === 'idle' || execution.status === 'pending') {
    return <LoadingState layout="line" rows={3} />;
  }
  if (execution.status !== 'success') {
    return <Action.Failure execution={execution} onRetry={refresh} retryLabel={t('plugins.database.retry', 'Try again')} />;
  }
  if (!parsed?.success) return <Failure retry={refresh} />;
  if (!parsed.data.ok) return <Failure details={databaseFailureDetails(parsed.data)} retry={refresh} />;
  const { finding } = parsed.data;
  // Only the ranked list can explain a statement's share of time.
  const reason = statementReason ?? (finding.reason ? describeReason(finding.reason, finding.summary, t) : null);
  const table = finding.object?.kind === 'table' ? describeTableFigures(tableFigures(finding), t) : null;
  const { calls, totalTimeMs } = finding.summary;
  const mean = calls === undefined || totalTimeMs === undefined ? null : formatDuration(databaseMeanTimeMs(BigInt(calls), totalTimeMs));
  const total = formatDuration(totalTimeMs);
  const dismissFinding = async () => {
    if (!dismissalKey) return;
    setDismissError(null);
    const result = await dismiss.execute(projectNativeJsonValueForTransport({ target, dismissalKey }));
    if (result.status === 'pending') return;
    if (result.status === 'success' && DatabaseFindingDismissResultV1ProtocolSchema.safeParse(result.result).success) {
      onDismiss(dismissalKey);
    } else {
      setDismissError('code' in result ? result
        : t('plugins.database.insights.dismissFailed', 'The finding could not be dismissed.'));
    }
  };
  // As a statement's detail reads (dbInsights/findings): the statement in the code face, what it costs, then one action in
  // sight and the rest, Dismiss included, behind More.
  const more: FindingBriefMenuEntry[] = [];
  if (shape) more.push({ item: { id: 'copy-statement', label: copy.label, icon: copy.icon, keepMenuOpen: true },
    onSelect: copy.copy });
  if (dismissalKey) more.push({
    item: { id: 'dismiss-finding', label: t('plugins.database.insights.dismissFinding', 'Dismiss finding'),
      destructive: true, disabled: dismiss.execution.status === 'pending' },
    onSelect: dismissFinding,
  });
  return <ScrollArea><Stack gap="large">
    {shape ? <CodeBlock code={shape} language="sql" wrap /> : null}
    <ContentInset>
      <Stack gap="large">
        {!shape && finding.omittedTextReason ? <Text tone="secondary" value={t('plugins.database.insights.shapeHidden', 'The database didn’t share this statement’s text.')} /> : null}
        {reason ? <Stack gap="xsmall">
          <Text variant="title" value={reason.why} />
          {reason.next ? <Text tone="secondary" value={reason.next} /> : null}
        </Stack> : null}
        {table === null ? null : table.byline === null
          ? <Text tone="secondary" value={t('plugins.database.insights.findingNoFigures', 'This database reports no figures for it')} />
          : <Stack gap="medium">
            <Row gap="large" wrap>
              {table.size ? <Metric size="stat" showLabel label={t('plugins.database.insights.size', 'Size')} value={table.size} /> : null}
              {table.rows ? <Metric size="stat" showLabel label={t('plugins.database.insights.rows', 'Rows')} value={table.rows} /> : null}
              {table.dead ? <Metric size="stat" showLabel label={t('plugins.database.insights.deadRows', 'Dead rows')} value={table.dead} /> : null}
            </Row>
            <Stack gap="xsmall">
              {table.scans ? <Text tone="secondary" value={table.scans} /> : null}
              {table.dead ? <Text tone="secondary"
                value={t('plugins.database.insights.findingDeadRows', 'Dead rows are space a vacuum hasn’t reclaimed yet')} /> : null}
            </Stack>
          </Stack>}
        {calls !== undefined || total ? <Row gap="large" wrap>
          {calls !== undefined ? <Metric size="stat" showLabel label={t('plugins.database.insights.calls', 'Calls')}
            value={formatCount(calls, { full: true }) ?? calls} /> : null}
          {total ? <Metric size="stat" showLabel label={t('plugins.database.insights.totalTime', 'Total time')} value={total} /> : null}
          {mean ? <Metric size="stat" showLabel label={t('plugins.database.insights.mean', 'Mean')} value={mean} /> : null}
        </Row> : null}
        {shape && onOpenConsole ? <Text tone="secondary" variant="meta" value={statementExplainHint(t)} /> : null}
        <MountedNativeFindingBrief target={target} recordKey={recordKey} request={selectedRequest} finding={finding} more={more}
          lead={shape && onOpenConsole ? <Button variant="primary" title={t('plugins.database.insights.openConsole', 'Open in Console')}
            onPress={() => onOpenConsole(shape)} /> : null} />
      </Stack>
    </ContentInset>
    {typeof dismissError === 'string' ? <ErrorState layout="line" title={dismissError} />
      : dismissError && <Action.Failure execution={dismissError} />}
  </Stack></ScrollArea>;
}
