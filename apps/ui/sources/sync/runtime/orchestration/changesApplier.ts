import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import type { AutomationRefreshOptions } from '@/sync/engine/automations/syncAutomations';
import {
    AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID,
    classifyChangeForCheckpoint,
    changeRequiresSavedSecretCatalogRefresh,
    getChangeSessionDraftHint,
    getChangeAuthoringMemoryHint,
    getChangeProjectAccountRowHint,
    getChangeTargetMessageSeq,
    type ChangeCheckpointBlockedReason,
    type PlannedChangeActions,
} from './changesPlanner';
import { runTasksWithLimit } from './runTasksWithLimit';
import { materializeProjectAccountRowPage } from './projectAccountRowPage';
import type { ApiChangeEntry } from '@/sync/api/types/apiTypes';
import { canonicalSessionDraftAddressV2, type SessionDraftAddressV2 } from '@happier-dev/protocol/drafts/sessionDraftsV2';
import { isMachineProjectionChangeKindV1, readAutomationRunSummaryAutomationIdV1, isAutomationTriggerDispositionChangeEntityIdV1, readWorkflowRunChangeHintV1, type WorkflowRunChangeHintV1 } from '@happier-dev/protocol/changes';
import { log } from '@/log';

export type TodoSocketUpdate = Readonly<{
    key: string;
    value: string | null;
    version: number;
}>;

export type PlannedChangesApplyResult =
    | Readonly<{
        status: 'complete';
        safeAdvanceCursor: string | null;
        processedChanges: number;
        blockedChanges: 0;
    }>
    | Readonly<{
        status: 'partial';
        safeAdvanceCursor: string | null;
        blockedCursor: string;
        blockedReason: ChangeCheckpointBlockedReason;
        processedChanges: number;
        blockedChanges: number;
    }>;

export type SessionListInvalidationContext = Readonly<{
    requiredHydrationSessionIds: readonly string[];
    prioritizeSessionIds: readonly string[];
}>;

export async function applyPlannedChangeActions(params: {
    planned: PlannedChangeActions;
    credentials: AuthCredentials;
    isSessionMessagesLoaded: (sessionId: string) => boolean;
    shouldCatchUpSessionMessages?: (sessionId: string) => boolean;
    getSessionMaterializedMaxSeq?: (sessionId: string) => number;
    isSessionMessagesDeferred?: (sessionId: string) => boolean;
    concurrencyLimit?: number;
    shouldContinue?: () => boolean;
    hasAppliedMachineDaemonStatePush?: (machineId: string, cursor: number) => boolean;
    invalidate: {
        settings?: () => Promise<void>;
        profile?: () => Promise<void>;
        machines?: (machineIds?: readonly string[]) => Promise<void>;
        machinePools?: () => Promise<void>;
        /** Refresh exactly the Artifact rows named by this durable Account-change page. */
        artifacts?: (artifactIds: readonly string[]) => Promise<void>;
        friends?: () => Promise<void>;
        feed?: () => Promise<void>;
        automations?: (options?: AutomationRefreshOptions) => Promise<void>;
        sessions?: (context: SessionListInvalidationContext) => Promise<void>;
        /** Refresh exactly these listed rows by id; the list membership is not re-read. */
        sessionRows?: (sessionIds: readonly string[]) => Promise<void>;
        sessionFolderAssignments?: (sessionIds: string[]) => Promise<void>;
        todos?: () => Promise<void>;
        pets?: () => Promise<void>;
        /** Withdraw pre-change material synchronously, then await the owned refresh. */
        savedSecretResources?: () => Promise<void>;
    };
    /** One batched read for the page's Runs; a read per Run multiplies Account traffic by the Run count. */
    refreshWorkflowRuns?: (runIds: readonly string[]) => Promise<boolean | void>;
    retireDeletedSession?: (sessionId: string) => void;
    refreshSessionOrganization?: (plan: Exclude<PlannedChangeActions['sessionOrganization'], { mode: 'none' }>) => Promise<void>;
    applyAuthoritativeSessionOrganizationDeletions?: (
        plan: Exclude<PlannedChangeActions['sessionOrganization'], { mode: 'none' }>,
    ) => void;
    /**
     * Each projection owner filters its own content-free invalidations. The shared
     * Account-change applier hands the canonical page to those owners before
     * checkpointing; this callback creates no second durable cursor.
     */
    publishAccountChanges?: (changes: readonly ApiChangeEntry[], options?: Readonly<{
        workflowRunsMaterialized?: true;
        workflowRunChanges?: ReadonlyMap<string, WorkflowRunChangeHintV1>;
        savedSecretResourcesRefreshStarted?: true;
    }>) => void;
    invalidateMessagesForSession: (sessionId: string) => Promise<void>;
    repairSessionTranscriptRevision?: (repair: PlannedChangeActions['sessionTranscriptRepairs'][number]) => Promise<void>;
    invalidateScmStatusForSession: (sessionId: string) => void;
    applyTodoSocketUpdates: (changes: TodoSocketUpdate[]) => Promise<void>;
    kvBulkGet: (credentials: AuthCredentials, keys: string[]) => Promise<{ values: TodoSocketUpdate[] }>;
    convergePendingForSession?: (sessionId: string) => Promise<void>;
    materializeSessionDraft?: (address: SessionDraftAddressV2, revision: number) => Promise<void>;
    materializeAuthoringMemory?: (key: string) => Promise<void>;
    /** Exact row materialization supplies checkpoint proof for each applied key. */
    materializeProjectAccountRows?: (keys: readonly string[]) => Promise<ReadonlySet<string>>;
}): Promise<PlannedChangesApplyResult> {
    const { planned } = params;
    const retiredResult = (): PlannedChangesApplyResult => ({
        status: 'partial',
        safeAdvanceCursor: null,
        blockedCursor: String(planned.changes[0]?.cursor ?? ''),
        blockedReason: 'partial-materialization',
        processedChanges: 0,
        blockedChanges: planned.changes.length,
    });
    if (params.shouldContinue?.() === false) return retiredResult();

    // Fast-path no-op pages (e.g. caught-up reconnects where changes.length === 0) without
    // allocating Sets, task queues, or concurrency pools.
    if (
        planned.changes.length === 0
        && (planned.workflowRunIdsToRefresh?.length ?? 0) === 0
        && (planned.sessionIdsToCatchUp?.length ?? 0) === 0
        && (planned.sessionRowRefreshIds?.length ?? 0) === 0
        && (planned.sessionTranscriptRepairs?.length ?? 0) === 0
        && (planned.sessionFolderAssignmentSessionIds?.length ?? 0) === 0
        && (planned.sessionOrganization === undefined || planned.sessionOrganization.mode === 'none')
        && (planned.sessionDrafts?.length ?? 0) === 0
        && (planned.authoringMemoryKeys?.length ?? 0) === 0
        && (planned.projectAccountRowKeys?.length ?? 0) === 0
        && (planned.kv === undefined || planned.kv.type === 'none')
        && !planned.invalidate.sessions
        && !planned.invalidate.sessionFolderAssignments
        && !planned.invalidate.machines
        && !planned.invalidate.machinePools
        && !planned.invalidate.artifacts
        && !planned.invalidate.settings
        && !planned.invalidate.profile
        && !planned.invalidate.publicProfile
        && !planned.invalidate.friends
        && !planned.invalidate.feed
        && !planned.invalidate.automations
        && !planned.invalidate.pets
        && !planned.invalidate.accountPlan
        && !planned.invalidate.savedSecretResources
    ) {
        return {
            status: 'complete',
            safeAdvanceCursor: null,
            processedChanges: 0,
            blockedChanges: 0,
        };
    }

    // Settle deleted Sessions before any projection or transcript can enqueue work for them.
    const { deletedSessionIds } = planned;
    const isRetiredSessionChange = (change: ApiChangeEntry) =>
        (change.kind === 'session' || change.kind === 'share') && deletedSessionIds?.has(change.entityId);
    if (deletedSessionIds) {
        if (!params.retireDeletedSession) return retiredResult();
        for (const sessionId of deletedSessionIds) params.retireDeletedSession(sessionId);
    }

    // Fence pre-change material through its canonical loader before publishing
    // the same change. Its awaited task, not the notification, owns this demand.
    let savedSecretResourcesInvalidationFailed = false;
    let savedSecretResourcesRefresh: Promise<void> | undefined;
    if (planned.invalidate.savedSecretResources) {
        try {
            if (!params.invalidate.savedSecretResources) savedSecretResourcesInvalidationFailed = true;
            else savedSecretResourcesRefresh = params.invalidate.savedSecretResources().catch(() => {
                savedSecretResourcesInvalidationFailed = true;
            });
        } catch {
            savedSecretResourcesInvalidationFailed = true;
        }
    }

    // Registering Data's wakeup before any awaited work preserves the
    // subscribe-then-initial-query race contract without giving UI a second
    // AccountChange broker or a collection query engine.
    // Runs have an awaited row materialization below. Notify their windows
    // after publication, so they consume its answer instead of racing it.
    const workflowRunEntities = planned.workflowRunIdsToRefresh.length > 0
        ? new Set(planned.workflowRunIdsToRefresh.map(runId => `workflow-run:${runId}`))
        : null;
    const isWorkflowRunChange = (change: ApiChangeEntry) =>
        workflowRunEntities !== null && change.kind === 'account' && workflowRunEntities.has(change.entityId);
    const workflowRunChanges = workflowRunEntities !== null ? planned.changes.filter(isWorkflowRunChange) : [];
    const projectAccountRowKeys = planned.projectAccountRowKeys && planned.projectAccountRowKeys.length > 0
        ? new Set(planned.projectAccountRowKeys)
        : null;
    const isProjectRowChange = (change: ApiChangeEntry) =>
        projectAccountRowKeys !== null && change.kind === 'account' && projectAccountRowKeys.has(change.entityId);
    const projectRowChanges = projectAccountRowKeys !== null ? planned.changes.filter(isProjectRowChange) : [];
    const earlyChanges = workflowRunChanges.length || projectRowChanges.length
        ? planned.changes.filter(change => !isWorkflowRunChange(change) && !isProjectRowChange(change))
        : planned.changes;
    if (earlyChanges.length > 0) {
        if (savedSecretResourcesRefresh) params.publishAccountChanges?.(earlyChanges, { savedSecretResourcesRefreshStarted: true });
        else params.publishAccountChanges?.(earlyChanges);
    }

    const concurrencyLimit = typeof params.concurrencyLimit === 'number' && params.concurrencyLimit > 0
        ? Math.trunc(params.concurrencyLimit)
        : 2;

    const tasks: Array<() => Promise<void>> = [];
    // Keep the started refresh in the same worker budget as the other tasks.
    const startedSavedSecretResourcesRefresh = savedSecretResourcesRefresh;
    if (startedSavedSecretResourcesRefresh) tasks.push(() => startedSavedSecretResourcesRefresh);
    const completedWorkflowRunIds = new Set<string>();
    const failedWorkflowRunIds = new Set<string>();
    if (planned.workflowRunIdsToRefresh.length > 0) {
        const runIds = [...planned.workflowRunIdsToRefresh];
        tasks.push(async () => {
            try {
                if (!params.refreshWorkflowRuns) throw new Error('workflow_run_refresh_unavailable');
                const materialized = await params.refreshWorkflowRuns(runIds);
                for (const runId of runIds) completedWorkflowRunIds.add(runId);
                if (params.shouldContinue?.() !== false && workflowRunChanges.length > 0) {
                    const impacts = new Map<string, WorkflowRunChangeHintV1>();
                    const afterCursor = planned.afterCursor;
                    if (afterCursor !== undefined) for (const change of workflowRunChanges) {
                        const impact = readWorkflowRunChangeHintV1(change.hint);
                        // A replaced row may have affected either projection. Narrow
                        // only when the existing Account checkpoint covered that write.
                        if (impact && (impact.previousCursor === null
                            || (impact.previousCursor < change.cursor && impact.previousCursor <= afterCursor))) {
                            impacts.set(change.entityId, impact);
                        }
                    }
                    params.publishAccountChanges?.(workflowRunChanges, {
                        ...(materialized !== false ? { workflowRunsMaterialized: true as const } : {}),
                        ...(impacts.size > 0 ? { workflowRunChanges: impacts } : {}),
                    });
                }
            } catch {
                for (const runId of runIds) failedWorkflowRunIds.add(runId);
            }
        });
    }
    const completedMessageCatchUpSessionIds = new Set<string>();
    const failedMessageCatchUpSessionIds = new Set<string>();
    const completedTranscriptRepairSessionIds = new Set<string>();
    const failedTranscriptRepairSessionIds = new Set<string>();
    const completedPendingSessionIds = new Set<string>();
    const failedPendingSessionIds = new Set<string>();
    const completedSessionDraftAddresses = new Set<string>();
    const failedSessionDraftAddresses = new Set<string>();
    const completedAuthoringMemoryKeys = new Set<string>();
    let completedProjectAccountRowKeys: ReadonlySet<string> = new Set();
    const listHydrationSessionIds = Array.from(new Set(
        planned.sessionIdsToCatchUp
            .map((sessionId) => String(sessionId ?? '').trim())
            .filter(Boolean),
    ));
    const loadedSessionIds = planned.sessionIdsToCatchUp.filter((sessionId) =>
        params.isSessionMessagesLoaded(sessionId),
    );
    const loadedCatchUpSessionIds = loadedSessionIds.filter((sessionId) =>
        params.shouldCatchUpSessionMessages?.(sessionId) !== false,
    );
    const loadedCatchUpSessionIdSet = new Set(loadedCatchUpSessionIds);
    const transcriptRepairBySessionId = new Map(
        planned.sessionTranscriptRepairs.map((repair) => [repair.sessionId, repair] as const),
    );

    let sessionsInvalidationFailed = false;
    let machinePoolsInvalidationFailed = false;
    let sessionFolderAssignmentsInvalidationFailed = false;
    let sessionOrganizationRefreshFailed = false;
    let petsInvalidationFailed = false;
    let sessionsInvalidationDone: Promise<boolean> | null = null;
    let resolveSessionsInvalidationDone: ((succeeded: boolean) => void) | null = null;
    const sessionRowRefreshIds = planned.invalidate.sessions ? [] : planned.sessionRowRefreshIds;
    if (planned.invalidate.sessions || sessionRowRefreshIds.length > 0) {
        sessionsInvalidationDone = new Promise<boolean>((resolve) => {
            resolveSessionsInvalidationDone = resolve;
        });
    }

    if (planned.invalidate.settings) tasks.push(() => params.invalidate.settings?.() ?? Promise.resolve());
    if (planned.invalidate.profile) tasks.push(() => params.invalidate.profile?.() ?? Promise.resolve());
    if (planned.invalidate.machines) {
        const machineIds = new Set<string>();
        let previousCursor = planned.afterCursor;
        let contiguous = previousCursor !== undefined;
        let hasNamedMachineChange = false;
        for (const change of planned.changes) {
            // The feed coalesces by entity. A gap can hide an earlier Machine
            // mutation that the latest daemon-state push did not carry.
            contiguous = contiguous && previousCursor !== undefined && change.cursor === previousCursor + 1;
            previousCursor = change.cursor;
            if (!isMachineProjectionChangeKindV1(change.kind) || !change.entityId) continue;
            hasNamedMachineChange = true;
            if (!(contiguous && change.kind === 'machine'
                && params.hasAppliedMachineDaemonStatePush?.(change.entityId, change.cursor))) {
                machineIds.add(change.entityId);
            }
        }
        if (!hasNamedMachineChange || machineIds.size > 0) {
            tasks.push(() => params.invalidate.machines?.(hasNamedMachineChange ? [...machineIds] : undefined) ?? Promise.resolve());
        }
    }
    if (planned.invalidate.machinePools) {
        tasks.push(async () => {
            try {
                if (!params.invalidate.machinePools) {
                    machinePoolsInvalidationFailed = true;
                    return;
                }
                await params.invalidate.machinePools();
            } catch {
                machinePoolsInvalidationFailed = true;
            }
        });
    }
    if (planned.invalidate.artifacts) {
        const artifactIds = Array.from(new Set(planned.changes
            .filter(change => change.kind === 'artifact')
            .map(change => change.entityId)
            .filter(Boolean))).sort();
        tasks.push(() => params.invalidate.artifacts?.(artifactIds) ?? Promise.resolve());
    }
    if (planned.invalidate.friends) {
        tasks.push(() => params.invalidate.friends?.() ?? Promise.resolve());
    }
    if (planned.invalidate.feed) tasks.push(() => params.invalidate.feed?.() ?? Promise.resolve());
    if (planned.invalidate.automations) {
        const automationChanges = planned.changes.filter(change =>
            change.kind === 'automation' && !isAutomationTriggerDispositionChangeEntityIdV1(change.entityId));
        // The canonical status writer names this sentinel and never writes Runs.
        // Run-summary rows update only the named Automation Run windows and never alter definitions.
        // Unknown, mixed and ordinary Automation ids retain the full recovery read.
        const summariesOnly = automationChanges.length > 0
            && automationChanges.every(change => change.entityId === AUTOMATION_SOURCE_STATUS_CHANGE_ENTITY_ID);
        const runSummaryAutomationIds = !summariesOnly && automationChanges.length > 0
            ? (() => {
                const ids = new Set<string>();
                for (const change of automationChanges) {
                    const automationId = readAutomationRunSummaryAutomationIdV1(change.entityId);
                    if (automationId === null) return null;
                    ids.add(automationId);
                }
                return [...ids].sort();
            })()
            : null;
        const maxCursor = automationChanges.reduce((max, change) => Math.max(max, change.cursor), 0);
        const options: AutomationRefreshOptions | undefined = summariesOnly || runSummaryAutomationIds || maxCursor > 0
            ? {
                ...(summariesOnly ? { summariesOnly: true as const } : {}),
                ...(runSummaryAutomationIds
                    ? {
                        runsOnly: true as const,
                        ...(runSummaryAutomationIds.length === 1
                            ? { automationId: runSummaryAutomationIds[0]! }
                            : { automationIds: runSummaryAutomationIds }),
                    }
                    : {}),
                ...(maxCursor > 0 ? { maxCursor } : {}),
            }
            : undefined;
        tasks.push(() => params.invalidate.automations?.(options) ?? Promise.resolve());
    }
    if (planned.invalidate.pets) {
        tasks.push(async () => {
            try {
                if (!params.invalidate.pets) {
                    petsInvalidationFailed = true;
                    return;
                }
                await params.invalidate.pets();
            } catch {
                petsInvalidationFailed = true;
            }
        });
    }
    if (planned.invalidate.sessions) {
        tasks.push(async () => {
            try {
                await params.invalidate.sessions?.({
                    requiredHydrationSessionIds: listHydrationSessionIds,
                    prioritizeSessionIds: listHydrationSessionIds,
                });
                resolveSessionsInvalidationDone?.(true);
            } catch {
                sessionsInvalidationFailed = true;
                resolveSessionsInvalidationDone?.(false);
            }
        });
    }
    if (sessionRowRefreshIds.length > 0) {
        tasks.push(async () => {
            try {
                // No row owner means these rows cannot be proven current: hold the cursor.
                if (!params.invalidate.sessionRows) throw new Error('Session row refresh owner unavailable');
                await params.invalidate.sessionRows(sessionRowRefreshIds);
                resolveSessionsInvalidationDone?.(true);
            } catch {
                sessionsInvalidationFailed = true;
                resolveSessionsInvalidationDone?.(false);
            }
        });
    }
    if (planned.invalidate.sessionFolderAssignments) {
        tasks.push(async () => {
            try {
                if (!params.invalidate.sessionFolderAssignments) {
                    sessionFolderAssignmentsInvalidationFailed = true;
                    return;
                }
                await params.invalidate.sessionFolderAssignments(planned.sessionFolderAssignmentSessionIds);
            } catch {
                sessionFolderAssignmentsInvalidationFailed = true;
            }
        });
    }
    const sessionOrganizationPlan = planned.sessionOrganization?.mode === 'snapshot'
        ? planned.sessionOrganization
        : null;
    if (sessionOrganizationPlan) {
        tasks.push(async () => {
            try {
                if (!params.refreshSessionOrganization) {
                    sessionOrganizationRefreshFailed = true;
                    return;
                }
                await params.refreshSessionOrganization(sessionOrganizationPlan);
                if (params.shouldContinue?.() === false) return;
                params.applyAuthoritativeSessionOrganizationDeletions?.(sessionOrganizationPlan);
            } catch {
                sessionOrganizationRefreshFailed = true;
            }
        });
    }

    for (const sessionId of loadedSessionIds) {
        const shouldCatchUpMessages = loadedCatchUpSessionIdSet.has(sessionId);
        const repair = transcriptRepairBySessionId.get(sessionId);
        if (!shouldCatchUpMessages && !repair) {
            params.invalidateScmStatusForSession(sessionId);
            continue;
        }
        tasks.push(async () => {
            if (sessionsInvalidationDone) {
                const sessionsInvalidated = await sessionsInvalidationDone;
                if (!sessionsInvalidated) {
                    if (shouldCatchUpMessages) {
                        failedMessageCatchUpSessionIds.add(sessionId);
                    }
                    if (repair) {
                        failedTranscriptRepairSessionIds.add(sessionId);
                    }
                    return;
                }
            }

            if (params.shouldContinue?.() === false) return;
            if (shouldCatchUpMessages) {
                try {
                    await params.invalidateMessagesForSession(sessionId);
                    completedMessageCatchUpSessionIds.add(sessionId);
                } catch {
                    failedMessageCatchUpSessionIds.add(sessionId);
                    return;
                }
            }

            if (repair) {
                if (params.shouldContinue?.() === false) return;
                try {
                    if (!params.repairSessionTranscriptRevision) {
                        failedTranscriptRepairSessionIds.add(sessionId);
                        return;
                    }
                    await params.repairSessionTranscriptRevision(repair);
                    completedTranscriptRepairSessionIds.add(sessionId);
                } catch {
                    failedTranscriptRepairSessionIds.add(sessionId);
                }
            }
        });
        params.invalidateScmStatusForSession(sessionId);
    }

    const pendingSessionIds = new Set<string>();
    for (const change of planned.changes) {
        if (isRetiredSessionChange(change)) continue;
        const classification = classifyChangeForCheckpoint(change, {
            isSessionMessagesLoaded: params.isSessionMessagesLoaded,
        });
        if (classification.materializationProof === 'pending-queue-convergence') {
            pendingSessionIds.add(classification.entityId);
        }
    }

    for (const sessionId of pendingSessionIds) {
        tasks.push(async () => {
            try {
                if (!params.convergePendingForSession) {
                    failedPendingSessionIds.add(sessionId);
                    return;
                }
                await params.convergePendingForSession(sessionId);
                completedPendingSessionIds.add(sessionId);
            } catch {
                failedPendingSessionIds.add(sessionId);
            }
        });
    }

    for (const { address, revision } of planned.sessionDrafts ?? []) {
        tasks.push(async () => {
            const key = canonicalSessionDraftAddressV2(address);
            try {
                if (!params.materializeSessionDraft) {
                    failedSessionDraftAddresses.add(key);
                    return;
                }
                await params.materializeSessionDraft(address, revision);
                completedSessionDraftAddresses.add(key);
            } catch (error) {
                failedSessionDraftAddresses.add(key);
                log.log(`[sync-changes] Session draft materialization failed; the durable cursor stops here reason=${errorName(error)}`);
            }
        });
    }

    for (const key of planned.authoringMemoryKeys ?? []) {
        tasks.push(async () => {
            try {
                if (!params.materializeAuthoringMemory) return;
                await params.materializeAuthoringMemory(key);
                completedAuthoringMemoryKeys.add(key);
            } catch (error) {
                // This row remains unmaterialized and the durable cursor stops below.
                log.log(`[sync-changes] Durable authoring memory materialization failed; the durable cursor stops here reason=${errorName(error)}`);
            }
        });
    }

    if (projectRowChanges.length > 0) {
        tasks.push(async () => {
            completedProjectAccountRowKeys = await materializeProjectAccountRowPage(
                projectAccountRowKeys ? [...projectAccountRowKeys] : [], params.materializeProjectAccountRows,
            );
            // Follow previews read the Project projection from the store.
            // Publish only the rows this pass applied, after they are visible.
            if (params.shouldContinue?.() === false || completedProjectAccountRowKeys.size === 0) return;
            params.publishAccountChanges?.(projectRowChanges.filter(change => completedProjectAccountRowKeys.has(change.entityId)));
        });
    }

    if (planned.kv.type === 'refresh-feature' && planned.kv.feature === 'todos') {
        tasks.push(() => params.invalidate.todos?.() ?? Promise.resolve());
    }

    if (planned.kv.type === 'bulk-keys' && planned.kv.feature === 'todos') {
        const keys = planned.kv.keys;
        tasks.push(async () => {
            const todoKeys = keys.filter((key: string) => key.startsWith('todo.'));
            if (todoKeys.length === 0) {
                return;
            }

            try {
                const bulk = await params.kvBulkGet(params.credentials, todoKeys);
                if (params.shouldContinue?.() === false) return;
                if (bulk.values.length !== todoKeys.length) {
                    await (params.invalidate.todos?.() ?? Promise.resolve());
                    return;
                }
                await params.applyTodoSocketUpdates(bulk.values.map((value): TodoSocketUpdate => ({ key: value.key, value: value.value, version: value.version })));
            } catch {
                if (params.shouldContinue?.() === false) return;
                await (params.invalidate.todos?.() ?? Promise.resolve());
            }
        });
    }

    // Retire queued actions, but drain started work before releasing the resume slot.
    await runTasksWithLimit(tasks.map(task => async () => {
        if (params.shouldContinue?.() === false) return;
        try {
            await task();
        } catch (error) {
            if (params.shouldContinue?.() !== false) throw error;
        }
    }), concurrencyLimit);
    if (params.shouldContinue?.() === false) return retiredResult();

    let safeAdvanceCursor: string | null = null;
    let processedChanges = 0;

    for (const change of planned.changes) {
        if (isRetiredSessionChange(change)) {
            safeAdvanceCursor = String(change.cursor);
            processedChanges += 1;
            continue;
        }
        const classification = classifyChangeForCheckpoint(change, {
            isSessionMessagesLoaded: params.isSessionMessagesLoaded,
        });

        if (classification.decision === 'unsupported') {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: classification.blockedReason ?? 'unsupported-kind',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (classification.materializationProof === 'project-account-rows') {
            if (!getChangeProjectAccountRowHint(change) || !completedProjectAccountRowKeys.has(change.entityId)) {
                return { status: 'partial', safeAdvanceCursor, blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization', processedChanges,
                    blockedChanges: planned.changes.length - processedChanges };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }

        if (classification.materializationProof === 'authoring-memory') {
            const hint = getChangeAuthoringMemoryHint(change);
            if (!hint || !completedAuthoringMemoryKeys.has(hint.key)) {
                return { status: 'partial', safeAdvanceCursor, blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization', processedChanges,
                    blockedChanges: planned.changes.length - processedChanges };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }

        if (classification.materializationProof === 'workflow-run') {
            const runId = classification.entityId.startsWith('workflow-run:')
                ? classification.entityId.slice('workflow-run:'.length)
                : '';
            if (!runId || !completedWorkflowRunIds.has(runId) || failedWorkflowRunIds.has(runId)) {
                return {
                    status: 'partial',
                    safeAdvanceCursor,
                    blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization',
                    processedChanges,
                    blockedChanges: planned.changes.length - processedChanges,
                };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }


        if (classification.materializationProof === 'session-draft') {
            const hint = getChangeSessionDraftHint(change);
            const key = hint ? canonicalSessionDraftAddressV2(hint.address) : '';
            if (!key || !completedSessionDraftAddresses.has(key) || failedSessionDraftAddresses.has(key)) {
                return {
                    status: 'partial',
                    safeAdvanceCursor,
                    blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization',
                    processedChanges,
                    blockedChanges: planned.changes.length - processedChanges,
                };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }

        if (
            sessionsInvalidationFailed
            && (classification.kind === 'session' || classification.kind === 'share' || classification.materializationProof === 'sessions')
        ) {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: 'partial-materialization',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (petsInvalidationFailed && classification.kind === 'pet') {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: 'partial-materialization',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (savedSecretResourcesInvalidationFailed && changeRequiresSavedSecretCatalogRefresh(change)) {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: 'partial-materialization',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (machinePoolsInvalidationFailed && classification.kind === 'machinePool') {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: 'partial-materialization',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (classification.materializationProof === 'session-folder-assignment-refresh') {
            if (sessionFolderAssignmentsInvalidationFailed) {
                return {
                    status: 'partial',
                    safeAdvanceCursor,
                    blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization',
                    processedChanges,
                    blockedChanges: planned.changes.length - processedChanges,
                };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }

        if (classification.materializationProof === 'session-organization') {
            if (sessionOrganizationRefreshFailed) {
                return {
                    status: 'partial',
                    safeAdvanceCursor,
                    blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization',
                    processedChanges,
                    blockedChanges: planned.changes.length - processedChanges,
                };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }

        if (classification.materializationProof === 'pending-queue-convergence') {
            if (!completedPendingSessionIds.has(classification.entityId) || failedPendingSessionIds.has(classification.entityId)) {
                return {
                    status: 'partial',
                    safeAdvanceCursor,
                    blockedCursor: classification.cursor,
                    blockedReason: 'pending-not-converged',
                    processedChanges,
                    blockedChanges: planned.changes.length - processedChanges,
                };
            }
            safeAdvanceCursor = classification.cursor;
            processedChanges += 1;
            continue;
        }

        if (
            (classification.kind === 'session' || classification.kind === 'share')
            && loadedCatchUpSessionIdSet.has(classification.entityId)
            && (!completedMessageCatchUpSessionIds.has(classification.entityId) || failedMessageCatchUpSessionIds.has(classification.entityId))
        ) {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: 'partial-materialization',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (
            transcriptRepairBySessionId.has(classification.entityId)
            && (classification.kind === 'session' || classification.kind === 'share')
            && params.isSessionMessagesLoaded(classification.entityId)
            && (
                !completedTranscriptRepairSessionIds.has(classification.entityId)
                || failedTranscriptRepairSessionIds.has(classification.entityId)
            )
        ) {
            return {
                status: 'partial',
                safeAdvanceCursor,
                blockedCursor: classification.cursor,
                blockedReason: 'partial-materialization',
                processedChanges,
                blockedChanges: planned.changes.length - processedChanges,
            };
        }

        if (
            (classification.kind === 'session' || classification.kind === 'share')
            && loadedCatchUpSessionIdSet.has(classification.entityId)
        ) {
            const targetSeq = getChangeTargetMessageSeq(change);
            const materializedSeq = params.getSessionMaterializedMaxSeq?.(classification.entityId) ?? null;
            if (
                targetSeq !== null
                && (materializedSeq === null || materializedSeq < targetSeq)
                && params.isSessionMessagesDeferred?.(classification.entityId) !== true
            ) {
                return {
                    status: 'partial',
                    safeAdvanceCursor,
                    blockedCursor: classification.cursor,
                    blockedReason: 'partial-materialization',
                    processedChanges,
                    blockedChanges: planned.changes.length - processedChanges,
                };
            }
        }

        safeAdvanceCursor = classification.cursor;
        processedChanges += 1;
    }

    return {
        status: 'complete',
        safeAdvanceCursor,
        processedChanges,
        blockedChanges: 0,
    };
}

/** Names the failure class only; row keys and content stay out of the log. */
function errorName(error: unknown): string {
    return error instanceof Error ? error.name : typeof error;
}
