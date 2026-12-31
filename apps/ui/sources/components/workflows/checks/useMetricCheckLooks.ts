import * as React from 'react';
import type { WorkflowRunStateV1 } from '@happier-dev/protocol/workflows/workflowRunStateV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { metricCheckCrossing, type MetricCheckLook } from '@/components/projects/deployments/metricCheckRows';
import { useWorkflowAutomationSummaries } from '@/components/workflows/library/useWorkflowLibrarySummaries';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { t } from '@/text';

import type { MetricCheckHistory, MetricCheckRow } from './monitoringMetricChecks';

/** One crossing somebody wants to follow: the check, and the Run with the Agent: the one that told, or for a check of the Home the one it started. */
export type MetricCheckCrossing = Readonly<{ metric: MetricCheckRow; runId: string; failed?: boolean }>;

/** Its Run ended without a result. */
export const isLookRunFailed = (state: WorkflowRunStateV1): boolean => isTerminalWorkflowRunState(state) && state !== 'succeeded';

const NO_LOOKS: ReadonlyMap<string, MetricCheckLook> = new Map();

/** What became of "Look into it" after a crossing, by check. It is read with the Run and follows it live. */
export function useCrossingLooks(crossings: readonly MetricCheckCrossing[], lifetime: ServerAccountScopeLifetime | null, enabled: boolean): ReadonlyMap<string, MetricCheckLook> {
    const runIds = React.useMemo(() => crossings.map(({ runId }) => runId), [crossings]);
    const { byRunId } = useWorkflowInlineRunInvocations({ runIds, accountLifetime: lifetime, enabled: enabled && runIds.length > 0 });
    return React.useMemo(() => {
        if (crossings.length === 0 || !lifetime) return NO_LOOKS;
        return new Map(crossings.flatMap(({ metric, runId, failed }) => {
            const { looksInto, key } = metric;
            const run = { kind: 'occurrence', automationId: looksInto?.automationId ?? metric.automationId, runId } as const;
            const steps = (byRunId.get(runId) ?? []).filter(({ progress }) => looksInto && progress.invocationPath.blockId === looksInto.blockId);
            const index = steps.reduce<(typeof steps)[number] | null>((newest, step) =>
                newest && Number(newest.index.attempt) >= Number(step.index.attempt) ? newest : step, null)?.index;
            // The computer never got as far as the Agent, and the Run says why.
            if (looksInto && !index && failed) return [[key, { state: 'failed' as const, words: t('viewChecks.lookFailed', { agent: t('viewChecks.anAgent') }),
                route: createWorkflowRunRoute(run, lifetime.scope.serverId) }] as const];
            // The step is passed over where the crossing was told before.
            if (!looksInto || !index || index.lifecycle === 'skipped' || index.lifecycle === 'superseded') return [];
            const agent = looksInto.agentId === null ? t('viewChecks.anAgent') : resolveAgentCatalogTitle(looksInto.agentId);
            const state = index.lifecycle === 'completed' ? 'looked' as const
                : index.lifecycle === 'failed' || index.lifecycle === 'cancelled' || index.lifecycle === 'outcome_uncertain' ? 'failed' as const : 'looking' as const;
            const words = t(state === 'looked' ? 'viewChecks.looked' : state === 'failed' ? 'viewChecks.lookFailed' : 'viewChecks.isLooking', { agent });
            return [[key, { state, words, route: createWorkflowInvocationRoute(run, index.id, lifetime.scope.serverId) }] as const];
        }));
    }, [crossings, byRunId, lifetime]);
}

/** The same for listed checks, each at the start of its present crossing. */
export function useMetricCheckLooks(metrics: readonly MetricCheckRow[], history: MetricCheckHistory, lifetime: ServerAccountScopeLifetime | null, enabled: boolean): ReadonlyMap<string, MetricCheckLook> {
    const told = React.useMemo(() => metrics.flatMap(metric => {
        const crossing = metric.looksInto && metric.canChange ? metricCheckCrossing(history.get(metric.key) ?? []) : null;
        return crossing ? [{ metric, crossing }] : [];
    }), [metrics, history]);
    const apart = React.useMemo(() => told.flatMap(({ metric }) => metric.looksInto?.automationId ?? []), [told]);
    const { summaries } = useWorkflowAutomationSummaries(apart, { accountLifetime: lifetime, demanded: enabled });
    const crossings = React.useMemo(() => told.flatMap(({ metric, crossing }): MetricCheckCrossing[] => {
        const automationId = metric.looksInto?.automationId;
        if (!automationId) return [{ metric, runId: crossing.runId }];
        const last = summaries?.get(automationId)?.lastRun;
        // One from before belongs to an earlier crossing.
        return last && Date.parse(last.createdAt) >= crossing.at ? [{ metric, runId: last.id, failed: isLookRunFailed(last.state) }] : [];
    }), [told, summaries]);
    return useCrossingLooks(crossings, lifetime, enabled);
}
