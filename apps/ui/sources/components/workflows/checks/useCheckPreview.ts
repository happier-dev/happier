import * as React from 'react';
import { WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { resolveExternalActionTargetFromInputV1 } from '@happier-dev/protocol/actions/externalActionTargetSelectors';
import { WorkflowAnomalyBacktestResultV1Schema } from '@happier-dev/protocol/workflows/workflowAnomalyBacktestV1';

import { resolveWorkflowProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { callWorkflowAction } from '@/sync/domains/workflows/callWorkflowAction';
import { canHomeCheckDataView, readHostedDataViewBacktestInput } from '@/sync/domains/workflows/hostedDataViewAutomation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { buildViewCheckCondition, type CheckPreview, type CheckSource, type ViewCheckSource } from './viewCheck';

/** What the window knows of a View: where its numbers come from, and the numbers themselves once they are read. */
export type CheckPreviewRead = Readonly<{
    source: CheckSource | null;
    /** The computer that reads this View, and so the one that looks. */
    machineId: string | null;
    /** The Home can read this View by itself, with every computer off. */
    homeCanLook: boolean;
}> & (Readonly<{ kind: 'loading' }>
    | Readonly<{ kind: 'ready'; preview: CheckPreview }>
    /** The View has no number over time: no retry changes that. */
    | Readonly<{ kind: 'no_numbers' }>
    | Readonly<{ kind: 'failed'; message: string | null }>);

const LOADING = { kind: 'loading', source: null, machineId: null, homeCanLook: false } as const;
/** A View whose saved query names no period and number to follow. */
const WITHOUT_NUMBERS: ReadonlySet<string> = new Set(['period_measure_mapping_required', 'mapped_columns_missing', 'measure_not_numeric',
    'range_parameters_not_declared']);

/** Reads the numbers once as the window opens. Pulling the limit then only asks the rule about the same numbers again. */
export function useCheckPreview(artifactId: string, lifetime: ServerAccountScopeLifetime | null) {
    const [read, setRead] = React.useState<CheckPreviewRead>(LOADING);
    const [attempt, setAttempt] = React.useState(0);
    const retry = React.useCallback(() => setAttempt(current => current + 1), []);
    React.useEffect(() => {
        if (!lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        const known: { source: ViewCheckSource | null; machineId: string | null; homeCanLook: boolean } = { source: null, machineId: null, homeCanLook: false };
        const operation = { accountLifetime: lifetime, signal: controller.signal };
        // Asked beside the numbers and shown with them, so the line that says who looks doesn't change under the person.
        const homeCanLook = canHomeCheckDataView(artifactId, operation);
        setRead(LOADING);
        fireAndForget((async () => {
            try {
                // The limit doesn't matter to the numbers; the window applies the person's own afterwards.
                const input = await readHostedDataViewBacktestInput(artifactId, buildViewCheckCondition('above', 0), operation);
                known.source = { viewRef: input.viewRef, granularity: input.granularity };
                known.machineId = 'machineId' in input && input.machineId ? input.machineId : null;
                const actionId = WORKFLOW_ANOMALY_BACKTEST_ACTION_ID_V1;
                const actionInput = { ...input, previewTo: Date.now() };
                const result = await callWorkflowAction({ actionId, input: actionInput,
                    context: { externalActionTarget: resolveExternalActionTargetFromInputV1(actionId, actionInput) },
                    parseResult: WorkflowAnomalyBacktestResultV1Schema.parse, accountLifetime: lifetime, signal: controller.signal });
                known.homeCanLook = await homeCanLook;
                if (controller.signal.aborted) return;
                setRead(result.kind === 'available'
                    ? { ...known, kind: 'ready', preview: { series: result.source, previewRange: result.previewRange } }
                    : { ...known, ...(WITHOUT_NUMBERS.has(result.reason) ? { kind: 'no_numbers' } : { kind: 'failed', message: null }) });
            } catch (error) {
                known.homeCanLook = await homeCanLook;
                if (controller.signal.aborted) return;
                setRead({ ...known, ...(error instanceof WorkflowActionError && error.code && WITHOUT_NUMBERS.has(error.code)
                    ? { kind: 'no_numbers' } : { kind: 'failed', message: resolveWorkflowProblemPresentation(error).message }) });
            } finally {
                retirement.dispose();
            }
        })());
        return () => controller.abort();
    }, [artifactId, lifetime, attempt]);
    return { read, retry };
}
