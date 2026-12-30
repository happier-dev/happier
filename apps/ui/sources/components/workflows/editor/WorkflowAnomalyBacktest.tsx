import * as React from 'react';

import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveExternalActionTargetFromInputV1 } from '@happier-dev/protocol/actions/externalActionTargetSelectors';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { workflowSeriesConditionBacktestPolicy, WorkflowAnomalyBacktestResultV1Schema, type WorkflowAnomalyBacktestInputV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import { evaluateWorkflowMetricSeries } from '@happier-dev/protocol/workflows/workflowMetricAnomalyV1';
import { WorkflowReadingBindingV1Schema } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';

import { Text } from '@/components/ui/text/Text';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { WorkflowEditorDraft } from '@/sync/domains/workflows/workflowEditorDraft';
import { t } from '@/text';

import { useWorkflowAccountLifetime } from '../workflowAccountScope';
import { WorkflowStepPlaceContext } from './WorkflowProjectTargetControl';
import { WorkflowQuietAction } from './WorkflowStepInspector';
import { workflowEditorStyles } from './workflowEditorStyles';

type WithoutPreviewTime<T> = T extends WorkflowAnomalyBacktestInputV1 ? Omit<T, 'previewTo'> : never;
export type WorkflowBacktestInput = WithoutPreviewTime<WorkflowAnomalyBacktestInputV1>;
type BacktestSummary = Readonly<{ anomalies: number; evaluated: number; skipped: number;
    latest: 'anomaly' | 'normal' | 'unavailable' }>;
type BacktestState = { kind: 'idle' | 'loading' | 'failed' }
    | { kind: 'refused'; refusal: string }
    | { kind: 'ready'; summary: BacktestSummary };
const seriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);

export function WorkflowBacktestPreview(props: Readonly<{
    testID: string;
    conditionKind: WorkflowSeriesCondition['kind'];
}> & (Readonly<{ input: WorkflowBacktestInput }> | Readonly<{
    accountLifetime: ReturnType<typeof useWorkflowAccountLifetime>;
    resolveInput: (lifetime: NonNullable<ReturnType<typeof useWorkflowAccountLifetime>>, signal: AbortSignal) => Promise<WorkflowBacktestInput>;
}>)) {
    const workflowLifetime = useWorkflowAccountLifetime();
    const editorLifetime = 'accountLifetime' in props ? props.accountLifetime : workflowLifetime;
    const summaryKey = props.conditionKind === 'anomaly' ? 'workflows.condition.anomalyBacktestSummary' : 'workflows.condition.percentBacktestSummary';
    const abort = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<BacktestState>({ kind: 'idle' });
    const [mode, setMode] = React.useState<'backtest' | 'check'>('backtest');
    React.useEffect(() => () => abort.current?.abort(), [editorLifetime]);

    const preview = async (mode: 'backtest' | 'check') => {
        if (abort.current) return;
        const accountLifetime = editorLifetime === undefined ? captureActiveServerAccountScopeLifetime() : editorLifetime;
        if (!accountLifetime?.isCurrent()) return;
        const controller = new AbortController();
        abort.current = controller;
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setMode(mode);
        setState({ kind: 'loading' });
        try {
            const actionId = WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1;
            const input = 'input' in props ? props.input : await props.resolveInput(accountLifetime, controller.signal);
            const actionInput = { ...input, previewTo: Date.now() };
            const result = await callWorkflowAction({
                actionId,
                input: actionInput,
                context: { externalActionTarget: resolveExternalActionTargetFromInputV1(actionId, actionInput) },
                parseResult: WorkflowAnomalyBacktestResultV1Schema.parse,
                accountLifetime,
                signal: controller.signal,
            });
            if (controller.signal.aborted) return;
            if (result.kind === 'unavailable') {
                setState({ kind: 'refused', refusal: result.reason });
                return;
            }
            let anomalies = 0;
            let evaluated = 0;
            for (const { evaluation } of result.points) {
                if (evaluation.kind === 'anomaly') anomalies++;
                if (evaluation.kind === 'anomaly' || evaluation.kind === 'normal') evaluated++;
            }
            const last = mode === 'check' ? evaluateWorkflowMetricSeries(result.source, actionInput).evaluation.kind : undefined;
            const latest = last === 'anomaly' || last === 'normal' ? last : 'unavailable';
            setState({ kind: 'ready', summary: { anomalies, evaluated, skipped: result.points.length - evaluated, latest } });
        } catch (error) {
            if (!controller.signal.aborted) {
                setState(error instanceof WorkflowActionError && error.code
                    ? { kind: 'refused', refusal: error.code } : { kind: 'failed' });
            }
        } finally {
            retirement.dispose();
            if (abort.current === controller) abort.current = null;
        }
    };

    return editorLifetime === null ? null : <>
        <WorkflowQuietAction testID={props.testID}
            label={t(state.kind === 'loading' && mode === 'backtest' ? 'workflows.condition.anomalyBacktestLoading' : 'workflows.condition.anomalyBacktest')}
            onPress={() => { void preview('backtest'); }} />
        {'resolveInput' in props ? <WorkflowQuietAction testID={`${props.testID}-check-now`}
            label={t(state.kind === 'loading' && mode === 'check' ? 'updates.row.checking' : 'workflows.bi.scheduledCheckNow')}
            onPress={() => { void preview('check'); }} /> : null}
        {state.kind === 'ready' ? <Text style={workflowEditorStyles.metaText}>{mode === 'backtest' ? t(summaryKey, state.summary)
            : t(state.summary.latest === 'anomaly' ? 'workflows.bi.scheduledCheckMatch'
                : state.summary.latest === 'normal' ? 'workflows.bi.scheduledCheckNormal' : 'workflows.bi.hostedResultUnavailable')}</Text> : null}
        {state.kind === 'refused' ? <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyBacktestRefused', { refusal: state.refusal })}</Text> : null}
        {state.kind === 'failed' ? <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyBacktestFailed')}</Text> : null}
    </>;
}

export function WorkflowAnomalyBacktest({ condition, draft, testID }: Readonly<{
    condition: WorkflowSeriesCondition;
    draft: WorkflowEditorDraft;
    testID: string;
}>) {
    const machineId = React.useContext(WorkflowStepPlaceContext)?.target?.machineId;
    const source = findWorkflowBlock(draft, condition.series.producer.blockId);
    if (source?.kind !== 'action') return null;
    const { path } = condition.series;
    const policy = { ...(machineId === undefined ? {} : { machineId }), ...workflowSeriesConditionBacktestPolicy(condition) };
    let input: WorkflowBacktestInput;
    if (source.actionId === WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 && path.length === 1 && path[0] === 'source') {
        const operand = source.input.source;
        if (operand?.kind !== 'literal') return null;
        const binding = WorkflowReadingBindingV1Schema.safeParse(operand.value);
        if (!binding.success) return null;
        input = { ...policy, source: binding.data };
    } else {
        if (source.actionId !== seriesActionId || path.length !== 0) return null;
        const { viewRef, range } = source.input;
        if (viewRef?.kind !== 'literal' || range?.kind !== 'metric_series_range') return null;
        input = { ...policy, viewRef: viewRef.value, granularity: range.granularity };
    }
    return <WorkflowBacktestPreview key={JSON.stringify(input)} input={input} testID={testID} conditionKind={condition.kind} />;
}
