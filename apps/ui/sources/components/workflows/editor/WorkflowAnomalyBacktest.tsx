import * as React from 'react';

import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1, WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveExternalActionTargetFromInputV1 } from '@happier-dev/protocol/actions/externalActionTargetSelectors';
import { formatQualifiedPluginActionId } from '@happier-dev/protocol/plugins/actions/invocation';
import { WorkflowAnomalyBacktestResultV1Schema, type WorkflowAnomalyBacktestInputV1 } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';
import { findWorkflowBlock } from '@happier-dev/protocol/workflows/workflowDefinitionEditV1';
import type { WorkflowCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';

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

type BacktestInput = Omit<Extract<WorkflowAnomalyBacktestInputV1, { robustScoreThreshold: number }>, 'previewTo'>;
type BacktestSummary = Readonly<{ anomalies: number; evaluated: number; skipped: number }>;
type BacktestState = { kind: 'idle' | 'loading' | 'failed' }
    | { kind: 'refused'; refusal: string }
    | { kind: 'ready'; summary: BacktestSummary };
const seriesActionId = formatQualifiedPluginActionId(WORKFLOW_METRIC_SERIES_PLUGIN_ACTION_V1);

function BacktestPreview({ input, testID }: Readonly<{ input: BacktestInput; testID: string }>) {
    const editorLifetime = useWorkflowAccountLifetime();
    const abort = React.useRef<AbortController | null>(null);
    const [state, setState] = React.useState<BacktestState>({ kind: 'idle' });
    React.useEffect(() => () => abort.current?.abort(), [editorLifetime]);

    const preview = async () => {
        if (abort.current) return;
        const accountLifetime = editorLifetime === undefined ? captureActiveServerAccountScopeLifetime() : editorLifetime;
        if (!accountLifetime?.isCurrent()) return;
        const controller = new AbortController();
        abort.current = controller;
        const retirement = accountLifetime.onRetire(() => controller.abort());
        setState({ kind: 'loading' });
        try {
            const actionId = WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1;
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
            setState({ kind: 'ready', summary: { anomalies, evaluated, skipped: result.points.length - evaluated } });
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
        <WorkflowQuietAction testID={testID}
            label={t(state.kind === 'loading' ? 'workflows.condition.anomalyBacktestLoading' : 'workflows.condition.anomalyBacktest')}
            onPress={() => { void preview(); }} />
        {state.kind === 'ready' ? <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyBacktestSummary', state.summary)}</Text> : null}
        {state.kind === 'refused' ? <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyBacktestRefused', { refusal: state.refusal })}</Text> : null}
        {state.kind === 'failed' ? <Text style={workflowEditorStyles.metaText}>{t('workflows.condition.anomalyBacktestFailed')}</Text> : null}
    </>;
}

export function WorkflowAnomalyBacktest({ condition, draft, testID }: Readonly<{
    condition: Extract<WorkflowCondition, { kind: 'anomaly' }>;
    draft: WorkflowEditorDraft;
    testID: string;
}>) {
    const machineId = React.useContext(WorkflowStepPlaceContext)?.target?.machineId;
    if (condition.series.path.length !== 0) return null;
    const source = findWorkflowBlock(draft, condition.series.producer.blockId);
    if (source?.kind !== 'action' || source.actionId !== seriesActionId) return null;
    const { viewRef, range } = source.input;
    if (viewRef?.kind !== 'literal' || range?.kind !== 'metric_series_range') return null;
    const input: BacktestInput = {
        viewRef: viewRef.value,
        ...(machineId === undefined ? {} : { machineId }),
        granularity: range.granularity,
        seasonality: condition.seasonality,
        robustScoreThreshold: condition.robustScoreThreshold,
        minAbsoluteChange: condition.minAbsoluteChange,
        minPercentChange: condition.minPercentChange,
    };
    return <BacktestPreview key={JSON.stringify(input)} input={input} testID={testID} />;
}
