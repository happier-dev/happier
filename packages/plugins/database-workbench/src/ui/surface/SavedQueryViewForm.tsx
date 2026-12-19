import { useEffect, useRef, useState } from 'react';
import {
  AnalyticsViewChartPreviewV1Schema,
  type AnalyticsViewChartPreviewV1,
  type AnalyticsViewDefinitionInputV1,
  type AnalyticsViewSeriesMappingV1,
  type AnalyticsViewUpdateInputV1,
} from '@happier-dev/database-protocol/v1';
import { isPluginActionApprovalRequestCreated } from '@happier-dev/plugin-sdk/actions';
import { DatabaseOperationResultV1Schema, type DatabaseValueV1 } from '@happier-dev/plugin-sdk/database';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { projectNativeJsonValueForTransport } from '@happier-dev/plugin-sdk/protocol';
import { ANALYTICS_VIEWS_PLUGIN_ID, ANALYTICS_VIEW_ACTION_IDS } from '@happier-dev/plugin-sdk/resources';
import type { PluginUiActionControlExecution } from '@happier-dev/plugin-sdk/ui';
import { Action, Button, Field, Select, Stack, Text, usePluginTranslation } from '@happier-dev/plugin-ui';
import { Chart } from '@happier-dev/plugin-ui/components';
import {
  isPluginActionConfirmationDeclined,
  projectPluginActionControlExecutionV1,
  projectPluginActionRejectionV1,
  usePluginHostApi,
  type PluginActionExecution,
} from '@happier-dev/plugin-ui/hostApi';
import { parameterInput, readConsoleParameter, type ConsoleParameterInput } from '../consoleParameters.js';
import { savedQueryRef, type SavedQuery } from '../savedQueries.js';
import { ConsoleParameters } from './ConsoleParameters.js';

const viewRead = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.read };
const viewCreate = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.create };
const viewUpdate = { pluginId: ANALYTICS_VIEWS_PLUGIN_ID, localId: ANALYTICS_VIEW_ACTION_IDS.update };
const blankParameter = { type: 'text', text: '' } as const;
const granularities: readonly AnalyticsViewSeriesMappingV1['granularity'][] = ['hour', 'day', 'week'];
type ViewRead = 'chart' | 'columns';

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
  if (failure.status !== 'error' || failure.code !== 'analytics_view_invalid_source_result') return failure;
  const details = failure.details;
  if (!details || typeof details !== 'object' || !('reason' in details)) return failure;
  const message = describeChartRefusal(details.reason, t);
  return message === undefined ? failure : { ...failure, message, authoredMessage: message };
}

export type SavedQueryViewChartEdit = AnalyticsViewUpdateInputV1 & {
  source: Extract<AnalyticsViewUpdateInputV1['source'], { kind: 'database-query' }>;
  presentation: { kind: 'chart'; series: AnalyticsViewSeriesMappingV1 };
};

type FormProps = ({ query: SavedQuery } | { edit: SavedQueryViewChartEdit }) & { onDone(): void };

/** Authors presentation for a pinned saved query through the Analytics Views Actions. */
export function SavedQueryViewForm(props: Readonly<FormProps>) {
  const t = usePluginTranslation();
  const host = usePluginHostApi();
  const edit = 'edit' in props ? props.edit : undefined;
  const [kind, setKind] = useState<'table' | 'chart'>(edit ? 'chart' : 'table');
  const [draftParameters, setDraftParameters] = useState<readonly ConsoleParameterInput[] | null>(null);
  const [columns, setColumns] = useState<readonly string[]>([]);
  const [mapping, setMapping] = useState<AnalyticsViewSeriesMappingV1>(() => edit?.presentation.series ?? {
    periodColumn: '', measureColumn: '', granularity: 'day',
  });
  const [chart, setChart] = useState<AnalyticsViewChartPreviewV1>();
  const [execution, setExecution] = useState<PluginActionExecution>({ status: 'idle' });
  const [pendingRead, setPendingRead] = useState<ViewRead | null>(null);
  const reading = pendingRead !== null;
  const activeRead = useRef<AbortController | null>(null);
  useEffect(() => () => activeRead.current?.abort(), []);

  const slots = 'query' in props ? props.query.parameters.map(({ name, defaultValue }, index) => ({
    index: index + 1, placeholder: name, defaultInput: defaultValue ? parameterInput(defaultValue) : blankParameter,
  })) : [];
  const values = draftParameters?.map(readConsoleParameter) ?? [];
  const parameters = values.filter((value): value is DatabaseValueV1 => value !== undefined);
  const invalidParameters = parameters.length !== values.length;
  const table = {
    ...('query' in props ? {
      title: props.query.label,
      source: { kind: 'database-query' as const, savedQuery: savedQueryRef(props.query) },
      ...(draftParameters === null ? {} : { parameters }),
    } : {
      title: props.edit.title,
      source: props.edit.source,
      ...(props.edit.parameters === undefined ? {} : { parameters: props.edit.parameters }),
    }),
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
        setChart(AnalyticsViewChartPreviewV1Schema.parse(output.chart));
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
      : edit ? t('plugins.database.savedQuery.viewUpdated', 'Data View updated')
        : t('plugins.database.savedQuery.viewCreated', 'Data View created');
    void host.notify(message).catch(() => undefined);
  }

  const presentationLabel = t('plugins.database.savedQuery.viewPresentation', 'Presentation');
  const periodLabel = t('plugins.database.savedQuery.periodColumn', 'Period column');
  const measureLabel = t('plugins.database.savedQuery.measureColumn', 'Measure column');
  const granularityLabel = t('plugins.database.savedQuery.granularity', 'Granularity');
  const columnOptions = columns.map(name => ({ value: name, label: name }));
  const chartMode = kind === 'chart';

  return (
    <Stack gap="small">
      {!edit ? <>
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
        <ConsoleParameters slots={slots} inputs={draftParameters ?? slots.map(slot => slot.defaultInput)}
          onChange={(next) => {
            resetResult();
            setColumns([]);
            setDraftParameters(next);
          }} />
      </> : null}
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
                style={chart.style} points={chart.rows.map(row => ({ x: row.key, y: row.value, partial: row.partial }))}
                partialLabel={t('plugins.database.savedQuery.toDate', '(to date)')} />
              {chart.hasMore ? <Text tone="secondary" value={t('plugins.database.savedQuery.moreRows', 'More results are available from the source.')} /> : null}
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
