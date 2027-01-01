import type { ActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { buildAutomationRunSummaryChangeEntityIdV1, buildAutomationTriggerDispositionChangeEntityIdV1, isAccountCurrentnessEntityIdV1, readAutomationRunSummaryAutomationIdV1, TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1, type WorkflowRunChangeHintV1 } from '@happier-dev/protocol/changes';
import { workflowDefinitionArtifactSharingAdapterV1 } from '@happier-dev/protocol/artifacts/artifactSharingV1';
import { homeAccountChangeAffectsArtifactKinds } from '@/sync/runtime/orchestration/changesPlanner';
import {
    isArtifactWakeAwaitingClassifiedFeed,
    subscribeHomeAccountChange,
    type HomeAccountChangeEvent,
} from '@/sync/runtime/orchestration/homeAccountChange';
import { retainWorkflowRunReadDemand } from './workflowRunReadDemand';

const entityIdSetCache = new WeakMap<readonly string[], ReadonlySet<string>>();

function readEntityIdSet(entityIds: readonly string[] | undefined): ReadonlySet<string> | undefined {
    if (entityIds === undefined) return undefined;
    let cached = entityIdSetCache.get(entityIds);
    if (cached === undefined) {
        cached = new Set(entityIds);
        entityIdSetCache.set(entityIds, cached);
    }
    return cached;
}

function accountChangeAffectsWorkflowRunList(
    event: HomeAccountChangeEvent,
    entityIdSet: ReadonlySet<string> | undefined,
    runId?: string,
    source: 'workflow' | 'automation' = 'workflow',
): boolean {
    if (source === 'automation' && event.automationRunsAffect === false) return false;
    if (event.entityIds === undefined || (source === 'automation' && event.changeKinds?.includes('automation') === true)) {
        return true;
    }
    if (runId !== undefined) {
        return entityIdSet!.has(`workflow-run:${runId}`);
    }
    const prefix = source === 'automation' ? 'automation:' : 'workflow-run:';
    for (const entityId of event.entityIds) {
        if (entityId.startsWith(prefix)) return true;
    }
    return false;
}

export type WorkflowRunListInvalidation = Readonly<{
    summaryCurrent: boolean;
    runIds?: readonly string[];
    sourceArtifactIds?: readonly string[];
    /** An empty list is a known summary-neutral wake. Absence retains recovery. */
    summaryTargets?: readonly NonNullable<WorkflowRunChangeHintV1['summary']>[];
    attentionUnchanged?: true;
}>;

/**
 * Observe the incumbent Home Account-change wake for a visible Runs window
 * or one demanded exact Run. Invocation-only writes use this same wake.
 *
 * This does not interpret Run state or own synchronization: the existing list
 * query remains authoritative for filter membership, including attention.
 */
export function subscribeVisibleWorkflowRunListInvalidation(params: Readonly<{
    lifetime: ActiveServerAccountScopeLifetime;
    runId?: string;
    runIds?: readonly string[];
    triggerId?: string;
    occurrence?: Readonly<{
        automationId: string;
        readNotCurrent: () => boolean;
        getHeldMachineId?: () => string | undefined;
    }>;
    /** Companion Automations whose exact occurrence Runs this visible batch can discover. */
    occurrenceAutomationIds?: ReadonlySet<string>;
    /** Exact source whose live grants determine this demanded Run's access. */
    sourceArtifactId?: string | null;
    /** Sources currently demanded by the query owner, including exact Run-set windows. */
    sourceArtifactIds?: () => readonly string[];
    /** List queries can discover Runs from newly granted sources, even in an empty window. */
    discoverSourceArtifacts?: boolean;
    source?: 'workflow' | 'automation';
    isVisibleWindowLoaded: () => boolean;
    /**
     * Run rows and their access facts are in the changes feed, so a primary-Home reconnect's
     * catch-up publishes each Run that changed while away. A reader that reports its read state
     * hears the reconnect only as a retry while its last read did not succeed; a reader without
     * one re-reads on every reconnect.
     */
    readNotCurrent?: () => boolean;
    /** Whether this subscription represents active visible workflow-run read demand. Defaults to true for workflow sources. */
    retainDemand?: boolean;
    invalidate: (options: WorkflowRunListInvalidation) => void;
}>): () => void {
    const readNotCurrent = params.occurrence?.readNotCurrent ?? params.readNotCurrent;
    const watchedRunIds = params.runIds ? new Set(params.runIds) : undefined;
    const triggerEntityId = params.triggerId === undefined ? undefined : buildAutomationTriggerDispositionChangeEntityIdV1(params.triggerId);
    const releaseDemand = params.retainDemand !== false && params.source !== 'automation'
        ? retainWorkflowRunReadDemand(params.lifetime)
        : () => {};
    const unsubscribe = subscribeHomeAccountChange((event) => {
        if (!params.lifetime.isCurrent()) return;
        if (!areServerProfileIdentifiersEquivalent(event.serverId, params.lifetime.scope.serverId)) return;
        if (isArtifactWakeAwaitingClassifiedFeed(event)) return;
        // Grant changes publish the source Artifact, and membership changes publish
        // Teams; neither needs to mutate the Run or advance its revision.
        const entityIdSet = readEntityIdSet(event.entityIds);
        const teamsChanged = entityIdSet?.has(TEAMS_ACCOUNT_CHANGE_ENTITY_ID_V1) === true;
        const hasArtifactChanges = event.changeKinds?.includes('artifact') === true;
        const demandedSources = hasArtifactChanges || teamsChanged
            ? params.sourceArtifactIds?.() ?? (params.sourceArtifactId ? [params.sourceArtifactId] : [])
            : [];
        const changedSources = hasArtifactChanges ? [...new Set([
            ...(entityIdSet ? demandedSources.filter(id => entityIdSet.has(id)) : []),
            ...(params.discoverSourceArtifacts === true && homeAccountChangeAffectsArtifactKinds(event,
                [workflowDefinitionArtifactSharingAdapterV1.kind]) ? event.changedWorkflowDefinitionIds ?? [] : []),
        ])] : [];
        const accessChanged = (params.source ?? 'workflow') === 'workflow'
            && (changedSources.length > 0 || (teamsChanged && (params.runId === undefined || demandedSources.length > 0)));
        if (!accessChanged && watchedRunIds && entityIdSet !== undefined && event.source !== 'connected') {
            let matchedRun = false;
            if (watchedRunIds.size <= entityIdSet.size) {
                for (const runId of watchedRunIds) {
                    if (entityIdSet.has(`workflow-run:${runId}`)) { matchedRun = true; break; }
                }
            } else {
                for (const entityId of event.entityIds!) {
                    if (entityId.startsWith('workflow-run:') && watchedRunIds.has(entityId.slice('workflow-run:'.length))) {
                        matchedRun = true;
                        break;
                    }
                }
            }
            if (!matchedRun) return;
        }
        const occurrence = params.occurrence;
        const heldMachineId = event.source !== 'catch-up-pending' && event.changeKinds?.includes('machine') === true
            ? occurrence?.getHeldMachineId?.() : undefined;
        const batch = params.occurrenceAutomationIds;
        const occurrenceChanged = params.runId === undefined
            ? event.entityIds?.some(id => {
                const automationId = readAutomationRunSummaryAutomationIdV1(id);
                return automationId !== null && automationId !== undefined
                    && (automationId === occurrence?.automationId || batch?.has(automationId) === true);
            }) === true
            : occurrence !== undefined && (
            (heldMachineId !== undefined && entityIdSet?.has(heldMachineId) === true)
            || event.entityIds?.some(id =>
                // The old coalescing key is still readable from retained change feeds.
                id === buildAutomationRunSummaryChangeEntityIdV1(occurrence.automationId, params.runId)
                || id === buildAutomationRunSummaryChangeEntityIdV1(occurrence.automationId)
                // Clearing history or deleting the Automation can remove this occurrence.
                || (id === occurrence.automationId && event.changeKinds?.includes('automation') === true)
                || isAccountCurrentnessEntityIdV1(id)) === true
        );
        const batchRunChanged = batch !== undefined && event.entityIds?.some(id => {
            if (batch.has(id) && event.changeKinds?.includes('automation') === true) return true;
            if (!id.startsWith('workflow-run:')) return false;
            const impact = event.workflowRunChanges?.get(id);
            if (impact === undefined) return true;
            const automationId = impact.summary?.automationId;
            return automationId != null && batch.has(automationId);
        }) === true;
        const triggerChanged = triggerEntityId !== undefined && (entityIdSet?.has(triggerEntityId) === true
            || (event.workflowRunChanges !== undefined && Array.from(event.workflowRunChanges.values()).some(
                change => change.summary?.triggerId === params.triggerId,
            )));
        if (occurrence && params.runId === undefined && event.entityIds !== undefined && !occurrenceChanged && !triggerChanged) return;
        if (batch && event.entityIds !== undefined && !accessChanged && !occurrenceChanged && !batchRunChanged
            && !event.entityIds.some(isAccountCurrentnessEntityIdV1)) return;
        if (!triggerChanged && !accessChanged && !occurrenceChanged && !batchRunChanged
            && !accountChangeAffectsWorkflowRunList(event, entityIdSet, params.runId, params.source)) return;
        if (!params.isVisibleWindowLoaded()) return;
        if (triggerChanged) {
            params.invalidate({ summaryCurrent: false });
            return;
        }
        const runIds = !accessChanged && event.entityIds !== undefined && event.source !== 'connected'
            ? event.entityIds.flatMap(id => {
                if (!id.startsWith('workflow-run:')) return [];
                const runId = id.slice('workflow-run:'.length);
                if (params.runId !== undefined && params.runId !== runId) return [];
                if (watchedRunIds !== undefined && !watchedRunIds.has(runId)) return [];
                return [runId];
            }) : undefined;
        const impacts = event.workflowRunChanges;
        const exactImpacts = !accessChanged && !occurrenceChanged && impacts && runIds?.length
            ? runIds.map(id => impacts.get(`workflow-run:${id}`)) : [];
        const allKnown = exactImpacts.length > 0 && exactImpacts.every(impact => impact !== undefined);
        params.invalidate({ summaryCurrent: !accessChanged && event.workflowRunsMaterialized === true,
            ...(runIds?.length ? { runIds } : {}),
            ...(changedSources.length ? { sourceArtifactIds: changedSources } : {}),
            ...(allKnown ? {
                summaryTargets: exactImpacts.flatMap(impact => impact?.summary ? [impact.summary] : []),
                ...(exactImpacts.every(impact => impact?.attentionChanged === false) ? { attentionUnchanged: true as const } : {}),
            } : {}),
        });
    }, { reconnect: readNotCurrent ? { readNotCurrent } : 'refresh' });
    const retirement = params.lifetime.onRetire(() => {
        releaseDemand();
        unsubscribe();
    });
    return () => {
        retirement.dispose();
        releaseDemand();
        unsubscribe();
    };
}
