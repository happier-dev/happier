import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ANALYTICS_VIEW_DETAIL_SURFACE_V1,
  analyticsViewDetailLocationV1,
  AnalyticsViewChartPreviewV1Schema,
  isDatabaseQueryAnalyticsViewV1,
  canEditAnalyticsViewChartV1,
  openAnalyticsViewArtifact,
  SAVED_DATABASE_QUERY_READ_ACTION_V1,
  SavedDatabaseQueryReadResultV1Schema,
  type AnalyticsViewChartPreviewV1,
  type AnalyticsViewDefinitionInputV1,
  type AnalyticsViewSeriesMappingV1,
  type AnalyticsViewUpdateInputV1,
} from '@happier-dev/database-protocol/v1';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DatabaseCompletenessV1Schema, DatabaseOperationResultV1Schema, type DatabaseValueV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import { Action, Button, ErrorState, Field, LoadingState, Screen, ScrollArea, Select, Stack, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import { Chart } from '@happier-dev/plugin-ui/components';
import {
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  projectPluginActionRejectionV1,
  useExecutePluginAction,
  usePluginHostApi,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui/hostApi';
import { parameterInput, readConsoleParameter, type ConsoleParameterInputs } from '../consoleParameters.js';
import { isOwnSavedQuery, savedQueryRef, type SavedQuery } from '../savedQueries.js';
import { ConsoleParameters } from './ConsoleParameters.js';

const viewRead = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };
const viewCreate = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create };
const viewUpdate = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.update };
const blankParameter = { type: 'text', text: '' } as const;
const granularities: readonly AnalyticsViewSeriesMappingV1['granularity'][] = ['hour', 'day', 'week'];
type ViewRead = 'chart' | 'columns';

/** The answer was too large, so the source left rows out; a result that goes on page by page is not cut. */
function isCutChart(output: object): boolean {
  const [result, statement] = ['completeness', 'statementCompleteness'].map(field => {
    const read = DatabaseCompletenessV1Schema.safeParse(Reflect.get(output, field));
    return read.success && !read.data.complete ? read.data : undefined;
  });
  return (result ?? statement)?.reason === 'response_envelope';
}

function describeChartRefusal(reason: unknown, t: ReturnType<typeof usePluginTranslation>): string | undefined {
  switch (reason) {
    case 'measure_not_numeric':
      return t('plugins.database.savedQuery.viewMeasureNotNumeric', 'Choose a numeric Measure column.');
    case 'period_start_unaligned':
      return t('plugins.database.savedQuery.viewPeriodStartUnaligned', 'The Period column must contain one start time per selected hour, day, or week.');
    case 'mapped_columns_missing':
      return t('plugins.database.savedQuery.viewMappedColumnsMissing', 'Choose Period and Measure columns that the query returns.');
  }
}

function projectViewReadFailure(error: unknown, t: ReturnType<typeof usePluginTranslation>): PluginActionExecution {
  const failure = projectPluginActionRejectionV1(error, t);
  if (failure.status !== 'error') return failure;
  if (failure.code === 'database_engine_error') {
    const message = t('happier.plugin-ui.state.dataViewQueryFailed', 'The database refused the query. Check the saved query, its columns and what the saved login may read.');
    return { ...failure, message, authoredMessage: message };
  }
  if (failure.code !== 'analytics_view_invalid_source_result') return failure;
  const details = failure.details;
  if (!details || typeof details !== 'object' || !('reason' in details)) return failure;
  const message = describeChartRefusal(details.reason, t);
  return message === undefined ? failure : { ...failure, message, authoredMessage: message };
}

type SavedQueryViewChartEdit = AnalyticsViewUpdateInputV1 & {
  source: Extract<AnalyticsViewUpdateInputV1['source'], { kind: 'database-query' }>;
  presentation: { kind: 'chart'; series: AnalyticsViewSeriesMappingV1 };
};
type OpenedViewChart = { edit: SavedQueryViewChartEdit; cloudAccess: boolean };

/** Open the Board's exact Artifact through the ordinary Account Action. */
export function SavedQueryViewChartPage({ artifactId }: Readonly<{ artifactId: string }>) {
  const host = usePluginHostApi();
  const t = usePluginTranslation();
  const { execute, execution } = useExecutePluginAction('artifact.get');
  const [attempt, setAttempt] = useState(0);
  const [returnFailure, setReturnFailure] = useState<PluginActionExecution>({ status: 'idle' });
  useEffect(() => {
    const request = new AbortController();
    void execute({ artifactId }, { signal: request.signal });
    return () => request.abort();
  }, [artifactId, attempt, execute]);
  const edit = useMemo<PluginActionExecution<OpenedViewChart>>(() => {
    if (execution.status !== 'success') return execution;
    try {
      if (isPluginActionApprovalRequestCreated(execution.result)) {
        throw new PluginError({ code: 'analytics_view_artifact_approval_required', details: execution.result });
      }
      const view = openAnalyticsViewArtifact(execution.result.artifact);
      if (!canEditAnalyticsViewChartV1(view.access)) throw new PluginError({ code: 'permission_denied' });
      if (view.artifactId !== artifactId || !isDatabaseQueryAnalyticsViewV1(view) || view.presentation.kind !== 'chart') {
        throw new PluginError({ code: 'analytics_view_invalid' });
      }
      const { revision, title, source, presentation, parameters } = view;
      return { status: 'success', result: { cloudAccess: view.hostedDataViewId !== undefined,
        edit: { artifactId, expectedRevision: revision, title, source, presentation,
          ...(parameters === undefined ? {} : { parameters }) } } };
    } catch (error) {
      return projectPluginActionRejectionV1(error, t);
    }
  }, [artifactId, execution, t]);

  const unsavedEdits = useRef(false);
  const publishUnsavedEdits = useCallback((unsaved: boolean) => {
    unsavedEdits.current = unsaved;
    void host.setUnsavedChanges(unsaved).catch(() => undefined);
  }, [host]);

  async function returnToView() {
    setReturnFailure({ status: 'idle' });
    try {
      // Cancel gives the edits up and Save has kept them, so the host has nothing left to ask about.
      await host.setUnsavedChanges(false).catch(() => undefined);
      try {
        if (!host.pageBack) throw new PluginError({ code: 'unsupported_method' });
        await host.pageBack();
      } catch (error) {
        if (!(error instanceof Error && 'code' in error && error.code === 'unsupported_method')) throw error;
        // Opened without a way back (an opener outside a tab, or an older one): the View opens again.
        await host.openSurface(ANALYTICS_VIEW_DETAIL_SURFACE_V1, { artifactId }, analyticsViewDetailLocationV1({ artifactId }));
      }
    } catch (error) {
      // The editor stays open with its edits, so leaving it asks again.
      publishUnsavedEdits(unsavedEdits.current);
      setReturnFailure(projectPluginActionRejectionV1(error, t));
    }
  }

  return <Screen><ScrollArea><Stack gap="medium">
    {edit.status === 'success' ? <>
      <Text value={edit.result.edit.title} />
      <SavedQueryViewForm {...edit.result} onUnsavedEdits={publishUnsavedEdits} onDone={() => void returnToView()} />
    </> : edit.status === 'idle' || edit.status === 'pending'
      ? <LoadingState title={t('plugins.database.savedQuery.openingViewParameters', 'Opening query parameters')} />
      : <>
        <Action.Failure execution={edit} />
        <Button title={t('plugins.database.retry', 'Try again')} onPress={() => setAttempt(value => value + 1)} />
      </>}
    <Button title={t('plugins.database.cancel', 'Cancel')} variant="secondary" onPress={returnToView} />
    <Action.Failure execution={returnFailure} />
  </Stack></ScrollArea></Screen>;
}

type EditProps = OpenedViewChart & { onUnsavedEdits(unsaved: boolean): void };
type FormProps = ({ query: SavedQuery } | EditProps) & { onDone(): void };

/** Authors presentation for a pinned saved query through the Analytics Views Actions. */
export function SavedQueryViewForm(props: Readonly<FormProps>) {
  if ('query' in props) return <SavedQueryViewEditor query={props.query} onDone={props.onDone} />;
  const { edit, cloudAccess, onUnsavedEdits, onDone } = props;
  return <SavedQueryViewEdit key={JSON.stringify(edit.source.savedQuery)} edit={edit} cloudAccess={cloudAccess}
    onUnsavedEdits={onUnsavedEdits} onDone={onDone} />;
}

function SavedQueryViewEdit({ edit, cloudAccess, onUnsavedEdits, onDone }: Readonly<EditProps & { onDone(): void }>) {
  const t = usePluginTranslation();
  const { execute, execution } = useExecutePluginAction(SAVED_DATABASE_QUERY_READ_ACTION_V1);
  const [attempt, setAttempt] = useState(0);
  const { ownerAccountId, rowId, revision } = edit.source.savedQuery;
  const read = useCallback((signal?: AbortSignal) =>
    execute({ preferLatestVerifiedFor: { ownerAccountId, rowId, revision } }, { signal }), [execute, ownerAccountId, rowId, revision]);
  useEffect(() => {
    const request = new AbortController();
    void read(request.signal);
    return () => request.abort();
  }, [read, attempt]);
  if (execution.status === 'idle' || execution.status === 'pending') {
    return <LoadingState title={t('plugins.database.savedQuery.openingViewParameters', 'Opening query parameters')} />;
  }
  const query = execution.status === 'success' ? SavedDatabaseQueryReadResultV1Schema.safeParse(execution.result) : null;
  if (query?.success) return <SavedQueryViewEditor query={query.data} edit={edit} cloudAccess={cloudAccess} onUnsavedEdits={onUnsavedEdits} onDone={onDone} />;
  return (
    <Stack gap="small">
      {execution.status === 'success'
        ? <ErrorState title={t('plugins.database.savedQuery.viewParametersUnavailable', 'Couldn’t open query parameters')} />
        : <Action.Failure execution={execution} />}
      <Button title={t('plugins.database.retry', 'Try again')} onPress={() => setAttempt(value => value + 1)} />
    </Stack>
  );
}

function SavedQueryViewEditor(props: Readonly<{ query: SavedQuery; onDone(): void } & Partial<EditProps>>) {
  const t = usePluginTranslation();
  const host = usePluginHostApi();
  const { edit, cloudAccess, onUnsavedEdits, query } = props;
  const [kind, setKind] = useState<'table' | 'chart'>(edit ? 'chart' : 'table');
  const [draftParameters, setDraftParameters] = useState<ConsoleParameterInputs | null>(null);
  const [columns, setColumns] = useState<readonly string[]>([]);
  const [mapping, setMapping] = useState<AnalyticsViewSeriesMappingV1>(() => edit?.presentation.series ?? {
    periodColumn: '', measureColumn: '', granularity: 'day',
  });
  const [chart, setChart] = useState<AnalyticsViewChartPreviewV1 & { cut: boolean }>();
  const [execution, setExecution] = useState<PluginActionExecution>({ status: 'idle' });
  const [pendingRead, setPendingRead] = useState<ViewRead | null>(null);
  const reading = pendingRead !== null;
  const activeRead = useRef<AbortController | null>(null);
  useEffect(() => () => activeRead.current?.abort(), []);
  // Leaving the editor page any other way (its tab, the phone's Back) asks first, through the host's own guard.
  const series = edit?.presentation.series;
  const unsaved = series !== undefined && (draftParameters !== null || mapping.periodColumn !== series.periodColumn
    || mapping.measureColumn !== series.measureColumn || mapping.granularity !== series.granularity);
  useEffect(() => {
    onUnsavedEdits?.(unsaved);
  }, [onUnsavedEdits, unsaved]);

  const upgrading = edit !== undefined && query.revision > edit.source.savedQuery.revision;
  const slots = query.parameters.map(({ name, defaultValue }, index) => {
    const source = upgrading ? query.chartParameterSources?.[index] : index;
    const value = (source == null ? undefined : edit?.parameters?.[source]) ?? defaultValue;
    return { index: index + 1, placeholder: name, defaultInput: value === undefined ? blankParameter : parameterInput(value) };
  });
  const inputs = draftParameters ?? [];
  const values = slots.map(slot => {
    const input = inputs[slot.index - 1] ?? slot.defaultInput;
    return input === blankParameter ? undefined : readConsoleParameter(input);
  });
  const parameters = values.filter((value): value is DatabaseValueV1 => value !== undefined);
  const invalidParameters = parameters.length !== values.length;
  const submittedParameters = draftParameters !== null || (upgrading && edit?.parameters !== undefined)
    ? parameters : edit?.parameters;
  const table = {
    title: edit?.title ?? query.label,
    source: { kind: 'database-query', savedQuery: savedQueryRef(query) },
    ...(submittedParameters === undefined ? {} : { parameters: submittedParameters }),
    presentation: { kind: 'table' },
  } satisfies AnalyticsViewDefinitionInputV1;
  const definition: AnalyticsViewDefinitionInputV1 = kind === 'table' ? table : {
    ...table,
    presentation: { kind: 'chart', series: mapping },
  };
  const canPreview = mapping.periodColumn !== '' && mapping.measureColumn !== '' && mapping.periodColumn !== mapping.measureColumn;

  function resetResult() {
    activeRead.current?.abort();
    activeRead.current = null;
    setPendingRead(null);
    setChart(undefined);
    setExecution({ status: 'idle' });
  }

  async function read(presentation: ViewRead) {
    resetResult();
    const request = new AbortController();
    activeRead.current = request;
    setPendingRead(presentation);
    try {
      const output = await host.executeAction(viewRead, projectNativeJsonValueForTransport({
        definition: presentation === 'chart' ? definition : table,
      }), { signal: request.signal });
      if (request.signal.aborted) return;
      if (isPluginActionApprovalRequestCreated(output)) {
        await host.notify(t('plugins.database.savedQuery.viewApprovalPending', 'Sent for approval')).catch(() => undefined);
        return;
      }
      if (presentation === 'chart' && output && typeof output === 'object' && 'chart' in output) {
        setChart({ ...AnalyticsViewChartPreviewV1Schema.parse(output.chart), cut: isCutChart(output) });
        return;
      }
      const result = DatabaseOperationResultV1Schema.parse(
        output && typeof output === 'object' && 'result' in output ? output.result : output,
      );
      if (!result.ok) throw new PluginError({ code: result.code, details: result });
      if (presentation !== 'columns' || result.operation !== 'statement.run') {
        throw new PluginError({ code: 'analytics_view_invalid_source_result' });
      }
      const [statement, other] = result.results.filter(item => item.columns.length > 0);
      if (!statement || other) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
      const names = statement.columns.map(column => column.name);
      const distinct = names.filter((name, index) => name && names.indexOf(name) === index && names.lastIndexOf(name) === index);
      if (distinct.length < 2) throw new PluginError({ code: 'analytics_view_invalid_source_result' });
      setColumns(distinct);
      setMapping(previous => ({
        ...previous,
        periodColumn: distinct.includes(previous.periodColumn) ? previous.periodColumn : '',
        measureColumn: distinct.includes(previous.measureColumn) ? previous.measureColumn : '',
      }));
    } catch (error) {
      if (!request.signal.aborted) setExecution(projectViewReadFailure(error, t));
    } finally {
      if (activeRead.current === request) {
        activeRead.current = null;
        setPendingRead(null);
      }
    }
  }

  function settleView(value: PluginUiActionControlExecution) {
    const settled = projectPluginActionControlExecutionV1(value, t);
    if (isPluginActionConfirmationDeclined(settled)) return;
    if (settled.status !== 'success') {
      setExecution(settled);
      return;
    }
    const pending = isPluginActionApprovalRequestCreated(settled.result);
    props.onDone();
    const message = pending ? t('plugins.database.savedQuery.viewApprovalPending', 'Sent for approval')
      : cloudAccess ? t('plugins.database.savedQuery.viewUpdatedCloudStopped',
        'Data View updated. Its Cloud schedules stop until access is given again; create its alerts and digests again.')
      : edit ? t('plugins.database.savedQuery.viewUpdated', 'Data View updated')
        : t('plugins.database.savedQuery.viewCreated', 'Data View created');
    void host.notify(message).catch(() => undefined);
    const created = settled.result;
    if (!edit && !pending && created && typeof created === 'object' && 'artifactId' in created && typeof created.artifactId === 'string') {
      const view = { artifactId: created.artifactId };
      void host.openSurface(ANALYTICS_VIEW_DETAIL_SURFACE_V1, view, analyticsViewDetailLocationV1(view)).catch(() => undefined);
    }
  }

  const presentationLabel = t('plugins.database.savedQuery.viewPresentation', 'Presentation');
  const periodLabel = t('plugins.database.savedQuery.periodColumn', 'Period column');
  const measureLabel = t('plugins.database.savedQuery.measureColumn', 'Measure column');
  const granularityLabel = t('plugins.database.savedQuery.granularity', 'Granularity');
  const columnOptions = columns.map(name => ({ value: name, label: name }));
  const chartMode = kind === 'chart';

  return (
    <Stack gap="small">
      {!edit ? (
        <Field label={presentationLabel}>
          <Select presentation="field" label={presentationLabel} value={kind} options={[
            { value: 'table', label: t('plugins.database.savedQuery.viewTable', 'Table') },
            { value: 'chart', label: t('plugins.database.savedQuery.viewChart', 'Chart') },
          ]} onChange={(value) => {
            if (value !== 'table' && value !== 'chart') return;
            resetResult();
            setKind(value);
          }} />
        </Field>
      ) : null}
      <ConsoleParameters slots={slots} inputs={inputs}
        onChange={(next) => {
          resetResult();
          setColumns([]);
          setDraftParameters(next);
        }} />
      {chartMode ? (
        <Stack gap="small">
          <Button title={t('plugins.database.savedQuery.readColumns', 'Read columns')} busy={pendingRead === 'columns'}
            disabled={reading || invalidParameters} onPress={() => void read('columns')} />
          {columns.length > 0 ? (
            <Stack gap="small">
              <Field label={periodLabel}>
                <Select presentation="field" label={periodLabel} value={mapping.periodColumn} options={columnOptions}
                  onChange={periodColumn => {
                    if (typeof periodColumn !== 'string') return;
                    resetResult();
                    setMapping(previous => ({ ...previous, periodColumn }));
                  }} />
              </Field>
              <Field label={measureLabel}>
                <Select presentation="field" label={measureLabel} value={mapping.measureColumn} options={columnOptions}
                  onChange={measureColumn => {
                    if (typeof measureColumn !== 'string') return;
                    resetResult();
                    setMapping(previous => ({ ...previous, measureColumn }));
                  }} />
              </Field>
              <Field label={granularityLabel}>
                <Select presentation="field" label={granularityLabel} value={mapping.granularity} options={granularities.map(value => ({
                  value, label: value === 'hour' ? t('plugins.database.savedQuery.hour', 'Hour')
                    : value === 'day' ? t('plugins.database.savedQuery.day', 'Day') : t('plugins.database.savedQuery.week', 'Week'),
                }))} onChange={granularity => {
                  if (granularity !== 'hour' && granularity !== 'day' && granularity !== 'week') return;
                  resetResult();
                  setMapping(previous => ({ ...previous, granularity }));
                }} />
              </Field>
              <Button title={t('plugins.database.savedQuery.previewView', 'Preview')} busy={pendingRead === 'chart'}
                disabled={!canPreview || invalidParameters || reading} onPress={() => void read('chart')} />
            </Stack>
          ) : null}
          {chart ? (
            <Stack gap="small">
              <Chart testID="workbench-saved-query-view-preview" label={mapping.measureColumn}
                style={chart.style} period points={chart.rows.map(row => ({ x: row.key, y: row.value, partial: row.partial }))}
                partialLabel={t('plugins.database.savedQuery.toDate', '(to date)')} />
              {chart.cut ? <Text tone="secondary" value={isOwnSavedQuery(query)
                ? t('plugins.database.savedQuery.cutNarrowQuery', 'Only part of the results is shown. Narrow the query to see the rest.')
                : t('plugins.database.savedQuery.cut', 'Only part of the results is shown.')} />
                : chart.hasMore ? <Text tone="secondary" value={t('plugins.database.savedQuery.moreRows', 'More results are available from the source.')} /> : null}
            </Stack>
          ) : null}
        </Stack>
      ) : null}
      <Action.Failure execution={execution} />
      <Action.Control action={edit ? viewUpdate : viewCreate}
        title={edit ? t('plugins.database.savedQuery.saveViewChanges', 'Save changes')
          : t('plugins.database.savedQuery.saveView', 'Save Data View')}
        disabled={reading || invalidParameters || (chartMode && !chart)}
        controller={{ prepare: () => ({ input: projectNativeJsonValueForTransport(edit
          ? { ...definition, artifactId: edit.artifactId, expectedRevision: edit.expectedRevision }
          : definition) }), onSettled: settleView }} />
    </Stack>
  );
}
