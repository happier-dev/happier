import * as React from 'react';
import { buildHomeViewCheckReachedOccurrenceV1, type AutomationOccurrenceKeyV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import type { AutomationTriggerDispositionEntryV1 } from '@happier-dev/protocol/automations/automationTriggerDispositionV1';
import { IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN } from '@happier-dev/protocol/workflows/workflowStarterOriginV1';
import type { StartHomeViewCheckResponseResultV1 } from '@happier-dev/protocol/dataViews/homeViewCheckV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { resolveAgentCatalogTitle } from '@/agents/backendCatalog/agentCatalogProjection';
import { metricCheckCrossing, type MetricCheckLook } from '@/components/projects/deployments/metricCheckRows';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { clampPreviewLines, normalizeWorkflowRunResultPreview } from '@/components/workflows/presentation/resultPreview';
import { useWorkflowReferenceTitles } from '@/components/workflows/presentation/workflowReferenceOptions';
import { useWorkflowInlineRunInvocations } from '@/components/workflows/run/useWorkflowInlineRunControls';
import { useMachinePresenceNowMs } from '@/hooks/machine/useMachinePresenceNowMs';
import { startHomeViewCheckResponse } from '@/sync/api/automations/apiAutomations';
import { captureActionAccountTransport } from '@/sync/ops/actions/actionAccountContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { listAllWorkflowRuns, listWorkflowRuns } from '@/sync/domains/workflows/workflowRunListActions';
import { createWorkflowInvocationRoute, createWorkflowRunRoute } from '@/sync/domains/workflows/workflowRunRoute';
import { useServerScopedMachine, useServerScopedMachineLabel, useWorkflowRun } from '@/sync/store/hooks';
import { t } from '@/text';
import { findLast } from '@/utils/findLast';
import { isMachineOnline } from '@/utils/sessions/machineUtils';

import { readCrossingEnd } from './numberCheckFacts';
import type { MetricCheckHistory, MetricCheckReading, MetricCheckRow } from './monitoringMetricChecks';

/** One crossing somebody wants to follow: the check, and the Run with the Agent: the one that told, or for a check of the Home the one it started, with how that one stands. */
type MetricCheckCrossing = Readonly<{ metric: MetricCheckRow; runId: string; run?: Pick<WorkflowRunSummaryV1, 'state' | 'attentionRequired' | 'starterOrigin'> }>;

const IMPROVE_WORDS = { looking: 'viewChecks.isImproving', looked: 'viewChecks.improved', failed: 'viewChecks.improveStopped' } as const;

const OWN_WORDS = { looking: 'viewChecks.ownRunning', looked: 'viewChecks.ownDone', failed: 'viewChecks.ownStopped' } as const;

const NO_LOOKS: ReadonlyMap<string, MetricCheckLook> = new Map();

/** What became of "Look into it" after a crossing, by check. It is read with the Run and follows it live. */
function useCrossingLooks(crossings: readonly MetricCheckCrossing[], lifetime: ServerAccountScopeLifetime | null, enabled: boolean): ReadonlyMap<string, MetricCheckLook> {
    const runIds = React.useMemo(() => crossings.map(({ runId }) => runId), [crossings]);
    const { byRunId } = useWorkflowInlineRunInvocations({ runIds, accountLifetime: lifetime, enabled: enabled && runIds.length > 0 });
    const ownRefs = React.useMemo(() => crossings.flatMap(({ metric }) => metric.looksInto?.workflowRef ?? []), [crossings]);
    const workflowTitle = useWorkflowReferenceTitles(ownRefs, enabled && ownRefs.length > 0, lifetime);
    return React.useMemo(() => {
        if (crossings.length === 0 || !lifetime) return NO_LOOKS;
        return new Map(crossings.flatMap<readonly [string, MetricCheckLook]>(({ metric, runId, run: started }) => {
            const { looksInto, key } = metric;
            const run = { kind: 'occurrence', automationId: looksInto?.automationId ?? metric.automationId, runId } as const;
            const failed = started !== undefined && isTerminalWorkflowRunState(started.state) && started.state !== 'succeeded';
            // The Home starts the experiment as a Run of its own, so the Run itself says how it stands.
            if (looksInto?.automationId !== undefined && (looksInto.improves || started?.starterOrigin === IMPROVE_THROUGH_EXPERIMENTS_STARTER_ORIGIN)) {
                if (!started) return [];
                const state = started.state === 'succeeded' ? 'looked' as const : failed ? 'failed' as const : 'looking' as const;
                return [[key, { state, improves: true as const, words: t(state === 'looking' && started.attentionRequired ? 'viewChecks.improveAsks' : IMPROVE_WORDS[state]),
                    route: createWorkflowRunRoute(run, lifetime.scope.serverId) }] as const];
            }
            const steps = (byRunId.get(runId) ?? []).filter(({ progress: { invocationPath } }) =>
                looksInto && invocationPath.scope.length === 0 && invocationPath.blockId === looksInto.blockId);
            const newest = steps.reduce<(typeof steps)[number] | null>((last, step) =>
                last && Number(last.index.attempt) >= Number(step.index.attempt) ? last : step, null);
            const index = newest?.index;
            // A check of the Home names only the Workflow it starts; the step itself says what kind ran.
            const own = looksInto !== undefined && !looksInto.improves
                && (looksInto.own === true || newest?.progress.blockKind === 'workflow' || newest?.progress.blockKind === 'action');
            const workflow = (looksInto?.workflowRef === undefined ? null : workflowTitle(looksInto.workflowRef)) ?? t('viewChecks.ownThing');
            // The computer never got as far as the Agent, and the Run says why. What the Home started is named only once its Workflow was read.
            if (looksInto && !index && failed) return [[key, { state: 'failed' as const, words: looksInto.holds === 'message' ? t('viewChecks.notSent')
                : looksInto.homeOccurrence && !looksInto.holds ? t('viewChecks.followFailed') : own ? t(OWN_WORDS.failed, { workflow }) : t('viewChecks.lookFailed', { agent: t('viewChecks.anAgent') }),
                route: createWorkflowRunRoute(run, lifetime.scope.serverId) }] as const];
            // The step is passed over where the crossing was told before.
            if (!looksInto || !index || index.lifecycle === 'skipped' || index.lifecycle === 'superseded') return [];
            const agent = looksInto.agentId === null ? t('viewChecks.anAgent') : resolveAgentCatalogTitle(looksInto.agentId);
            const state = index.lifecycle === 'completed' ? 'looked' as const
                : index.lifecycle === 'failed' || index.lifecycle === 'cancelled' || index.lifecycle === 'outcome_uncertain' ? 'failed' as const : 'looking' as const;
            if (own) {
                const returned = state === 'looked' ? normalizeWorkflowRunResultPreview(newest?.progress.result) : null;
                // Fields without words are read where the whole result stands.
                const words = index.lifecycle === 'outcome_uncertain' ? t('automations.detail.runMeta.state.outcome_uncertain') : t(OWN_WORDS[state], { workflow });
                return [[key, { state, words, route: createWorkflowInvocationRoute(run, index.id, lifetime.scope.serverId),
                    own: { returned: returned?.kind === 'text' && returned.display !== '' ? clampPreviewLines(returned.display).text : null } }] as const];
            }
            const words = looksInto.improves ? t(IMPROVE_WORDS[state]) : t(state === 'looked' ? 'viewChecks.looked' : state === 'failed' ? 'viewChecks.lookFailed' : 'viewChecks.isLooking', { agent });
            return [[key, { state, words, route: createWorkflowInvocationRoute(run, index.id, lifetime.scope.serverId), ...(looksInto.improves ? { improves: true as const } : {}) }] as const];
        }));
    }, [crossings, byRunId, lifetime, workflowTitle]);
}

/** The same for listed checks, each at the start of its present crossing. */
export function useMetricCheckLooks(metrics: readonly MetricCheckRow[], history: MetricCheckHistory, lifetime: ServerAccountScopeLifetime | null, enabled: boolean): ReadonlyMap<string, MetricCheckLook> {
    const told = React.useMemo(() => metrics.flatMap(metric => {
        const crossing = metric.looksInto && metric.canChange ? metricCheckCrossing(history.get(metric.key) ?? []) : null;
        return crossing ? [{ metric, crossing }] : [];
    }), [metrics, history]);
    const companions = React.useMemo(() => told.flatMap(({ metric, crossing }) => {
        const { automationId, homeOccurrence } = metric.looksInto ?? {};
        const at = readCrossingEnd(crossing);
        if (!automationId || !homeOccurrence || at === null) return [];
        const { occurrenceKey } = buildHomeViewCheckReachedOccurrenceV1({ ...homeOccurrence, at });
        return [{ metric, automationId, occurrenceKey }];
    }), [told]);
    const [found, setFound] = React.useState<{
        lifetime: ServerAccountScopeLifetime;
        companions: typeof companions;
        runs: readonly WorkflowRunSummaryV1[];
    } | null>(null);
    React.useEffect(() => {
        if (!enabled || !lifetime?.isCurrent() || companions.length === 0) return;
        const occurrences = companions.map(({ automationId, occurrenceKey }) => ({ automationId, occurrenceKey }));
        let pending: AbortController | undefined;
        const read = () => {
            pending?.abort();
            const controller = pending = new AbortController();
            void listAllWorkflowRuns({ projection: 'membership', filter: { occurrences },
                accountLifetime: lifetime, signal: controller.signal }).then(({ runs }) => {
                if (!controller.signal.aborted && lifetime.isCurrent()) setFound({ lifetime, companions, runs });
            }, () => {
                // A failed look keeps what was found; the next change asks again.
            });
        };
        const release = subscribeVisibleWorkflowRunListInvalidation({
            lifetime, occurrenceAutomationIds: new Set(occurrences.map(pair => pair.automationId)),
            isVisibleWindowLoaded: () => true, invalidate: read,
        });
        const retirement = lifetime.onRetire(() => pending?.abort());
        read();
        return () => {
            pending?.abort();
            retirement.dispose();
            release();
        };
    }, [companions, enabled, lifetime]);
    const crossings = React.useMemo(() => {
        const local = told.flatMap(({ metric, crossing }): MetricCheckCrossing[] =>
            metric.looksInto?.automationId ? [] : [{ metric, runId: crossing.runId }]);
        if (!enabled || !found || found.lifetime !== lifetime || found.companions !== companions) return local;
        const runsByOccurrence = new Map<string, Map<AutomationOccurrenceKeyV1, WorkflowRunSummaryV1>>();
        for (const run of found.runs) {
            const { origin } = run;
            if (origin.kind !== 'automation' || origin.cause?.kind !== 'trigger' || origin.cause.triggerKind !== 'pluginEvent') continue;
            const runs = runsByOccurrence.get(origin.automationId) ?? new Map<AutomationOccurrenceKeyV1, WorkflowRunSummaryV1>();
            runs.set(origin.cause.occurrenceKey, run);
            runsByOccurrence.set(origin.automationId, runs);
        }
        for (const { metric, automationId, occurrenceKey } of companions) {
            const run = runsByOccurrence.get(automationId)?.get(occurrenceKey);
            if (run) local.push({ metric, runId: run.id, run });
        }
        return local;
    }, [companions, enabled, found, lifetime, told]);
    return useCrossingLooks(crossings, lifetime, enabled);
}

type OpenedOccurrence = Readonly<{
    lifetime: ServerAccountScopeLifetime;
    automationId: string;
    occurrenceKey: AutomationOccurrenceKeyV1;
    run?: WorkflowRunSummaryV1;
    refusal?: AutomationTriggerDispositionEntryV1;
}>;

/** An opened check or notice selects its own period. Computer notices already name their Run. */
export function useOpenedMetricCheckLook(
    metric: MetricCheckRow | undefined, at: number | null, localRunId: string | null,
    lifetime: ServerAccountScopeLifetime | null, opened: boolean,
): MetricCheckLook | undefined {
    return useOpenedMetricCheckInvestigation(metric, at, localRunId, lifetime, opened, false).look;
}

type CheckResponseRoute = ReturnType<typeof createWorkflowRunRoute>;
export type StartMetricCheckResponse = () => Promise<
    Exclude<StartHomeViewCheckResponseResultV1, { kind: 'run' }> | Readonly<{ kind: 'run'; route: CheckResponseRoute }>
>;

function useOpenedMetricCheckInvestigation(
    metric: MetricCheckRow | undefined, at: number | null, localRunId: string | null,
    lifetime: ServerAccountScopeLifetime | null, opened: boolean, includeRefusal: boolean,
): Readonly<{
    look?: MetricCheckLook; refusal?: AutomationTriggerDispositionEntryV1;
    responseRun?: CheckResponseRoute; startResponse?: StartMetricCheckResponse;
}> {
    const { automationId, homeOccurrence } = metric?.looksInto ?? {};
    const triggerId = includeRefusal ? homeOccurrence?.triggerId : undefined;
    const occurrenceKey = React.useMemo(() => opened && homeOccurrence && at !== null
        ? buildHomeViewCheckReachedOccurrenceV1({ ...homeOccurrence, at }).occurrenceKey : null,
    [opened, homeOccurrence, at]);
    const [found, setFound] = React.useState<OpenedOccurrence | null>(null);
    React.useEffect(() => {
        if (!lifetime?.isCurrent() || !automationId || occurrenceKey === null) return;
        let pending: AbortController | undefined;
        let located = false;
        const read = () => {
            pending?.abort();
            const controller = pending = new AbortController();
            void listWorkflowRuns({
                ...(triggerId === undefined ? { projection: 'membership' } : {}),
                limit: 1, filter: { automationId, occurrenceKey,
                    ...(triggerId === undefined ? {} : { triggerId, includeTriggerDispositions: true }) },
                accountLifetime: lifetime, signal: controller.signal,
            }).then(({ runs: [run], triggerDispositions }) => {
                if (controller.signal.aborted || !lifetime.isCurrent()) return;
                located = run !== undefined;
                const refusal = run === undefined ? triggerDispositions?.find(entry => entry.runId === undefined) : undefined;
                setFound(run || refusal ? { lifetime, automationId, occurrenceKey, run, refusal } : null);
            }, () => { if (!controller.signal.aborted) setFound(null); });
        };
        const release = subscribeVisibleWorkflowRunListInvalidation({
            lifetime, triggerId, occurrence: { automationId, readNotCurrent: () => !located }, isVisibleWindowLoaded: () => !located,
            invalidate: read,
        });
        const retirement = lifetime.onRetire(() => pending?.abort());
        read();
        return () => { pending?.abort(); release(); retirement.dispose(); };
    }, [lifetime, automationId, occurrenceKey, triggerId]);
    const matched = found && found.lifetime === lifetime && found.automationId === automationId && found.occurrenceKey === occurrenceKey
        && lifetime?.isCurrent() ? found : undefined;
    const savedRun = matched?.run;
    const live = useWorkflowRun(savedRun?.id, { scope: lifetime?.scope })?.summary;
    const run = savedRun && live && live.revision >= savedRun.revision ? live : savedRun;
    const crossings = React.useMemo((): MetricCheckCrossing[] => {
        if (!metric?.looksInto) return [];
        if (automationId !== undefined) return run ? [{ metric, runId: run.id, run }] : [];
        return localRunId === null ? [] : [{ metric, runId: localRunId }];
    }, [metric, automationId, run, localRunId]);
    const looks = useCrossingLooks(crossings, lifetime, opened);
    const refusal = matched?.refusal;
    const responseRun = run && automationId && lifetime
        ? createWorkflowRunRoute({ kind: 'occurrence', automationId, runId: run.id }, lifetime.scope.serverId) : undefined;
    const startResponse: StartMetricCheckResponse | undefined = refusal?.disposition === 'source_unavailable'
        && refusal.reasonCode === 'noEnabledAssignment' && metric?.canChange && lifetime && at !== null
        && triggerId && automationId && occurrenceKey
        ? async () => {
            if (!lifetime.isCurrent()) return { kind: 'unavailable' };
            const account = await captureActionAccountTransport(lifetime.scope);
            try {
                const result = await startHomeViewCheckResponse(account.credentials, { automationId, triggerId },
                    { at, occurrenceKey }, { ...account, serverId: lifetime.scope.serverId });
                if (!lifetime.isCurrent()) return { kind: 'unavailable' };
                return result.kind === 'run' ? { kind: 'run', route: createWorkflowRunRoute({
                    kind: 'occurrence', automationId, runId: result.runId,
                }, lifetime.scope.serverId) } : result;
            } finally {
                account.dispose();
            }
        } : undefined;
    return { look: metric && looks.get(metric.key), refusal, responseRun, startResponse };
}

/** The computer a refused response waits for, by name, and whether it is on now. Null while that isn't known. */
export function useCheckResponseComputer(serverId: string, machineId: string | null): Readonly<{ name: string | null; on: boolean }> | null {
    const machine = useServerScopedMachine(serverId, machineId);
    const name = useServerScopedMachineLabel(serverId, machineId);
    const nowMs = useMachinePresenceNowMs(React.useMemo(() => machine ? [machine] : [], [machine]));
    const on = machine ? isMachineOnline(machine, nowMs) : null;
    return React.useMemo(() => on === null ? null : { name, on }, [name, on]);
}

/** A notice period takes precedence over any current crossing in the history. */
export function useNumberCheckInvestigation(
    metric: MetricCheckRow, { readings, reached }: Readonly<{ readings: readonly MetricCheckReading[]; reached: boolean }>,
    crossing: number | null, lifetime: ServerAccountScopeLifetime, opened: boolean,
) {
    const reading = React.useMemo(() => crossing === null ? metricCheckCrossing(readings)
        : findLast(readings, reading => readCrossingEnd(reading) === crossing), [readings, crossing]);
    const at = reading ? readCrossingEnd(reading) : reached ? crossing : null;
    return useOpenedMetricCheckInvestigation(metric, at, reading?.runId ?? null, lifetime, opened, true);
}
