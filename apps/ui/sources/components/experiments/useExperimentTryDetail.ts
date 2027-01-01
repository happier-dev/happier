import * as React from 'react';

import { useDestinationVisibility } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import type { ExperimentReading, ExperimentRun } from '@/sync/domains/workflows/experimentRun';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { readWorkflowRunInvocationProgress } from '@/sync/domains/workflows/workflowInvocationReads';
import { useHostActivelyViewedEffect } from '@/utils/runtime/useHostActivelyViewed';

import { EXPERIMENT_BEFORE_ID, listExperimentOpenTries, type ExperimentView } from './experimentView';
import { readExperimentAttemptId } from './experimentViewFromRun';

export type ExperimentTryEvidenceContext = Readonly<{
    accountLifetime: ServerAccountScopeLifetime;
    experiment: ExperimentRun | null;
}>;

type EvidenceAddress = ExperimentReading['source']['invocation'];
type EvidenceSource = Readonly<{ address: EvidenceAddress } & (
    { reading: ExperimentReading } | { conditionId: string }
)>;
type OpenedProgress = Awaited<ReturnType<typeof readWorkflowRunInvocationProgress>>[number]['progress'];
type EvidenceResult =
    | { kind: 'pending' }
    | { kind: 'opened'; progress: OpenedProgress }
    | { kind: 'missing' }
    | { kind: 'refused'; error: WorkflowActionError }
    | { kind: 'failed'; error: unknown };

export type ExperimentTryEvidence = EvidenceSource & EvidenceResult;

function readEvidenceSources(experiment: ExperimentRun | null | undefined, openId: string | null): readonly EvidenceSource[] {
    if (!experiment || openId === null) return [];
    const attempt = experiment.attempts.find((candidate) => readExperimentAttemptId(candidate) === openId);
    const readings = openId === EXPERIMENT_BEFORE_ID ? experiment.baselineReadings : attempt?.readings ?? [];
    const sources: EvidenceSource[] = readings.map((reading) => ({ address: reading.source.invocation, reading }));
    for (const { id, result } of attempt?.conditions ?? []) {
        for (const evidence of result.evidence ?? []) {
            if (evidence.kind === 'invocation') sources.push({ address: evidence.invocation, conditionId: id });
        }
    }
    // The page already holds what its own Run measured; only another Run's reading is asked for.
    return sources.filter(({ address }) => address.runId !== experiment.runId);
}

export function useExperimentTryDetail(view: ExperimentView | null, openId: string | null, context?: ExperimentTryEvidenceContext) {
    const current = view === null ? null : listExperimentOpenTries(view).find((candidate) => candidate.id === openId) ?? null;
    const item = view?.tries.find((candidate) => candidate.id === openId) ?? null;
    const subject = current ?? item;
    const before = view?.before;
    const readings = subject?.readings ?? (openId === EXPERIMENT_BEFORE_ID && before && before.value !== null
        ? [{ label: 'before' as const, values: before.readings, value: before.value }] : []);

    const experiment = context?.experiment;
    const accountLifetime = context?.accountLifetime;
    const visible = useDestinationVisibility();
    const demand = React.useMemo(() => {
        const sources = readEvidenceSources(experiment, openId);
        return {
            sources,
            key: JSON.stringify([experiment?.runId, openId, sources.map(({ address }) =>
                [address.runId, address.invocationRecordId, address.invocationAttempt])]),
        };
    }, [experiment, openId]);
    const [opened, setOpened] = React.useState<Readonly<{
        accountLifetime: ServerAccountScopeLifetime;
        key: string;
        results: readonly EvidenceResult[];
    }> | null>(null);

    useHostActivelyViewedEffect((activelyViewed) => {
        if (!visible || !activelyViewed || !accountLifetime?.isCurrent() || demand.sources.length === 0) return;
        const controller = new AbortController();
        // One waiter per item keeps its refusal intact. The reader coalesces these
        // demands per source Run and isolates an unreadable body when necessary.
        void Promise.all(demand.sources.map(async ({ address }): Promise<EvidenceResult> => {
            try {
                const answers = await readWorkflowRunInvocationProgress({
                    runId: address.runId,
                    invocationId: address.invocationRecordId,
                    accountLifetime,
                    signal: controller.signal,
                });
                const answer = answers.find(({ index }) => index.attempt === address.invocationAttempt);
                return answer ? { kind: 'opened', progress: answer.progress } : { kind: 'missing' };
            } catch (error) {
                return error instanceof WorkflowActionError ? { kind: 'refused', error } : { kind: 'failed', error };
            }
        })).then((results) => {
            if (!controller.signal.aborted && accountLifetime.isCurrent()) {
                setOpened({ accountLifetime, key: demand.key, results });
            }
        });
        return () => controller.abort();
    }, [accountLifetime, demand.key, visible]);

    const results = opened !== null && opened.accountLifetime === accountLifetime && opened.key === demand.key && accountLifetime?.isCurrent()
        ? opened.results : undefined;
    const evidence: readonly ExperimentTryEvidence[] = demand.sources.map((source, index) => ({ ...source, ...(results?.[index] ?? { kind: 'pending' as const }) }));
    return { current, item, subject, readings, evidence };
}
