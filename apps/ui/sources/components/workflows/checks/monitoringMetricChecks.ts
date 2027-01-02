import { useEffect, useMemo, useState } from 'react';
import { router } from 'expo-router';
import type { buildHomeViewCheckReachedOccurrenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import type { AutomationTriggerId } from '@happier-dev/protocol/automations/automationTriggerIdentity';
import { mergeAbortSignals } from '@happier-dev/protocol/abortSignal';
import type { WorkflowCheckReadingV1 } from '@happier-dev/protocol/workflows/workflowReadingV1';
import type { WorkflowTriggerListRequestV1, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';
import { deriveWorkflowObservationTriggerIdentityV1 } from '@happier-dev/protocol/workflows/workflowInvocationIdentityV1';
import { isWorkflowSeriesCondition, type WorkflowSeriesCondition } from '@happier-dev/protocol/workflows/workflowReferenceV1';
import { walkWorkflowBlocks } from '@happier-dev/protocol/workflows/workflowV1';

import { loadDaemonMergedProjectionInputs } from '@/agents/backendCatalog/loadDaemonMergedProjectionInputs';
import { WORKFLOW_STEP_ACTION_CATALOG_SECTIONS } from '@/sync/domains/plugins/ui/projectionSections';

import { useArtifactTitleProjections } from '@/components/artifacts/useArtifactTitleProjections';
import { readStoredHostedViewTitle } from '@/components/workflows/library/workflowLibraryCollection';
import { formatTriggerSummary, type TriggerSummarySource } from '@/components/workflows/triggers/formatTriggerSummary';
import { resolveTriggerEditorHref } from '@/components/workflows/triggers/triggerEditorDestination';
import { readSavedTriggerDefinition } from '@/components/workflows/triggers/workflowTriggerDraft';
import { useWorkflowTriggerSets } from '@/components/workflows/triggers/useWorkflowTriggerSets';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainDeep } from '@/sync/domains/state/structuralSharing';
import { readListedHostedDataViewDelivery } from '@/sync/domains/workflows/hostedDataViewDeliveryBroker';
import { subscribeVisibleWorkflowRunListInvalidation } from '@/sync/domains/workflows/workflowRunListInvalidation';
import { createWorkflowDefinition, getWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import {
    addWorkflowTrigger, listWorkflowTriggerSets, removeWorkflowTrigger, updateWorkflowTrigger, writeAccountTriggerEnabled,
    type WorkflowTriggerWriteResult,
} from '@/sync/domains/workflows/workflowTriggerActions';
import { t } from '@/text';

import { lookAtMonitoringMetricNow, readHostedCheckNowSigner, type HostedCheckNowSigner } from './monitoringCheckNow';
import { isFollowedEvent, readEventCheck } from './eventCheck';
import { deleteUnusedCheckCompanion, findHomeCheckLookCompanion, prepareHomeCheckLookRemoval } from './homeCheckLook';
import { buildNumberCheckHref } from './numberCheckRoute';
import { listPluginCheckReadings } from './checkPluginReadings';
import { CHECK_LOOK_STEP_ID, readCheckImproveInvestigation, readCheckedViewId, readQualifiedCheckOperands, readViewChecks, readPausedUntil, type CheckStart } from './viewCheck';

export type MetricCheckIdentity = Readonly<{ automationId: string; triggerId: string }>;
/** Puts a removed check back. `false`: the person canceled its approval, so it is still removed. */
export type MetricCheckUndo = () => Promise<void | false>;

export type MetricCheckStopResult =
    | Readonly<{ kind: 'removed'; undo: MetricCheckUndo; receipt?: WorkflowTriggerWriteResult }>
    | Readonly<{ kind: 'stopped'; receipt?: WorkflowTriggerWriteResult }>;
export type MetricCheckValue<T> = Readonly<{ kind: 'available'; value: T }> | Readonly<{ kind: 'unavailable' }>;
export type MetricCheckReadingState = 'fine' | 'crossed' | 'crossed_second_limit' | 'not_enough_data' | 'source_not_reachable';
export type MetricCheckState = Readonly<{ kind: MetricCheckReadingState | 'stopped' | 'not_looked_yet' | 'unavailable' }>
    | Readonly<{ kind: 'paused'; until: number | null }>;
export type MetricCheckReading = Readonly<{
    runId: string;
    at: number;
    value: MetricCheckValue<number>;
    state: MetricCheckReadingState;
    told?: WorkflowCheckReadingV1['told'];
    period?: WorkflowCheckReadingV1['period'];
    limits?: readonly number[];
    reason?: string;
}>;
export type MetricCheckLimit = Readonly<{ value: number; direction: 'above' | 'below' | 'either' }>;
export type MetricCheckRow = Readonly<MetricCheckIdentity & {
    key: string;
    name: string | null;
    projectId: string | null;
    /** A `list` has no number: it tells what is new in it, or that an event happened. */
    sourceKind: 'data_view' | 'workflow_metric' | 'list';
    looker?: 'home' | 'computer';
    hostedCheck?: true;
    /** The computer that looks, where one is chosen. */
    machineId?: string;
    nextLookAt?: number | null;
    /** The step that looks into a crossing, and its Agent where one is named. A check of the Home has it in a Workflow of its own. */
    looksInto?: Readonly<{
        blockId: string; agentId: string | null; automationId?: string; improves?: true;
        /** Something of the person's own runs then; a Workflow is named by its reference. */
        own?: true;
        workflowRef?: string;
        /** A check of the Home names only the Workflow: whether that runs something or only sends the message on is known once it was read. */
        holds?: 'response' | 'message';
        homeOccurrence?: Omit<Parameters<typeof buildHomeViewCheckReachedOccurrenceV1>[0], 'at' | 'triggerId'> & Readonly<{ triggerId: AutomationTriggerId }>;
    }>;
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

// null is a private alert evidenced by its retained readings when its review could not be opened.
type PrivateCheckConditions = ReadonlyMap<string, WorkflowSeriesCondition | null>;

function readPrivateDelivery(set: WorkflowTriggerSetV1) {
    return set.observationOnly?.brokerDelivery
        ? readListedHostedDataViewDelivery(set.observationOnly.brokerDeliveryReview) : null;
}

function readFollowedEvent(set: WorkflowTriggerSetV1) {
    const check = readEventCheck(set);
    return check && isFollowedEvent(check.trigger.eventRef) ? check : null;
}

/** Projects the addressed Account's own Automation census. */
export function projectMonitoringMetricChecks(sets: readonly WorkflowTriggerSetV1[], privateChecks?: PrivateCheckConditions): readonly MetricCheckRow[] {
    const rows: MetricCheckRow[] = [];
    const now = Date.now();
    for (const set of sets) {
        const hosted = set.observationOnly?.hostedDataViewAlert;
        const viewId = set.hostedDataViewArtifactId;
        const delivery = viewId ? readPrivateDelivery(set) : null;
        const privateCondition = delivery?.kind === 'alert' ? delivery.condition : delivery === null ? privateChecks?.get(set.automationId) : undefined;
        const conditions: readonly WorkflowSeriesCondition[] = hosted && viewId ? [hosted.condition]
            : privateCondition ? [privateCondition]
            : set.target?.kind === 'inline' ? walkWorkflowBlocks(set.target.definition.blocks).flatMap(block =>
                'onlyWhen' in block && isWorkflowSeriesCondition(block.onlyWhen) ? [block.onlyWhen] : [])
                : [];
        const list = conditions.length === 0 && ((set.target?.kind === 'inline' && walkWorkflowBlocks(set.target.definition.blocks).some(block =>
            'onlyWhen' in block && block.onlyWhen?.kind === 'list_changed')) || readFollowedEvent(set) !== null);
        if (conditions.length === 0 && privateCondition !== null && !list) continue;
        const numericLimits = conditions.flatMap(condition => condition.kind === 'threshold'
            ? [{ value: condition.threshold, direction: condition.direction }] : []);
        const destination = (hosted || privateCondition !== undefined) && viewId ? { kind: 'data_view', artifactId: viewId } as const
            : { kind: 'workflow_trigger' } as const;
        const looksInto = set.target?.kind === 'inline' ? walkWorkflowBlocks(set.target.definition.blocks).flatMap(block =>
            (block.kind === 'step' || block.kind === 'workflow' || block.kind === 'action') && block.metricReaction
                ? [{ blockId: block.id, agentId: block.kind === 'step' ? block.execution?.agentTarget?.identity.localId ?? null : null,
                    ...(block.kind === 'step' ? {} : block.kind === 'action' ? { own: true as const }
                        : block.metricReaction.crossingInputs ? { own: true as const, workflowRef: block.workflowRef } : { improves: true as const }) }]
                : [])[0] : undefined;
        for (const trigger of set.triggers) {
            const identity = { automationId: set.automationId, triggerId: trigger.id };
            const companion = viewId ? readMetricCheckCompanionLook(sets, identity) : undefined;
            const look = companion ?? looksInto;
            const pausedUntil = readPausedUntil(trigger, now);
            const state = set.turnOffPending ? UNAVAILABLE
                : !set.enabled || !trigger.enabled ? { kind: 'stopped' } as const
                    : pausedUntil !== null ? { kind: 'paused', until: pausedUntil } as const : UNAVAILABLE;
            rows.push({
                automationId: set.automationId, triggerId: trigger.id,
                key: JSON.stringify([set.automationId, trigger.id]), name: readStoredHostedViewTitle(set.name) ?? null,
                projectId: set.deploymentEnvironment?.projectSourceId ?? null,
                sourceKind: list ? 'list' : destination.kind === 'data_view' ? 'data_view' : 'workflow_metric',
                looker: destination.kind === 'data_view' || set.executionPlacement === 'cloud' ? 'home' : 'computer',
                ...(viewId && set.observationOnly?.brokerDelivery && trigger.kind === 'schedule' ? { hostedCheck: true as const } : {}),
                ...(set.project?.machineId ? { machineId: set.project.machineId } : {}),
                nextLookAt: set.enabled && trigger.enabled && trigger.kind === 'schedule' ? trigger.nextRunAt ?? null : null,
                ...(look ? { looksInto: look } : {}),
                lastValue: UNAVAILABLE, unit: UNAVAILABLE, lastReadingAt: null,
                limits: numericLimits.length > 0 && numericLimits.length === conditions.length ? { kind: 'available', value: numericLimits } : UNAVAILABLE,
                state,
                canChange: set.legacy?.editable !== false,
                setUpBy: null, trigger, destination,
            });
        }
    }
    return rows;
}

export function readMetricCheckCompanionLook(sets: readonly WorkflowTriggerSetV1[], check: MetricCheckIdentity): MetricCheckRow['looksInto'] {
    const companion = findHomeCheckLookCompanion(sets, check);
    return companion ? {
        blockId: CHECK_LOOK_STEP_ID, agentId: null, automationId: companion.set.automationId,
        homeOccurrence: { triggerId: companion.triggerId, sourceSelectorId: companion.sourceSelectorId, source: companion.source },
    } : undefined;
}

export function findMonitoringMetricCheck(rows: readonly MetricCheckRow[], identity: MetricCheckIdentity): MetricCheckRow | undefined {
    return rows.find(row => row.automationId === identity.automationId && row.triggerId === identity.triggerId);
}

export async function readPrivateMonitoringChecks(
    sets: readonly WorkflowTriggerSetV1[], lifetime: ServerAccountScopeLifetime, signal: AbortSignal,
): Promise<PrivateCheckConditions> {
    const pending = sets.flatMap(set => {
        const { hostedDataViewArtifactId: artifactId, observationOnly, automationId } = set;
        const trigger = set.triggers.length === 1 ? set.triggers[0] : undefined;
        if (!artifactId || !observationOnly?.brokerDelivery || !trigger || readPrivateDelivery(set)) return [];
        return [{ automationId, triggerId: trigger.id, artifactId, pin: observationOnly.brokerDelivery, review: observationOnly.brokerDeliveryReview }];
    });
    const conditions = new Map<string, WorkflowSeriesCondition | null>();
    if (pending.length === 0) return conditions;

    const [context, content, reviews, workflow] = await Promise.all([
        import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/connectedAccounts/connectedAccountContent'),
        import('@/sync/domains/workflows/hostedDataViewDeliveryBroker'), import('@/sync/ops/actions/workflowActionDeps'),
    ]);
    const account = await context.captureLazyActionAccountContext(lifetime.scope.serverId, signal, undefined, lifetime.scope);
    try {
        const storage = pending.some(check => check.review !== undefined)
            ? await content.createUiConnectedAccountContent(account, signal).readStorage('identity').catch(() => null) : null;
        const unresolved: typeof pending = [];
        for (const check of pending) {
            signal.throwIfAborted();
            const delivery = storage?.mode === 'e2ee' && check.review !== undefined
                ? await reviews.openListedHostedDataViewDelivery(check.pin, check.review, storage, check).catch(() => null) : null;
            if (delivery?.kind === 'alert') conditions.set(check.automationId, delivery.condition);
            if (!delivery) unresolved.push(check);
        }
        if (unresolved.length > 0) {
            const readings = await workflow.createUiWorkflowAction({ account })
                .readCheckHistory(unresolved.map(check => check.triggerId), signal).catch(() => null);
            for (const check of unresolved) {
                if (readings?.get(check.triggerId)?.length) conditions.set(check.automationId, null);
            }
        }
        return conditions;
    } finally { account.dispose(); }
}

function useProjectedMonitoringChecks(
    request: WorkflowTriggerListRequestV1 | null, lifetime: ServerAccountScopeLifetime | null, presented: boolean,
    signerNeeded: boolean, selectedTriggerId?: string,
): Readonly<{
    sets: readonly WorkflowTriggerSetV1[];
    rows: readonly MetricCheckRow[];
    status: 'loading' | 'ready' | 'unavailable';
    hostedSigner: HostedCheckNowSigner | null;
    retry: () => void;
}> {
    const { sets, status, retry } = useWorkflowTriggerSets(request, lifetime, { demanded: presented });
    const automationId = request && 'automationId' in request ? request.automationId : undefined;
    const [privateChecks, setPrivateChecks] = useState<Readonly<{
        lifetime: ServerAccountScopeLifetime;
        automationId: string | undefined;
        conditions: PrivateCheckConditions;
    }> | null>(null);
    const hasPrivate = useMemo(() => sets.some(set => set.observationOnly?.brokerDelivery && !readPrivateDelivery(set)), [sets]);
    useEffect(() => {
        if (!presented || !lifetime?.isCurrent() || !hasPrivate) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void readPrivateMonitoringChecks(sets, lifetime, controller.signal).then(conditions => {
            if (!controller.signal.aborted) setPrivateChecks({ lifetime, automationId, conditions });
        }, () => {
            // What was known before stays; without it the private checks remain unlisted.
            if (!controller.signal.aborted) setPrivateChecks(known => known?.lifetime === lifetime && known.automationId === automationId ? known : { lifetime, automationId, conditions: new Map() });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [automationId, hasPrivate, lifetime, presented, sets]);
    const conditions = privateChecks !== null && privateChecks.lifetime === lifetime && privateChecks.automationId === automationId ? privateChecks.conditions : undefined;
    const rows = useMemo(() => projectMonitoringMetricChecks(sets, conditions), [sets, conditions]);
    const needsHostedSigner = signerNeeded && presented && rows.some(row =>
        (selectedTriggerId === undefined || row.triggerId === selectedTriggerId) && row.hostedCheck && row.canChange && row.state.kind !== 'stopped');
    const [signer, setSigner] = useState<Readonly<{ lifetime: ServerAccountScopeLifetime; fact: HostedCheckNowSigner }> | null>(null);
    useEffect(() => {
        if (!needsHostedSigner || !lifetime?.isCurrent()) return;
        const controller = new AbortController();
        const retirement = lifetime.onRetire(() => controller.abort());
        void readHostedCheckNowSigner(lifetime, controller.signal).then(fact => {
            if (!controller.signal.aborted) setSigner({ lifetime, fact });
        }, () => {
            if (!controller.signal.aborted) setSigner({ lifetime, fact: { kind: 'unavailable', errorCode: 'target_unavailable' } });
        });
        return () => { controller.abort(); retirement.dispose(); };
    }, [lifetime, needsHostedSigner]);
    const hostedSigner = needsHostedSigner && lifetime?.isCurrent() && signer?.lifetime === lifetime ? signer.fact : null;
    // A private check is recognised only once its own details were read: until then the list isn't complete.
    const identifying = status === 'ready' && hasPrivate && conditions === undefined;
    return { sets, rows, status: status === 'failed' ? 'unavailable' : identifying ? 'loading' : status, hostedSigner, retry };
}

export function useMonitoringMetricChecks(lifetime: ServerAccountScopeLifetime | null, presented: boolean) {
    return useProjectedMonitoringChecks(ACCOUNT_AUTOMATIONS, lifetime, presented, true);
}

export function useMonitoringMetricCheck(
    check: MetricCheckIdentity | null, lifetime: ServerAccountScopeLifetime | null, presented: boolean, needsActions: boolean,
) {
    const { sets, rows, status, hostedSigner, retry } = useProjectedMonitoringChecks(
        check && { automationId: check.automationId }, lifetime, presented, needsActions, check?.triggerId,
    );
    const set = check && sets.find(candidate => candidate.automationId === check.automationId);
    const metric = check ? findMonitoringMetricCheck(rows, check) : undefined;
    return { set, metric, status, hostedSigner, retry };
}

/** The Home keeps no name for a private check: in a list it is called like the View it reads. */
export function useMetricChecksNamedByView(
    rows: readonly MetricCheckRow[], lifetime: ServerAccountScopeLifetime | null, presented: boolean,
): readonly MetricCheckRow[] {
    const viewIds = useMemo(() => [...new Set(rows.flatMap(row => row.name === null && row.destination.kind === 'data_view' ? [row.destination.artifactId] : []))], [rows]);
    const titles = useArtifactTitleProjections(lifetime?.scope ?? null, viewIds, presented, null, lifetime ?? undefined);
    return useMemo(() => {
        if (viewIds.length === 0) return rows;
        const titleByView = new Map(viewIds.map((id, index) => [id, titles[index]]));
        return rows.map(row => {
            const title = row.name === null && row.destination.kind === 'data_view' ? titleByView.get(row.destination.artifactId) : null;
            return title ? { ...row, name: title } : row;
        });
    }, [rows, titles, viewIds]);
}

function projectCheckReading(reading: WorkflowCheckReadingV1 & Readonly<{ runId: string }>): MetricCheckReading {
    const { at, outcome, value, ...details } = reading;
    return {
        at,
        value: value === undefined ? UNAVAILABLE : { kind: 'available', value },
        state: outcome === 'failed' ? 'source_not_reachable' : outcome === 'crossed' ? 'crossed' : 'fine',
        ...details,
    };
}

/** Reads one retained page for the selected check. Readings are ordered oldest first within the page. */
export async function readMonitoringMetricCheckPage(
    row: MetricCheckIdentity, lifetime: ServerAccountScopeLifetime, cursor?: string, signal?: AbortSignal,
): Promise<Readonly<{ readings: readonly MetricCheckReading[]; nextCursor?: string; hasUnreadableReadings?: true }>> {
    const retired = new AbortController();
    const retirement = lifetime.onRetire(() => retired.abort());
    const request = mergeAbortSignals([retired.signal, signal]);
    try {
        const [{ captureLazyActionAccountContext }, { createUiWorkflowAction }] = await Promise.all([
            import('@/sync/ops/actions/actionAccountContext'), import('@/sync/ops/actions/workflowActionDeps'),
        ]);
        request.signal.throwIfAborted();
        const account = await captureLazyActionAccountContext(lifetime.scope.serverId, request.signal, undefined, lifetime.scope);
        try {
            const { readings, ...page } = await createUiWorkflowAction({ account }).readCheckHistoryPage(row.triggerId, cursor, request.signal);
            request.signal.throwIfAborted();
            return { ...page, readings: [...readings].reverse().map(projectCheckReading) };
        } finally { account.dispose(); }
    } finally {
        request.dispose();
        retirement.dispose();
    }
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

        const controller = new AbortController();
        const { signal } = controller;
        let reading = false;
        const pending = new Set<string>();
        const read = async (changed: string[]) => {
            if (signal.aborted || changed.length === 0) return;
            if (reading) {
                for (const id of changed) pending.add(id);
                return;
            }
            reading = true;
            const affected = new Set(changed);
            try {
                const [{ captureLazyActionAccountContext }, { createUiWorkflowAction }] = await Promise.all([
                    import('@/sync/ops/actions/actionAccountContext'),
                    import('@/sync/ops/actions/workflowActionDeps'),
                ]);
                const account = await captureLazyActionAccountContext(scope.serverId, signal, undefined, scope);
                try {
                    const readings = await createUiWorkflowAction({ account }).readCheckHistory(changed, signal);
                    if (signal.aborted) return;
                    setSnapshot(previous => {
                        const retained = previous?.lifetime === lifetime && previous.rows === visibleRows ? previous.history : EMPTY_HISTORY;
                        const history = new Map(retained);
                        let differs = false;
                        for (const { key, triggerId } of visibleRows) {
                            if (!affected.has(triggerId)) continue;
                            const looks = readings.get(triggerId);
                            if (!looks?.length) {
                                if (history.delete(key)) differs = true;
                                continue;
                            }
                            const before = retained.get(key);
                            const next = retainDeep(before, [...looks].reverse().map(projectCheckReading));
                            history.set(key, next);
                            differs ||= before !== next;
                        }
                        return differs ? { lifetime, rows: visibleRows, history } : previous;
                    });
                } finally { account.dispose(); }
            } catch {
                // Keep the last published readings until this visible scope wakes again.
            } finally {
                reading = false;
                if (pending.size) {
                    const queued = [...pending].sort();
                    pending.clear();
                    void read(queued);
                }
            }
        };
        const release = subscribeVisibleWorkflowRunListInvalidation({
            lifetime,
            retainDemand: false,
            isVisibleWindowLoaded: () => true,
            invalidate: ({ summaryTargets }) => {
                if (summaryTargets === undefined) { void read(triggerIds); return; }
                const affected = new Set<string>();
                for (const row of visibleRows) {
                    if (summaryTargets.some(target => target.triggerId != null
                        ? target.triggerId === row.triggerId : target.automationId === row.automationId)) affected.add(row.triggerId);
                }
                void read([...affected].sort());
            },
        });
        const retirement = lifetime.onRetire(() => {
            controller.abort();
            setSnapshot(previous => previous?.lifetime === lifetime ? null : previous);
        });
        void read(triggerIds);
        return () => {
            controller.abort();
            retirement.dispose();
            release();
        };
    }, [lifetime, presented, visibleRows]);

    return lifetime?.isCurrent() && snapshot?.lifetime === lifetime && snapshot.rows === visibleRows
        ? snapshot.history : EMPTY_HISTORY;
}

async function readMonitoringTrigger(row: MetricCheckIdentity, lifetime: ServerAccountScopeLifetime) {
    const [set] = await listWorkflowTriggerSets({ automationId: row.automationId }, { accountLifetime: lifetime });
    const trigger = set?.triggers.find(candidate => candidate.id === row.triggerId);
    if (!set || !trigger) {
        throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    }
    return { set, trigger };
}

export async function openMonitoringMetricCheck(row: MetricCheckIdentity & Partial<Pick<MetricCheckRow, 'destination' | 'name'>>, lifetime: ServerAccountScopeLifetime, start?: CheckStart): Promise<void> {
    if (!lifetime.isCurrent()) return;
    const destination = row.destination;
    if (destination?.kind === 'data_view') {
        const { showExistingViewCheckSheet } = await import('./ViewCheckSheet');
        showExistingViewCheckSheet({ artifactId: destination.artifactId, automationId: row.automationId,
            triggerId: row.triggerId, accountLifetime: lifetime, ...(row.name === null || row.name === undefined ? {} : { name: row.name }) });
        return;
    }
    const { set: resolvedSet } = await readMonitoringTrigger(row, lifetime);
    if (!lifetime.isCurrent()) return;
    if (destination === undefined && resolvedSet.hostedDataViewArtifactId) {
        const { showExistingViewCheckSheet } = await import('./ViewCheckSheet');
        if (lifetime.isCurrent()) showExistingViewCheckSheet({ artifactId: resolvedSet.hostedDataViewArtifactId, automationId: row.automationId,
            triggerId: row.triggerId, accountLifetime: lifetime });
        return;
    }
    const { readScriptCheck } = await import('./scriptCheck');
    const check = readScriptCheck(resolvedSet);
    if (check) {
        const { showScriptCheckSheet } = await import('./ScriptCheckSheet');
        if (lifetime.isCurrent()) showScriptCheckSheet({ source: check.source, once: null, lifetime,
            ...(start ? { start, machineId: check.machineId } : { existing: { set: resolvedSet, check } }) });
        return;
    }
    const operands = readQualifiedCheckOperands(resolvedSet);
    const machineId = resolvedSet.project?.machineId;
    if (operands && machineId) {
        const inputs = await loadDaemonMergedProjectionInputs({ machineId, serverId: lifetime.scope.serverId,
            accountLifetime: lifetime, sections: WORKFLOW_STEP_ACTION_CATALOG_SECTIONS });
        if (!lifetime.isCurrent()) return;
        const reading = listPluginCheckReadings(Object.values(inputs?.pluginUiProjection?.actionsById ?? {}), machineId)
            .find(({ action }) => buildQualifiedPluginContributionKey(action) === buildQualifiedPluginContributionKey(operands.action));
        const source = reading?.select(operands.inputs);
        const record = source ? readViewChecks([resolvedSet], source)[0] : undefined;
        if (source && record?.kind === 'window' && record.looker === 'computer') {
            const { showQualifiedCheckSheet } = await import('./ViewCheckSheet');
            showQualifiedCheckSheet({ source, name: resolvedSet.name ?? record.value.title, lifetime, ...(start ? { start } : { record }) });
            return;
        }
    }
    const { readDiscussionCheck } = await import('./discussionCheck');
    const discussionCheck = readDiscussionCheck(resolvedSet);
    if (discussionCheck) {
        const { showDiscussionCheckSheet } = await import('./DiscussionCheckSheet');
        // It was saved under the Discussion's own title.
        if (lifetime.isCurrent()) showDiscussionCheckSheet({ discussion: { id: discussionCheck.source.discussionId, title: resolvedSet.name ?? t('session.collaboration.discussion.title') },
            existing: { set: resolvedSet, check: discussionCheck }, lifetime });
        return;
    }
    const eventCheck = readFollowedEvent(resolvedSet);
    if (eventCheck) {
        const { showEventCheckSheet } = await import('./EventCheckSheet');
        // It was saved under the event's own title.
        if (lifetime.isCurrent()) showEventCheckSheet({ event: { eventRef: eventCheck.trigger.eventRef, machineId: eventCheck.when.watcherMachineId ?? eventCheck.project?.machineId ?? null,
            title: resolvedSet.name ?? formatTriggerSummary(eventCheck.trigger, { form: 'name' }) }, existing: { set: resolvedSet, check: eventCheck }, lifetime });
        return;
    }
    router.push(resolveTriggerEditorHref({ automationId: row.automationId, triggerId: row.triggerId,
        serverId: lifetime.scope.serverId, scopeSessionId: resolvedSet.scopeSessionId }));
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
    } finally { retirement.dispose(); }
}

async function prepareMetricCheckRemoval(
    set: WorkflowTriggerSetV1, trigger: WorkflowTriggerSetV1['triggers'][number], lifetime: ServerAccountScopeLifetime,
): Promise<Readonly<{ undo: MetricCheckUndo; removeLook?: () => Promise<void> }>> {
    const artifactId = set.hostedDataViewArtifactId;
    if (artifactId) {
        const { newHostedDataViewAutomationDraft, readHostedDataViewScheduleEdit, saveHostedDataViewAutomation } =
            await import('@/sync/domains/workflows/hostedDataViewAutomation');
        const retired = new AbortController();
        const retirement = lifetime.onRetire(() => retired.abort());
        try {
            const saved = await readHostedDataViewScheduleEdit({ automationId: set.automationId, triggerId: trigger.id, artifactId },
                { accountLifetime: lifetime, signal: retired.signal });
            if (saved.kind !== 'ready') throw new WorkflowActionError({ rawCode: 'data_view_rearm_required', message: 'data_view_rearm_required' });
            if (saved.revision !== set.revision) throw new WorkflowActionError({ rawCode: 'currentness_conflict', message: 'currentness_conflict' });
            const look = await prepareHomeCheckLookRemoval({ automationId: set.automationId, triggerId: trigger.id }, lifetime);
            const draft = newHostedDataViewAutomationDraft(artifactId, saved.delivery);
            const { schedule, overlapPolicy, chartRef } = saved.trigger;
            return {
                ...(look ? { removeLook: look.remove } : {}),
                undo: async () => {
                    if (!await saveHostedDataViewAutomation(draft, { kind: 'schedule', enabled: true, schedule,
                        ...(overlapPolicy === undefined ? {} : { overlapPolicy }),
                        ...(chartRef === undefined ? {} : { chartRef }) }, lifetime, set.name)) return false;
                    const restored = deriveWorkflowObservationTriggerIdentityV1(lifetime.scope.accountId, draft.actionRequestId);
                    // Home validates that the source is enabled when the companion is armed.
                    await look?.restore(restored);
                    if (!saved.enabled) {
                        await updateWorkflowTrigger({ automationId: restored.automationId, triggerId: restored.triggerId,
                            patch: { enabled: false } }, { accountLifetime: lifetime, confirmed: true });
                    }
                },
            };
        } finally { retirement.dispose(); }
    }

    const definition = readSavedTriggerDefinition(trigger);
    const restoredDefinition = definition?.kind === 'schedule' && trigger.kind === 'schedule' && trigger.chartRef !== undefined
        ? { ...definition, chartRef: trigger.chartRef } : definition;
    const { context, project, target } = set;
    if (!restoredDefinition || !context || !project || !target) {
        throw new WorkflowActionError({ rawCode: 'source_unavailable', message: 'source_unavailable' });
    }
    const viewId = readCheckedViewId(set);
    const check = viewId ? readViewChecks([set], viewId)[0] : undefined;
    const improve = check?.kind === 'window' && check.looker === 'computer' ? readCheckImproveInvestigation(check.value.investigation) : undefined;
    // Capture the recipe for Undo. If it can't be read, leave the original in place.
    const companion = improve ? await getWorkflowDefinition({ definitionId: improve.workflowRef, accountLifetime: lifetime }).catch(() => null) : null;
    let removed = false;
    const { approvalProfileId, display, executionTarget, inputs, roleOverrides, settings, visibleTeamId } = context;
    return {
        ...(companion ? { removeLook: async () => {
            removed = await deleteUnusedCheckCompanion(companion.definitionId, lifetime, companion.metadata.title);
        } } : {}),
        undo: async () => {
            const recreated = removed && companion ? await createWorkflowDefinition({
                definition: companion.definition, metadata: companion.metadata, accountLifetime: lifetime,
            }) : undefined;
            const restoredTarget = recreated && target.kind === 'inline' ? { ...target, definition: { ...target.definition,
                blocks: target.definition.blocks.map(block => block.kind === 'workflow' && block.workflowRef === companion?.definitionId
                    ? { ...block, workflowRef: recreated.definitionId } : block),
            } } : target;
            try {
                await addWorkflowTrigger({
                    target: restoredTarget, project, trigger: { ...restoredDefinition, enabled: set.enabled && trigger.enabled },
                    approvalProfileId, display, executionTarget, inputs, roleOverrides, settings, visibleTeamId,
                    deploymentEnvironment: set.deploymentEnvironment, priority: set.priority, maxActiveRuns: set.maxActiveRuns,
                }, { accountLifetime: lifetime, confirmed: true });
            } catch (error) {
                if (recreated) await deleteUnusedCheckCompanion(recreated.definitionId, lifetime);
                throw error;
            }
        },
    };
}

/** Stop the selected trigger. Only an empty retained history permits removal and Undo. An event's private source couldn't be put back, so it is kept. */
export async function stopMonitoringMetricCheck(identity: MetricCheckIdentity, lifetime: ServerAccountScopeLifetime): Promise<MetricCheckStopResult> {
    const { set, trigger } = await readMonitoringTrigger(identity, lifetime);
    const turnOff = async (): Promise<MetricCheckStopResult> => !set.enabled || !trigger.enabled ? { kind: 'stopped' }
        : { kind: 'stopped', receipt: await writeAccountTriggerEnabled(set, trigger.id, false, lifetime) };
    if (trigger.kind === 'pluginEvent') return turnOff();
    let cursor: string | undefined;
    do {
        const page = await readMonitoringMetricCheckPage(identity, lifetime, cursor);
        if (page.readings.length > 0 || page.hasUnreadableReadings) return turnOff();
        cursor = page.nextCursor;
    } while (cursor !== undefined);
    const { undo, removeLook } = await prepareMetricCheckRemoval(set, trigger, lifetime);
    const receipt = await removeWorkflowTrigger({ automationId: set.automationId, triggerId: trigger.id, expectedRevision: trigger.revision },
        { accountLifetime: lifetime, confirmed: true });
    await removeLook?.();
    return { kind: 'removed', undo, receipt };
}

/** What can be done with a check of a number of this Account, from Monitoring and from the notice it sent. */
export const monitoringMetricCheckActions = (lifetime: ServerAccountScopeLifetime, hostedSigner: HostedCheckNowSigner | null = null) => ({
    openDetails: (row: MetricCheckRow) => {
        // A list has no numbers for that page: it opens as its window.
        if (row.sourceKind === 'list') return openMonitoringMetricCheck(row, lifetime);
        if (lifetime.isCurrent()) router.push(buildNumberCheckHref({ automationId: row.automationId, triggerId: row.triggerId, serverId: lifetime.scope.serverId }));
    },
    open: (row: MetricCheckRow) => openMonitoringMetricCheck(row, lifetime),
    pause: (row: MetricCheckRow, until: number) => pauseMonitoringMetricCheck(row, until, lifetime),
    resume: (row: MetricCheckRow) => resumeMonitoringMetricCheck(row, lifetime),
    checkNow: {
        accountLifetime: lifetime,
        canAsk: (row: MetricCheckRow) => row.looker === 'home'
            ? row.hostedCheck === true && hostedSigner?.kind === 'available' : true,
        look: (row: MetricCheckRow) => lookAtMonitoringMetricNow(row, lifetime),
    },
    stop: (row: MetricCheckRow) => stopMonitoringMetricCheck(row, lifetime),
});

export async function resumeMonitoringMetricCheck(row: MetricCheckIdentity, lifetime: ServerAccountScopeLifetime): Promise<void> {
    const { set, trigger } = await readMonitoringTrigger(row, lifetime);
    if (set.enabled && trigger.enabled) {
        if (trigger.kind === 'schedule' && trigger.pausedUntil !== undefined) {
            await updateWorkflowTrigger({ automationId: set.automationId, triggerId: trigger.id,
                expectedRevision: set.revision, patch: { pausedUntil: null } }, { previousSet: set, accountLifetime: lifetime });
        }
        return;
    }
    const brokerDelivery = set.observationOnly?.brokerDelivery;
    if (brokerDelivery && brokerDelivery.input === undefined) {
        await openMonitoringMetricCheck(row, lifetime);
        return;
    }
    try {
        await reenableMonitoringTrigger(set, trigger.id, lifetime);
    } catch (error) {
        // The person canceled its approval: the check stays as it was, and nothing failed.
        if (!(error instanceof WorkflowActionError && error.rawCode === 'approval_canceled')) throw error;
    }
}
