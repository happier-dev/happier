import * as React from 'react';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveExternalActionTargetFromInputV1 } from '@happier-dev/protocol/actions/externalActionTargetSelectors';
import { WorkflowAnomalyBacktestResultV1Schema, workflowSeriesConditionBacktestPolicy } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { canHomeCheckDataView, readHostedDataViewBacktestSetup } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { buildViewCheckCondition, type CheckPreview, type CheckSource, type NumericCheckSource, type QualifiedCheckSource, type ViewCheckSource } from './viewCheck';

type CheckPreviewUnavailableReason = Extract<
    ReturnType<typeof WorkflowAnomalyBacktestResultV1Schema.parse>,
    { kind: 'unavailable' }
>['reason'];

/** What the window knows of a View: where its numbers come from, and the numbers themselves once they are read. */
export type CheckPreviewRead<Source extends CheckSource = CheckSource> = Readonly<{
    source: Source | null;
    /** The computer that reads this View, and so the one that looks. */
    machineId: string | null;
    /** The Home can read this View by itself, with every computer off. */
    homeCanLook: boolean;
}> & (Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'ready'; preview: CheckPreview }>
    /** The View has no number over time: no retry changes that. */
    | Readonly<{ kind: 'no_numbers' }>
    | Readonly<{ kind: 'failed'; message: string | null; reason?: CheckPreviewUnavailableReason }>);

const LOADING = { kind: 'loading', source: null, machineId: null, homeCanLook: false } as const;
/** A View whose saved query names no period and number to follow. */
const WITHOUT_NUMBERS: ReadonlySet<string> = new Set(['period_measure_mapping_required', 'mapped_columns_missing', 'measure_not_numeric',
    'range_parameters_not_declared']);

/** Reads the numbers once as the window opens. Pulling the limit then only asks the rule about the same numbers again. */
export function useCheckPreview(artifactId: string, lifetime: ServerAccountScopeLifetime | null):
    { read: CheckPreviewRead<ViewCheckSource>; retry: () => void };
export function useCheckPreview(source: QualifiedCheckSource, lifetime: ServerAccountScopeLifetime | null):
    { read: CheckPreviewRead<QualifiedCheckSource>; retry: () => void };
export function useCheckPreview(selection: string | QualifiedCheckSource, lifetime: ServerAccountScopeLifetime | null):
    { read: CheckPreviewRead<NumericCheckSource>; retry: () => void };
export function useCheckPreview(selection: string | QualifiedCheckSource, lifetime: ServerAccountScopeLifetime | null) {
    const [answer, setAnswer] = React.useState<Readonly<{
        selection: string | QualifiedCheckSource;
        lifetime: ServerAccountScopeLifetime;
        attempt: number;
        read: CheckPreviewRead<NumericCheckSource>;
    }> | null>(null);
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => setAttempt(current => current + 1), []);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => {
            controller.abort();
            setAnswer(null);
        });
        const settle = (read: CheckPreviewRead<NumericCheckSource>) => {
            if (!controller.signal.aborted) setAnswer({ selection, lifetime, attempt, read });
        };
        const source = typeof selection === 'string' ? null : selection;
        const known: { source: NumericCheckSource | null; machineId: string | null; homeCanLook: boolean } =
            { source, machineId: source?.machineId ?? null, homeCanLook: false };
        const operation = { accountLifetime: lifetime, signal: controller.signal };
        // Asked beside the numbers and shown with them, so the line that says who looks doesn't change under the person.
        const homeCanLook = typeof selection === 'string' ? canHomeCheckDataView(selection, operation) : Promise.resolve(false);
        fireAndForget((async () => {
            try {
                // The limit doesn't matter to the numbers; the window applies the person's own afterwards.
                const condition = buildViewCheckCondition('above', 0);
                const { input, unit } = typeof selection === 'string' ? await readHostedDataViewBacktestSetup(selection, condition, operation)
                    : { unit: selection.binding.unit, input: { source: selection.binding, machineId: selection.machineId, ...workflowSeriesConditionBacktestPolicy(condition) } };
                if ('viewRef' in input) {
                    known.source = { viewRef: input.viewRef, granularity: input.granularity, unit };
                    known.machineId = input.machineId ?? null;
                }
                const actionId = WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1;
                const actionInput = { ...input, previewTo: Date.now() };
                const result = await callWorkflowAction({ actionId, input: actionInput,
                    context: { externalActionTarget: resolveExternalActionTargetFromInputV1(actionId, actionInput) },
                    parseResult: WorkflowAnomalyBacktestResultV1Schema.parse, accountLifetime: lifetime, signal: controller.signal });
                known.homeCanLook = await homeCanLook;
                settle(result.kind === 'available'
                    ? { ...known, kind: 'ready', preview: { series: result.source, previewRange: result.previewRange } }
                    : { ...known, ...(WITHOUT_NUMBERS.has(result.reason)
                        ? { kind: 'no_numbers' }
                        : { kind: 'failed', message: null, reason: result.reason }) });
            } catch (error) {
                known.homeCanLook = await homeCanLook;
                settle({ ...known, ...(error instanceof WorkflowActionError && error.code && WITHOUT_NUMBERS.has(error.code)
                    ? { kind: 'no_numbers' } : { kind: 'failed', message: resolveWorkflowProblemPresentation(error).message }) });
            }
        })());
        return () => {
            retirement.dispose();
            controller.abort();
        };
    }, [selection, lifetime, attempt]);
    const read = answer?.selection === selection && answer.lifetime === lifetime
        && answer.attempt === attempt && lifetime.isCurrent() ? answer.read : LOADING;
    return { read, retry };
}
