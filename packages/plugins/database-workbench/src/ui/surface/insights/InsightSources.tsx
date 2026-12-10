import { displayDatabaseStatementShape } from '@happier-dev/plugin-ui/components';
import * as React from 'react';
import { buildProductionCaptureFindingDismissalInputV1 } from '@happier-dev/database-protocol';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk';
import { databaseActionLocalIdV1 } from '@happier-dev/plugin-sdk/actions';
import type { PluginTargetedContributionSelectionV1 } from '@happier-dev/plugin-sdk/contributions';
import {
  DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1,
  DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1,
  DatabaseFindingDismissResultV1ProtocolSchema,
  DatabaseFindingReadResultV1ProtocolSchema,
  DATABASE_INSIGHT_SOURCES_POINT_REF_V1,
  DatabaseInsightSourceDescriptorV1ProtocolSchema,
  DatabaseInsightSourceOperationSchemasV1 as schemas,
  type DatabaseDescriptorV1,
  type DatabaseFailureV1,
  type DatabaseTargetV1,
} from '@happier-dev/plugin-sdk/database';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import {
  pluginUiTargetedContributionOperationKey,
  selectTargetedContributionOperation,
  type PluginUiJsonObjectV1,
  type PluginUiTargetedContributionOperationV1,
  type PluginUiTargetedContributionsV1,
} from '@happier-dev/plugin-sdk/ui';
import { Action, Button, ContentInset, EmptyState, ErrorState, Item, ItemGroup, Stack, Text, usePluginTranslation, useSurfaceContext } from '@happier-dev/plugin-ui';
import { isPluginUiResourceReadAuthorityLost } from '@happier-dev/plugin-ui/advanced';
import { useExecutePluginAction, usePluginHostApi, usePluginSurfaceActivity } from '@happier-dev/plugin-ui/hostApi';
import { formatCount } from './format.js';
import { FindingBrief } from './FindingBrief.js';

function projectSources(snapshot: PluginUiTargetedContributionsV1 | undefined, database: DatabaseDescriptorV1) {
  if (!snapshot) return [];
  const { pointId, protocol } = DATABASE_INSIGHT_SOURCES_POINT_REF_V1;
  const contributions = snapshot.points.find(point => point.pointId === pointId)?.protocols.find(entry => (
    entry.protocol.id === protocol.id && entry.protocol.version === protocol.version
  ))?.contributions ?? [];
  return contributions.flatMap(entry => {
    const parsed = DatabaseInsightSourceDescriptorV1ProtocolSchema.safeParse(entry.descriptor);
    if (!parsed.success) return [];
    const descriptor = parsed.data;
    if ((descriptor.targetKinds && !descriptor.targetKinds.includes(database.target.kind))
      || (descriptor.engineIds && !descriptor.engineIds.includes(database.engine))) return [];
    const selector = { pointId, protocol, contributor: entry.contributor };
    const list = selectTargetedContributionOperation(snapshot, { ...selector, role: 'list' });
    const detail = selectTargetedContributionOperation(snapshot, { ...selector, role: 'detail' });
    if (!list || !detail) return [];
    return [{ title: descriptor.displayName, list, detail, changeResource: descriptor.changeResourceRef,
      key: JSON.stringify([pluginUiTargetedContributionOperationKey(list), pluginUiTargetedContributionOperationKey(detail)]) }];
  });
}

type Source = ReturnType<typeof projectSources>[number];

export function useInsightSources(database: DatabaseDescriptorV1) {
  const { targetedContributions } = useSurfaceContext();
  return React.useMemo(() => projectSources(targetedContributions, database), [targetedContributions, database]);
}

const sourceReadAction = {
  pluginId: DATABASE_INSIGHT_SOURCES_POINT_REF_V1.pluginId,
  localId: databaseActionLocalIdV1(DATABASE_INSIGHTS_SOURCES_READ_ACTION_ID_V1),
} as const;

type ReadState<TResult> = { kind: 'pending' | 'cancelled' }
  | { kind: 'result'; result: TResult; selection: PluginTargetedContributionSelectionV1 }
  | { kind: 'failed'; error: unknown; retired?: true };

function useSourceRead<TResult>(source: Source, operation: PluginUiTargetedContributionOperationV1, draft: PluginUiJsonObjectV1,
  parse: (raw: unknown) => TResult, invalidateDetail: React.RefObject<(() => void) | null>) {
  const host = usePluginHostApi();
  const { active } = usePluginSurfaceActivity();
  const [state, setState] = React.useState<ReadState<TResult>>({ kind: 'pending' });
  const [revision, retrySelection] = React.useReducer(value => value + 1, 0);
  const readCurrent = React.useRef<(() => void) | null>(null);
  const refresh = React.useCallback(() => { if (readCurrent.current) readCurrent.current(); else retrySelection(); }, []);
  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    const { signal } = controller;
    let subscription: Awaited<ReturnType<typeof host.watchResource>> | undefined;
    setState({ kind: 'pending' });
    async function selectAndObserve() {
      try {
        const selected = await host.selectActionInput({ operation, draft }, { signal });
        if (signal.aborted) return;
        if (selected.kind !== 'submitted') {
          setState({ kind: 'cancelled' });
          return;
        }
        const selectedActionInput = { operation, result: selected };
        const retire = (error: PluginError) => {
          if (!isPluginUiResourceReadAuthorityLost({
            freshness: 'unknown', pending: 'idle', subscription: 'ended',
            error: { code: error.code, message: error.message, diagnostics: error.diagnostics?.map(({ code }) => code) },
          })) return;
          controller.abort();
          subscription?.dispose();
          setState({ kind: 'failed', error, retired: true });
        };
        let reading = false;
        let requested = false;
        const read = async () => {
          requested = true;
          if (reading) return;
          reading = true;
          try {
            while (requested && !signal.aborted) {
              requested = false;
              try {
                const raw = await host.executeAction(sourceReadAction, {
                  ...draft, role: operation.role, sourceSelection: selected.selection,
                }, { signal, selectedActionInput });
                if (!signal.aborted) setState({ kind: 'result', result: parse(raw), selection: selected.selection });
              } catch (error) {
                // A notification received during this read still owns a follow-up read.
                if (!signal.aborted && !requested) setState({ kind: 'failed', error });
              }
            }
          } finally { reading = false; }
        };
        const refreshRead = () => {
          void read();
          if (operation === source.list) invalidateDetail.current?.();
        };
        let invalidatedWhileOpening = false;
        if (operation === source.list) {
          try {
            // One source-level watch covers its list and selected finding.
            subscription = await host.watchResource(source.changeResource, event => {
              if (signal.aborted) return;
              if (event.kind === 'invalidated') {
                if (subscription) refreshRead();
                else invalidatedWhileOpening = true;
              } else if (event.kind === 'error') {
                retire(new PluginError({
                  code: event.code,
                  diagnostics: event.diagnostics.map(code => ({ code, severity: 'error' })),
                }));
              }
            }, { signal, input: draft, selectedActionInput });
            if (signal.aborted) { subscription.dispose(); return; }
          } catch (error) {
            if (!signal.aborted && isPluginError(error)) retire(error);
            if (signal.aborted) return;
          }
        }
        readCurrent.current = refreshRead;
        if (subscription?.initialActionResult !== undefined) {
          setState({ kind: 'result', result: parse(subscription.initialActionResult), selection: selected.selection });
          if (invalidatedWhileOpening) refreshRead();
        } else {
          await read();
        }
      } catch (error) {
        if (!signal.aborted) setState({ kind: 'failed', error });
      }
    }
    void selectAndObserve();
    return () => { readCurrent.current = null; controller.abort(); subscription?.dispose(); };
  }, [active, host, source, operation, draft, revision, parse, invalidateDetail]);
  return { state, refresh };
}

function failureDetails(failure: DatabaseFailureV1): string {
  const reason = ('cause' in failure ? failure.cause?.message : undefined) ?? ('reason' in failure ? failure.reason : undefined);
  return reason ? `${failure.code} (${reason})` : failure.code;
}

function SourceReadStatus<TResult extends { ok: true } | DatabaseFailureV1>({ state, refresh }: Readonly<{
  state: ReadState<TResult>; refresh: () => void;
}>) {
  const t = usePluginTranslation();
  if (state.kind === 'pending') return <Text tone="secondary">{t('plugins.database.insights.sourceLoading', 'Loading findings…')}</Text>;
  if (state.kind === 'cancelled') return <Button size="small" variant="secondary"
    title={t('plugins.database.retry', 'Try again')} onPress={refresh} />;
  const details = state.kind === 'failed'
    ? isPluginError(state.error) ? `${state.error.code} (${state.error.message})` : undefined
    : state.kind === 'result' && !state.result.ok ? failureDetails(state.result) : undefined;
  return <ErrorState layout="line"
    title={t('plugins.database.insights.sourceUnavailable', 'The source could not be read')}
    details={details} onRetry={state.kind === 'failed' && state.retired ? undefined : refresh}
    retryLabel={t('plugins.database.retry', 'Try again')} />;
}

export function InsightSources({ sources, target }: Readonly<{ sources: readonly Source[]; target: DatabaseTargetV1 }>) {
  const [selectedKey, select] = React.useState<string | null>(null);
  const selected = sources.find(source => source.key === selectedKey);
  return <Stack gap="medium" grow>
    <ItemGroup>
      {sources.map(source => <Item key={source.key} title={source.title} selected={source.key === selectedKey}
        onPress={() => select(source.key)} />)}
    </ItemGroup>
    {selected ? <SourceFindings key={selected.key} source={selected} target={target} /> : null}
  </Stack>;
}

function SourceFindings({ source, target }: Readonly<{ source: Source; target: DatabaseTargetV1 }>) {
  const t = usePluginTranslation();
  const [recordKey, selectFinding] = React.useState<string | null>(null);
  const invalidateDetail = React.useRef<(() => void) | null>(null);
  const draft = React.useMemo(() => ({ target: projectNativeJsonValueForTransport(target) }), [target]);
  const read = useSourceRead(source, source.list, draft, schemas.listResult.parse, invalidateDetail);
  if (read.state.kind !== 'result' || !read.state.result.ok) return <SourceReadStatus {...read} />;
  const { findings } = read.state.result;
  const selected = findings.find(finding => finding.recordKey === recordKey);
  return <Stack gap="medium" grow>
    <Button size="small" variant="secondary" title={t('plugins.database.refresh', 'Refresh')} onPress={read.refresh} />
    {findings.length === 0 ? <EmptyState layout="line" title={t('plugins.database.insights.sourceEmpty', 'No findings')} /> : <ItemGroup>
      {findings.map(finding => <Item key={finding.recordKey} title={finding.title} accessibilityLabel={finding.title}
        subtitle={t('plugins.database.insights.sourceRecords', '{count} records', {
          count: formatCount(finding.summary.records) ?? String(finding.summary.records),
        })} selected={recordKey === finding.recordKey} onPress={() => selectFinding(finding.recordKey)} />)}
    </ItemGroup>}
    {selected ? <SourceFinding key={selected.recordKey} source={source} target={target} recordKey={selected.recordKey} invalidateDetail={invalidateDetail} /> : null}
  </Stack>;
}

function SourceFinding({ source, target, recordKey, invalidateDetail }: Readonly<{
  source: Source; target: DatabaseTargetV1; recordKey: string; invalidateDetail: React.RefObject<(() => void) | null>;
}>) {
  const draft = React.useMemo(() => ({ target: projectNativeJsonValueForTransport(target), recordKey }), [target, recordKey]);
  const read = useSourceRead(source, source.detail, draft, schemas.detailResult.parse, invalidateDetail);
  React.useEffect(() => {
    invalidateDetail.current = read.refresh;
    return () => { invalidateDetail.current = null; };
  }, [invalidateDetail, read.refresh]);
  if (read.state.kind !== 'result' || !read.state.result.ok) return <SourceReadStatus {...read} />;
  const { finding } = read.state.result;
  const dismissal = 'verification' in finding ? buildProductionCaptureFindingDismissalInputV1(finding) : undefined;
  const shape = finding.normalizedShape ? displayDatabaseStatementShape(finding.normalizedShape) : undefined;
  const { records, calls, totalTimeMs } = finding.summary;
  const brief = <FindingBrief target={target} recordKey={recordKey} sourceSelection={read.state.selection} sourceBaseline={{
    observedWindow: finding.observedWindow, coverage: finding.coverage,
    summary: { records, ...(calls === undefined ? {} : { calls }), ...(totalTimeMs === undefined ? {} : { totalTimeMs }) },
  }} />;
  return <ContentInset>
    <Stack gap="small">
      {shape || finding.omittedTextReason ? <Text>{shape ?? finding.omittedTextReason}</Text> : null}
      {finding.exercise ? <Text tone="secondary">{finding.exercise}</Text> : null}
      {dismissal ? <ProductionFindingActions key={JSON.stringify(dismissal)} input={dismissal}>{brief}</ProductionFindingActions> : brief}
    </Stack>
  </ContentInset>;
}

function ProductionFindingActions({ input, children }: Readonly<{
  input: NonNullable<ReturnType<typeof buildProductionCaptureFindingDismissalInputV1>>;
  children: React.ReactNode;
}>) {
  const t = usePluginTranslation();
  const { active } = usePluginSurfaceActivity();
  const { execute: read, execution } = useExecutePluginAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_READ_ACTION_ID_V1));
  const dismiss = useExecutePluginAction(databaseActionLocalIdV1(DATABASE_INSIGHTS_FINDINGS_DISMISS_ACTION_ID_V1));
  const { source: { serverId, environmentId }, evidenceKey } = input;
  const operand = React.useMemo(() => ({ source: { kind: 'environment', serverId, environmentId }, evidenceKey }), [serverId, environmentId, evidenceKey]);
  React.useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    void read(operand, { signal: controller.signal });
    return () => controller.abort();
  }, [active, operand, read]);
  const result = execution.status === 'success' ? DatabaseFindingReadResultV1ProtocolSchema.safeParse(execution.result) : null;
  const dismissal = result?.success && result.data.ok && 'dismissed' in result.data ? result.data : null;
  if (dismissal?.dismissed || (dismiss.execution.status === 'success'
    && DatabaseFindingDismissResultV1ProtocolSchema.safeParse(dismiss.execution.result).success)) return null;
  return <>
    {children}
    {dismissal ? <Button size="small" variant="secondary" busy={dismiss.execution.status === 'pending'}
      title={t('plugins.database.insights.dismissFinding', 'Dismiss finding')} onPress={() => { void dismiss.execute(operand); }} /> : null}
    <Action.Failure execution={dismiss.execution} />
  </>;
}
