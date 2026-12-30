import { useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import type { WorkflowCheckReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { isWorkflowSeriesCondition, type WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';

import type { TriggerSummarySource } from '@/components/workflows/triggers/formatTriggerSummary';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import { listWorkflowTriggerSets, updateWorkflowTrigger, writeAccountTriggerEnabled } from '@/sync/domains/workflows/workflowTriggerActions';

export type MetricCheckIdentity = Readonly<{ automationId: string; triggerId: string }>;
export type MetricCheckValue<T> = Readonly<{ kind: 'available'; value: T }> | Readonly<{ kind: 'unavailable' }>;
export type MetricCheckReadingState = 'fine' | 'crossed' | 'crossed_second_limit' | 'not_enough_data' | 'source_not_reachable';
export type MetricCheckState = Readonly<{ kind: MetricCheckReadingState | 'stopped' | 'not_looked_yet' | 'unavailable' }>
    | Readonly<{ kind: 'paused'; until: number | null }>;
export type MetricCheckReading = Readonly<{
    at: number;
    value: MetricCheckValue<number>;
    state: MetricCheckReadingState;
    period?: WorkflowCheckReadingV1['period'];
    limits?: readonly number[];
    reason?: string;
}>;
export type MetricCheckLimit = Readonly<{ value: number; direction: 'above' | 'below' | 'either' }>;
export type MetricCheckRow = Readonly<MetricCheckIdentity & {
    key: string;
    name: string | null;
    projectId: string | null;
    sourceKind: 'data_view' | 'workflow_metric';
    lastValue: MetricCheckValue<number>;
    unit: MetricCheckValue<string>;
    limits: MetricCheckValue<readonly MetricCheckLimit[]>;
    lastReadingAt: number | null;
    state: MetricCheckState;
    canChange: boolean;
    setUpBy: string | null;
    trigger: TriggerSummarySource;
    destination: Readonly<{ kind: 'data_view'; artifactId: string }> | Readonly<{ kind: 'workflow_trigger' }>;
}>;
export type MetricCheckHistory = ReadonlyMap<string, readonly MetricCheckReading[]>;

const UNAVAILABLE = { kind: 'unavailable' } as const;
const EMPTY_HISTORY: MetricCheckHistory = new Map();
const ACCOUNT_AUTOMATIONS = { scope: 'account_all' } as const;

/** These sets come from the addressed Account's own Automation census, not attached cross-Account summaries. */

export function projectMonitoringMetricChecks(sets: readonly WorkflowTriggerSetV1[]): readonly MetricCheckRow[] {
    const rows: MetricCheckRow[] = [];
    const now = Date.now();
    for (const set of sets) {
        const hosted = set.observationOnly?.hostedDataViewAlert;
        const viewId = set.hostedDataViewArtifactId;
        const conditions: readonly WorkflowSeriesCondition[] = hosted && viewId ? [hosted.condition]
            : set.target?.kind === 'inline' ? walkWorkflowBlocks(set.target.definition.blocks).flatMap(block =>
                'onlyWhen' in block && isWorkflowSeriesCondition(block.onlyWhen) ? [block.onlyWhen] : [])
                : [];
        if (conditions.length === 0) continue;
        const numericLimits = conditions.flatMap(condition => condition.kind === 'threshold'
            ? [{ value: condition.threshold, direction: condition.direction }] : []);
        const destination = hosted && viewId ? { kind: 'data_view', artifactId: viewId } as const
            : { kind: 'workflow_trigger' } as const;
        for (const trigger of set.triggers) {
            const deadline = trigger.kind === 'schedule' ? trigger.pausedUntil : undefined;
            const state = set.turnOffPending ? UNAVAILABLE
                : !set.enabled || !trigger.enabled ? { kind: 'stopped' } as const
                    : deadline !== undefined && deadline > now ? { kind: 'paused', until: deadline } as const : UNAVAILABLE;
            rows.push({
                automationId: set.automationId, triggerId: trigger.id,
                key: JSON.stringify([set.automationId, trigger.id]), name: set.name ?? null,
                projectId: set.deploymentEnvironment?.projectSourceId ?? null,
                sourceKind: destination.kind === 'data_view' ? 'data_view' : 'workflow_metric',
                lastValue: UNAVAILABLE, unit: UNAVAILABLE, lastReadingAt: null,
                limits: numericLimits.length === conditions.length ? { kind: 'available', value: numericLimits } : UNAVAILABLE,
                state,
                canChange: set.legacy?.editable !== false,
                setUpBy: null, trigger, destination,
            });
        }
    }
    return rows;
}

export function useMonitoringMetricChecks(lifetime: ServerAccountScopeLifetime | null, presented: boolean): Readonly<{
    rows: readonly MetricCheckRow[];
    status: 'loading' | 'ready' | 'unavailable';
    retry: () => void;
}> {
    const { sets, status, retry } = useWorkflowTriggerSets(ACCOUNT_AUTOMATIONS, lifetime, { demanded: presented });
    const rows = useMemo(() => projectMonitoringMetricChecks(sets), [sets]);
    return { rows, status: status === 'failed' ? 'unavailable' : status, retry };
}

function projectCheckReading(reading: WorkflowCheckReadingV1): MetricCheckReading {
    const { at, outcome, value, ...details } = reading;
    return {
        at,
        value: value === undefined ? UNAVAILABLE : { kind: 'available', value },
        state: outcome === 'failed' ? 'source_not_reachable' : outcome === 'crossed' ? 'crossed' : 'fine',
        ...details,
    };
}

type MetricCheckDemand = Pick<MetricCheckRow, 'key' | 'triggerId' | 'automationId'>;

export function useMonitoringMetricCheckHistory(
    lifetime: ServerAccountScopeLifetime | null,
    visibleRows: readonly MetricCheckDemand[],
    presented: boolean,
): MetricCheckHistory {
    const [snapshot, setSnapshot] = useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        rows: readonly MetricCheckDemand[];
        history: MetricCheckHistory;
    }> | null>(null);

    useEffect(() => {
        if (!presented || !lifetime?.isCurrent() || visibleRows.length === 0) return;
        const scope = lifetime.scope;
        const triggerIds = [...new Set(visibleRows.map(row => row.triggerId))].sort();
        const demandedTriggers = new Set(triggerIds);
        const demandedAutomations = new Set(visibleRows.map(row => row.automationId));
        const controller = new AbortController();
        const { signal } = controller;
        let reading = false;
        let changed = false;
        const read = async () => {
            if (signal.aborted) return;
            if (reading) {
                changed = true;
                return;
            }
            reading = true;
            try {
                const [{ captureLazyActionAccountContext }, { createUiWorkflowAction }] = await Promise.all([
                    import('@/sync/ops/actions/actionAccountContext'),
                    import('@/sync/ops/actions/workflowActionDeps'),
                ]);
                const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                try {
                    const readings = await createUiWorkflowAction({ account }).readCheckHistory(triggerIds, signal);
                    if (signal.aborted) return;
                    setSnapshot(previous => {
                        const retained = previous?.lifetime === lifetime && previous.rows === visibleRows ? previous.history : EMPTY_HISTORY;
                        const history = new Map<string, readonly MetricCheckReading[]>();
                        let differs = false;
                        for (const { key, triggerId } of visibleRows) {
                            const looks = readings.get(triggerId);
                            if (!looks?.length) continue;
                            const before = retained.get(key);
                            const next = retainDeep(before, [...looks].reverse().map(projectCheckReading));
                            history.set(key, next);
                            differs ||= before !== next;
                        }
                        return differs || retained.size !== history.size
                            ? { lifetime, rows: visibleRows, history } : previous;
                    });
                } finally { account.dispose(); }
            } catch {
                // Keep the last published readings until this visible scope wakes again.
            } finally {
                reading = false;
                if (changed) {
                    changed = false;
                    void read();
                }
            }
        };
        const release = subscribeVisibleWorkflowRunListInvalidation({
            lifetime,
            retainDemand: false,
            isVisibleWindowLoaded: () => true,
            invalidate: ({ summaryTargets }) => {
                if (summaryTargets === undefined || summaryTargets.some(target =>
                    target.triggerId != null ? demandedTriggers.has(target.triggerId)
                        : target.automationId != null && demandedAutomations.has(target.automationId))) void read();
            },
        });
        const retirement = lifetime.onRetire(() => {
            controller.abort();
            setSnapshot(previous => previous?.lifetime === lifetime ? null : previous);
        });
        void read();
        return () => {
            controller.abort();
            retirement.dispose();
            release();
        };
    }, [lifetime, presented, visibleRows]);

    return lifetime?.isCurrent() && snapshot?.lifetime === lifetime && snapshot.rows === visibleRows
        ? snapshot.history : EMPTY_HISTORY;
}

async function readMonitoringTrigger(row: MetricCheckRow, lifetime: ServerAccountScopeLifetime) {
    const [set] = await listWorkflowTriggerSets({ automationId: row.automationId }, { accountLifetime: lifetime });
    const trigger = set?.triggers.find(candidate => candidate.id === row.triggerId);
    if (!set || !trigger) {
        throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    }
    return { set, trigger };
}

export async function openMonitoringMetricCheck(row: MetricCheckRow, lifetime: ServerAccountScopeLifetime): Promise<void> {
    if (!lifetime.isCurrent()) return;
    if (row.destination.kind === 'data_view') {
        const { showExistingViewCheckSheet } = await import('./ViewCheckSheet');
        showExistingViewCheckSheet({ artifactId: row.destination.artifactId, automationId: row.automationId,
            triggerId: row.triggerId, accountLifetime: lifetime, ...(row.name === null ? {} : { name: row.name }) });
        return;
    }
    const { set } = await readMonitoringTrigger(row, lifetime);
    if (!lifetime.isCurrent()) return;
    router.push(resolveTriggerEditorHref({ automationId: row.automationId, triggerId: row.triggerId,
        serverId: lifetime.scope.serverId, scopeSessionId: set.scopeSessionId }));
}

export async function pauseMonitoringMetricCheck(
    row: MetricCheckRow, until: number, lifetime: ServerAccountScopeLifetime,
): Promise<void> {
    const { set, trigger } = await readMonitoringTrigger(row, lifetime);
    await updateWorkflowTrigger({ automationId: set.automationId, triggerId: trigger.id,
        expectedRevision: set.revision, patch: { pausedUntil: until } }, { previousSet: set, accountLifetime: lifetime });
}

async function reenableMonitoringTrigger(
    set: WorkflowTriggerSetV1, triggerId: WorkflowTriggerSetV1['triggers'][number]['id'], lifetime: ServerAccountScopeLifetime,
): Promise<void> {
    const artifactId = set.hostedDataViewArtifactId;
    if (!artifactId) {
        await writeAccountTriggerEnabled(set, triggerId, true, lifetime);
        return;
    }
    const controller = new AbortController();
    const retirement = lifetime.onRetire(() => controller.abort());
    try {
        const { newHostedDataViewAutomationDraft, renewHostedDataViewAutomation } =
            await import('@/sync/domains/workflows/hostedDataViewAutomation');
        const renewed = await renewHostedDataViewAutomation({ automationId: set.automationId, artifactId, triggerId },
            newHostedDataViewAutomationDraft(artifactId), { accountLifetime: lifetime, signal: controller.signal }, true);
        if (!renewed) throw new WorkflowActionError({ rawCode: 'approval_canceled', message: 'approval_canceled' });
    } finally {
        retirement.dispose();
    }
}

export async function stopMonitoringMetricCheck(row: MetricCheckRow, lifetime: ServerAccountScopeLifetime): Promise<Readonly<{
    undo: () => Promise<void>;
}>> {
    const { set, trigger } = await readMonitoringTrigger(row, lifetime);
    if (!set.enabled || !trigger.enabled) return { undo: async () => {} };
    const written = await writeAccountTriggerEnabled(set, trigger.id, false, lifetime);
    return { undo: () => reenableMonitoringTrigger(written.set, trigger.id, lifetime) };
}

/** What can be done with a check of a number of this Account, from Monitoring and from the notice it sent. */
export const monitoringMetricCheckActions = (lifetime: ServerAccountScopeLifetime) => ({
    open: (row: MetricCheckRow) => openMonitoringMetricCheck(row, lifetime),
    pause: (row: MetricCheckRow, until: number) => pauseMonitoringMetricCheck(row, until, lifetime),
    resume: (row: MetricCheckRow) => resumeMonitoringMetricCheck(row, lifetime),
    stop: (row: MetricCheckRow) => stopMonitoringMetricCheck(row, lifetime),
});

export async function resumeMonitoringMetricCheck(row: MetricCheckRow, lifetime: ServerAccountScopeLifetime): Promise<void> {
    const { set, trigger } = await readMonitoringTrigger(row, lifetime);
    if (set.enabled && trigger.enabled) {
        if (trigger.kind === 'schedule' && trigger.pausedUntil !== undefined) {
            await updateWorkflowTrigger({ automationId: set.automationId, triggerId: trigger.id,
                expectedRevision: set.revision, patch: { pausedUntil: null } }, { previousSet: set, accountLifetime: lifetime });
        }
        return;
    }
    await reenableMonitoringTrigger(set, trigger.id, lifetime);
}
