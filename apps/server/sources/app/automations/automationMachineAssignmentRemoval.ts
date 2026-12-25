import { isDeepStrictEqual } from "node:util";
import type { WorkflowRunMachineEndCodeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { afterTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import {
    assertAccountChangePublicationAudienceInTx,
    beforeAccountChangePublication,
    markAccountProjectionChanges,
    type AccountChangePublication,
} from "@/app/changes/markAccountChanged";

import {
    emitAutomationAssignmentMutationAfterTx,
} from "./automationCrudService";
import { incrementAutomationEventCatalogRevisionsTx } from "./automationEnabledTransition";
import { acquireAccountSessionOwnerMetadataFencesInTx } from "@/app/encryption/accountSessionOwnerMetadataFence";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { getWorkflowPublicationAudienceInTx, type WorkflowPublicationScope, type WorkflowPublicationAudience } from "@/app/workflows/workflowPublicationAudience";
import {
    deriveAccountEncryptionCurrentnessFromRow,
    type AccountEncryptionInconsistencyReason,
} from "@/app/encryption/accountContentKeyAdmission";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { readManagedWakeControllerPublicationAccountIdsInTx } from "@/app/machines/managed/managedWakeAvailability";
import { cancelWorkflowRunTx, WorkflowRunServiceError } from "@/app/workflows/workflowRunService";
import { publishQueuedAutomationRuleMachineWakesInTx } from "@/app/workflows/workflowRunMachineRouting";
import { resolveArtifactAudiencesInTx } from "@/app/artifacts/artifactAccessService";
import { isHomeMonitorTrigger } from "@/app/workers/homeMonitorStorage";
import { publishHomeMonitorWake } from "@/app/workers/homeMonitorWake";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import type { WorkflowLifecyclePoolSelections } from './automationRunLifecycleAdmission';
import { AUTOMATION_RUN_CANCELLED_AFTER_DISPATCH_PERMITTED_CAUSE_V1 } from "@happier-dev/protocol/plugins/events/hostReferencesV1";
import {
    projectAutomationActionIndexRows,
    readAutomationActionWorkflowRevisionsInTx,
    type AutomationActionIndexDefinition,
} from "./automationActionIndex";
import {
    emitAutomationRunTransition,
    emitAutomationUpsert,
    markAutomationRunSummariesChangedBatchTx,
} from "./automationChangePublisher";
import { automationListItemSelect, automationRunItemSelect } from "./automationPersistenceSelect";
import { projectAutomationPullRequestWatches } from "./automationPullRequestWatch";
import { isAutomationCauseRow, projectAutomationOriginRun } from "./automationRunCauseCodec";
import { occupiesAutomationRuleSlot } from "./automationRunClaimEligibility";
import { advanceAutomationScheduleCursorsAfterTerminalRunsTx } from "./automationRunQueueService";
import { markSharedWorkflowTriggerSummariesChangedInTx } from "./automationSharedWorkflowSummaries";
import {
    AUTOMATION_RUN_TERMINAL_STATES,
    projectAutomationRunState,
    type AutomationListItem,
    type AutomationRunItem,
} from "./automationTypes";
import { settleAutomationReplyHandoffsForRevokedMachineBatchTx } from "./automationReplyHandoffService";
import {
    getSessionReviewProjectionIdForRun,
    invalidateSessionReviewProjectionForRunInTx,
} from "./sessionReviewProjectionInvalidation";

export type AutomationMachineAssignmentRemovalResult = Readonly<{
    /** Live definitions whose ordinary assignment was removed or derived controller became unavailable. */
    affectedAutomationIds: readonly string[];
    /** Enabled definitions that lost their last eligible assignment and were atomically disabled. */
    disabledAutomationIds: readonly string[];
}>;

export type AutomationMachineAssignmentRemovalParams = Readonly<{
    tx: Tx;
    accountId: string;
    machineId: string;
    /**
     * The canonical machine owner mutation that makes `machineId`
     * permanently unavailable. It runs under this composition's Account
     * fence and before any definition or Run mutation.
     */
    markMachineUnavailableTx: (tx: Tx) => Promise<void>;
    accountFenceIntent?: "exclusive";
    /** Computers chosen before this transaction for Workflows that start when a stranded Run ends. */
    lifecyclePoolSelections?: WorkflowLifecyclePoolSelections;
}>;

async function machineAssignmentRemovalPublicationScope(tx: Tx,
    params: Readonly<{ accountId: string; machineId: string }>,
): Promise<Readonly<{ scope: WorkflowPublicationScope; contentAccountIds: readonly string[] }>> {
    // Exact assigned definitions and open Runs determine their real content-fence owners.
    const definitions = await tx.automation.findMany({ where: { assignments: { some: { machineId: params.machineId } } },
        select: { id: true, accountId: true } });
    const runs = await tx.automationRun.findMany({ where: { assignments: { some: { machineId: params.machineId } },
        state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } }, select: { id: true, accountId: true } });
    const additionalAccountIds = await readManagedWakeControllerPublicationAccountIdsInTx(tx, [params.machineId]);
    const contentAccountIds = [...new Set([params.accountId, ...definitions.map(row => row.accountId), ...runs.map(row => row.accountId)])].sort();
    return { contentAccountIds, scope: { accountId: params.accountId, additionalAccountIds,
        automationIds: definitions.map(row => row.id), runIds: runs.map(row => row.id),
        machineTargets: contentAccountIds.map(accountId => ({ accountId, machineId: params.machineId })),
        // Permanent machine revocation settles stranded Runs with `cause: "permanent_target_loss"`,
        // which never retires legacy pending-input target Sessions.
        includeLegacyPendingInputSessions: false,
    } };
}

/** Enclosing deletion admits the same definition/stranded-Run effects as revocation. */
export async function readAutomationMachineAssignmentRemovalPublicationAudienceInTx(
    tx: Tx, params: Readonly<{ accountId: string; machineId: string }>,
): Promise<WorkflowPublicationAudience> {
    return getWorkflowPublicationAudienceInTx(tx, (await machineAssignmentRemovalPublicationScope(tx, params)).scope);
}

/** Batched sibling for multi-Machine revocations (e.g. App Machine teardown): 1 query per table instead of N. */
export async function readAutomationMachinesAssignmentRemovalPublicationAudienceInTx(
    tx: Tx, machines: readonly Readonly<{ accountId: string; machineId: string }>[],
): Promise<WorkflowPublicationAudience> {
    if (machines.length === 0) return { accountIds: [], sessionIds: [] };
    if (machines.length === 1) return readAutomationMachineAssignmentRemovalPublicationAudienceInTx(tx, machines[0]!);
    const machineIds = [...new Set(machines.map(machine => machine.machineId))];
    const definitions: Array<{ id: string; accountId: string; assignments: Array<{ machineId: string }> }> = [];
    const runs: Array<{ id: string; accountId: string; assignments: Array<{ machineId: string }> }> = [];
    // `idList` appears in both the outer `assignments.some` filter and the nested `assignments` select.
    for (const ids of automationPortableQueryChunks({ values: machineIds, bindingsPerValue: 2, fixedBindings: AUTOMATION_RUN_TERMINAL_STATES.length + 2 })) {
        const idList = [...ids];
        const chunkDefs = await tx.automation.findMany({
            where: { assignments: { some: { machineId: { in: idList } } } },
            select: { id: true, accountId: true, assignments: { where: { machineId: { in: idList } }, select: { machineId: true } } },
        });
        const chunkRuns = await tx.automationRun.findMany({
            where: { assignments: { some: { machineId: { in: idList } } }, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
            select: { id: true, accountId: true, assignments: { where: { machineId: { in: idList } }, select: { machineId: true } } },
        });
        definitions.push(...chunkDefs);
        runs.push(...chunkRuns);
    }
    const additionalAccountIds = await readManagedWakeControllerPublicationAccountIdsInTx(tx, machineIds);
    const machineTargets: Array<{ accountId: string; machineId: string }> = [];
    const seenTargets = new Set<string>();
    const addTarget = (accountId: string, machineId: string) => {
        const key = `${accountId}\0${machineId}`;
        if (seenTargets.has(key)) return;
        seenTargets.add(key);
        machineTargets.push({ accountId, machineId });
    };
    for (const machine of machines) addTarget(machine.accountId, machine.machineId);
    for (const row of definitions) {
        for (const assignment of row.assignments) addTarget(row.accountId, assignment.machineId);
    }
    for (const row of runs) {
        for (const assignment of row.assignments) addTarget(row.accountId, assignment.machineId);
    }
    const allAdditionalAccountIds = [...new Set([...machines.map(machine => machine.accountId), ...additionalAccountIds])];
    return getWorkflowPublicationAudienceInTx(tx, {
        accountId: machines[0]!.accountId,
        additionalAccountIds: allAdditionalAccountIds,
        automationIds: [...new Set(definitions.map(row => row.id))],
        runIds: [...new Set(runs.map(row => row.id))],
        machineTargets,
        includeLegacyPendingInputSessions: false,
    });
}

/**
 * The Account encryption transition fence refused this mutation. The approved
 * stranded-Run settlement is not optional, so the composition fails the whole
 * caller mutation closed instead of committing the structural removal while
 * silently skipping settlement (no sweeper or retry owner would ever finish
 * it). The caller's transaction rolls back, including the durable machine
 * revocation marking, and may retry once the Account is consistent.
 */
export class AutomationMachineAssignmentRemovalFenceUnavailableError extends Error {
    readonly statusCode = 409;
    readonly reason: "account_not_found" | AccountEncryptionInconsistencyReason;

    constructor(reason: "account_not_found" | AccountEncryptionInconsistencyReason) {
        super("automation_machine_assignment_removal_account_fence_unavailable");
        this.name = "AutomationMachineAssignmentRemovalFenceUnavailableError";
        this.reason = reason;
    }
}

async function loadLiveAutomationsByIdTx(tx: Tx, automationIds: readonly string[]) {
    const byId = new Map<string, Awaited<ReturnType<typeof tx.automation.findMany<{ select: typeof automationListItemSelect }>>>[number]>();
    for (const ids of automationPortableQueryChunks({ values: automationIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.automation.findMany({
            where: { id: { in: [...ids] }, deletedAt: null },
            select: automationListItemSelect,
        });
        for (const row of rows) byId.set(row.id, row);
    }
    return byId;
}

/**
 * The one Automation-owned machine-assignment removal composition. The
 * canonical machine revoke writer calls it inside its own transaction and
 * supplies its machine mutation to this owner. Reversible replacement does not
 * call this composition: it preserves definitions and Runs. Nothing else may
 * remove definition assignments for a permanently revoked machine. This owner
 * acquires the Account fence first, then invokes that mutation, then removes
 * definition assignments and settles stranded Runs.
 *
 * Removing a machine's definition assignments must keep every persisted
 * definition inside the assignment-liveness invariant the definition writers
 * enforce ("an enabled Automation requires at least one enabled execution
 * assignment"). Per affected Automation, in the caller's transaction:
 *
 * 1. remove ordinary AutomationAssignment rows; Environment-derived placement
 *    stays explicit until controller.set moves it, while its definition pauses. Frozen
 *    AutomationRunAssignment snapshots are never touched, rewritten, or
 *    transferred to another machine;
 * 2. when the enabled Automation has no remaining eligible enabled assignment, disable
 *    it atomically (exact `enabled: true` CAS), clear its schedule cursors,
 *    and advance the Event source-definition catalog revision when an enabled
 *    Event definition left the visible projection, so watchers re-adopt
 *    through their canonical read;
 * 3. mark the Account/Automation change and publish the definition upsert plus
 *    assignment-updated wakes only after commit through the canonical
 *    mutation publication seam.
 *
 * On this explicit durable machine-revoke flow only, a
 * nonterminal Run whose complete immutable AutomationRunAssignment snapshot
 * has no assignment to a machine that remains available
 * settles through the one canonical cancellation transition: queued/claimed
 * Runs cancel, running Runs settle outcome-uncertain. Any frozen eligible
 * assignment leaves its Run untouched, and temporary offline/socket absence
 * is not eligibility loss. The supplied durable writer runs under the fence
 * before settlement; an unmarked machine stays eligible and settles nothing.
 * The settlement is independent of the
 * definition-assignment removal above: it also settles Runs whose frozen
 * snapshot still names the machine after its definition assignments were
 * already removed or changed.
 *
 * The whole mutation fences each affected definition/Run Account before the
 * Machine write. When any fence is unavailable, the composition throws
 * `AutomationMachineAssignmentRemovalFenceUnavailableError` before any write,
 * so the caller's transaction rolls back atomically instead of committing a
 * half-transition that would permanently strand the settlement.
 */
export async function removeAutomationMachineAssignmentsTx(
    params: AutomationMachineAssignmentRemovalParams,
): Promise<AutomationMachineAssignmentRemovalResult> {
    const census = await machineAssignmentRemovalPublicationScope(params.tx, params);
    const publicationScope = census.scope;
    await acquireWorkflowPublicationLocksInTx(params.tx, publicationScope, { intent: params.accountFenceIntent });
    const admitted = await getWorkflowPublicationAudienceInTx(params.tx, publicationScope);
    const admittedRunIds = new Set(admitted.runIds);
    beforeAccountChangePublication(params.tx, admitted.accountIds, async tx => {
        // A definition or Run may commit while this withdrawal's Machine write
        // is uncommitted. Publication orders their shared Account, so replay rather
        // than miss assignments or stranded Runs enumerated before that commit.
        const remainingAssignments = await tx.automationAssignment.count({ where: { machineId: params.machineId, automation: { OR: [
            { deploymentEnvironmentId: null }, { deploymentEnvironmentId: { not: null }, enabled: true, deletedAt: null },
        ] } } });
        const current = await getWorkflowPublicationAudienceInTx(tx, (await machineAssignmentRemovalPublicationScope(tx, params)).scope);
        assertAccountChangePublicationAudienceInTx(tx, current.accountIds);
        if (remainingAssignments > 0 || current.runIds.some(runId => !admittedRunIds.has(runId))) {
            throw new TransactionReplayRequiredError("automation-assignment-admission-changed");
        }
    });
    // The Account-first fence orders this composition with every other
    // Account-fenced Automation writer before any of its writes. It is taken
    // unconditionally — including when no current definition assignment
    // remains — because stranded-Run settlement below is independent of
    // definition-assignment presence and is not optional.
    const accountModes = await acquireAccountEncryptionModesBatchInTx(params.tx, census.contentAccountIds);

    // The canonical machine writer is deliberately invoked here rather than
    // by the caller before this composition. That preserves the required lock
    // order (Account fence -> permanent machine mutation -> Automation
    // removal/settlement) through one fence owner. Any later failure rejects
    // the caller's enclosing transaction and rolls this mutation back too.
    await params.markMachineUnavailableTx(params.tx);

    const removedRows = await params.tx.automationAssignment.findMany({
        where: { machineId: params.machineId },
        select: {
            automationId: true,
            machineId: true,
            enabled: true,
            priority: true,
            updatedAt: true,
            automation: { select: { accountId: true, deploymentEnvironmentId: true } },
        },
    });

    const removedRowsByAutomationId = new Map<string, typeof removedRows>();
    for (const row of removedRows) {
        const group = removedRowsByAutomationId.get(row.automationId);
        if (group) group.push(row);
        else removedRowsByAutomationId.set(row.automationId, [row]);
    }

    if (removedRows.length > 0) {
        await params.tx.automationAssignment.deleteMany({
            where: { machineId: params.machineId, automation: { deploymentEnvironmentId: null } },
        });
    }

    const affectedAutomationIds: string[] = [];
    const disabledAutomationIds: string[] = [];
    const now = new Date();
    const rawAutomationsById = await loadLiveAutomationsByIdTx(params.tx, [...removedRowsByAutomationId.keys()]);
    type AutomationListItemRow = typeof rawAutomationsById extends Map<string, infer TRow> ? TRow : never;
    const projectRow = (row: AutomationListItemRow) => projectAutomationPullRequestWatches(row);

    type LiveAffectedAutomation = Readonly<{
        automationId: string;
        accountId: string;
        removed: typeof removedRows;
        raw: AutomationListItemRow;
        previous: ReturnType<typeof projectRow>;
        needsDisable: boolean;
    }>;
    const liveAffected: LiveAffectedAutomation[] = [];
    for (const [automationId, removed] of removedRowsByAutomationId) {
        const automationAccountId = removed[0]?.automation.accountId;
        if (!automationAccountId) throw new Error('Machine assignment group has no Automation Account');
        const raw = rawAutomationsById.get(automationId);
        // A soft-deleted Automation has no live definition to keep valid; its
        // delete owner already removed assignments and disabled its triggers.
        if (!raw || raw.accountId !== automationAccountId) continue;
        const previous = projectRow(raw);
        affectedAutomationIds.push(automationId);
        const hasRemainingEnabledAssignment = previous.assignments.some(
            (assignment) => assignment.enabled && assignment.machineId !== params.machineId,
        );
        liveAffected.push({
            automationId,
            accountId: automationAccountId,
            removed,
            raw,
            previous,
            needsDisable: previous.enabled && !hasRemainingEnabledAssignment,
        });
    }

    const disableCandidates = liveAffected.filter((item) => item.needsDisable);
    const disabledIdSet = new Set<string>();
    if (disableCandidates.length > 0) {
        // Assignment-liveness: an enabled Automation cannot survive the
        // loss of its last enabled execution assignment. The exact CAS
        // makes concurrent definition writers pick one winner instead of
        // double-publishing the disable transition.
        const supportsUpdateManyAndReturn = resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres")) !== "mysql";
        if (supportsUpdateManyAndReturn) {
            const disableIdsByAccount = new Map<string, string[]>();
            for (const candidate of disableCandidates) {
                const list = disableIdsByAccount.get(candidate.accountId);
                if (list) list.push(candidate.automationId);
                else disableIdsByAccount.set(candidate.accountId, [candidate.automationId]);
            }
            for (const [accountId, ids] of disableIdsByAccount) {
                for (const chunk of automationPortableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) {
                    const updated = await params.tx.automation.updateManyAndReturn({
                        where: {
                            id: { in: [...chunk] },
                            accountId,
                            enabled: true,
                            deletedAt: null,
                        },
                        data: { enabled: false, updatedAt: now },
                        select: { id: true },
                    });
                    for (const row of updated) disabledIdSet.add(row.id);
                }
            }
        } else {
            for (const candidate of disableCandidates) {
                const updated = await params.tx.automation.updateMany({
                    where: {
                        id: candidate.automationId,
                        accountId: candidate.accountId,
                        enabled: true,
                        deletedAt: null,
                    },
                    data: { enabled: false, updatedAt: now },
                });
                if (updated.count === 1) disabledIdSet.add(candidate.automationId);
            }
        }
    }

    for (const item of liveAffected) {
        if (disabledIdSet.has(item.automationId)) disabledAutomationIds.push(item.automationId);
    }

    if (disabledAutomationIds.length > 0) {
        // Canonical disable composition: a disabled Automation owns no
        // due schedule cursor; re-enable re-seeds cursors through the
        // canonical cursor owner.
        for (const chunk of automationPortableQueryChunks({ values: disabledAutomationIds, bindingsPerValue: 1, fixedBindings: 2 })) {
            await params.tx.automationTrigger.updateMany({
                where: { automationId: { in: [...chunk] }, kind: "schedule", deletedAt: null },
                data: { nextRunAt: null },
            });
        }
        const catalogChangedAccountIds = new Set<string>();
        for (const item of liveAffected) {
            if (!disabledIdSet.has(item.automationId)) continue;
            if (item.raw.triggers.some((trigger) => trigger.kind === "pluginEvent" && trigger.enabled)) {
                catalogChangedAccountIds.add(item.accountId);
            }
        }
        if (catalogChangedAccountIds.size > 0) {
            // The enabled Event definition left the visible source
            // projection, so watchers must re-adopt through the
            // canonical catalog revision owner — batched across affected Accounts.
            await incrementAutomationEventCatalogRevisionsTx(params.tx, [...catalogChangedAccountIds]);
        }
    }

    const touchUpdatedAtByAccount = new Map<string, string[]>();
    for (const item of liveAffected) {
        if (disabledIdSet.has(item.automationId)) continue;
        const list = touchUpdatedAtByAccount.get(item.accountId);
        if (list) list.push(item.automationId);
        else touchUpdatedAtByAccount.set(item.accountId, [item.automationId]);
    }
    for (const [accountId, ids] of touchUpdatedAtByAccount) {
        // The definition mutation is real even without an enablement flip;
        // keep updatedAt truthful for the published upsert payload.
        for (const chunk of automationPortableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 2 })) {
            await params.tx.automation.updateMany({
                where: {
                    id: { in: [...chunk] },
                    accountId,
                    deletedAt: null,
                },
                data: { updatedAt: now },
            });
        }
    }

    if (liveAffected.length > 0) {
        const publishedEntries = liveAffected.map((item) => {
            const disabled = disabledIdSet.has(item.automationId);
            // Derive the committed definition state from the pre-mutation row plus
            // our exact in-tx updates, preserving PR watch deadline projection.
            const publishedRow = projectAutomationPullRequestWatches({
                ...item.raw,
                enabled: disabled ? false : item.raw.enabled,
                updatedAt: now,
                triggers: disabled
                    ? item.raw.triggers.map((trigger) => (
                        trigger.kind === "schedule" && trigger.deletedAt === null
                            ? { ...trigger, nextRunAt: null }
                            : trigger
                    ))
                    : item.raw.triggers,
            });
            return { item, publishedRow };
        });

        // Batch shared workflow trigger summary invalidations across all affected definitions.
        const sharedWorkflowAutomationIds = publishedEntries
            .filter(({ item, publishedRow }) =>
                item.previous.workflowDefinitionId != null || publishedRow.workflowDefinitionId != null)
            .map(({ item }) => item.automationId);
        if (sharedWorkflowAutomationIds.length > 0) {
            await markSharedWorkflowTriggerSummariesChangedInTx(params.tx, sharedWorkflowAutomationIds);
        }

        // Coalesce AccountChange writes by deploymentEnvironmentId so N affected
        // definitions perform O(1) batched Account/AccountChange mutations.
        const cursorByAutomationKey = new Map<string, AccountChangePublication>();
        const entriesByEnvironment = new Map<string | null, typeof publishedEntries>();
        for (const entry of publishedEntries) {
            const environmentId = (entry.publishedRow ?? entry.item.previous).deploymentEnvironmentId ?? null;
            const group = entriesByEnvironment.get(environmentId);
            if (group) group.push(entry);
            else entriesByEnvironment.set(environmentId, [entry]);
        }
        for (const [environmentId, group] of entriesByEnvironment) {
            const recipientSetsByEntity = new Map<string, Set<string>>();
            for (const { item } of group) {
                let set = recipientSetsByEntity.get(item.automationId);
                if (!set) {
                    set = new Set<string>();
                    recipientSetsByEntity.set(item.automationId, set);
                }
                set.add(item.accountId);
            }
            const recipientsByEntity = new Map<string, readonly string[]>(
                [...recipientSetsByEntity].map(([entityId, accounts]) => [entityId, [...accounts]] as const),
            );
            const publications = await markAccountProjectionChanges(
                params.tx,
                "automation",
                recipientsByEntity,
                { deploymentSavedCheckEnvironmentId: environmentId },
            );
            // `markAccountProjectionChanges` resolves publications sorted by (accountId ASC, cursor ASC),
            // where each Account's cursors are allocated in entityId ASC order.
            const sortedPairs: Array<Readonly<{ accountId: string; entityId: string }>> = [];
            for (const entityId of [...recipientSetsByEntity.keys()].sort()) {
                for (const accountId of [...recipientSetsByEntity.get(entityId)!].sort()) {
                    sortedPairs.push({ accountId, entityId });
                }
            }
            sortedPairs.sort((left, right) => left.accountId < right.accountId ? -1
                : left.accountId > right.accountId ? 1
                    : left.entityId < right.entityId ? -1
                        : left.entityId > right.entityId ? 1 : 0);
            for (let i = 0; i < sortedPairs.length; i += 1) {
                const pair = sortedPairs[i]!;
                cursorByAutomationKey.set(`${pair.accountId}\0${pair.entityId}`, publications[i]!);
            }
        }

        // Batch action-index workflow revision reads across all affected definitions once.
        const actionIndexDefs: AutomationActionIndexDefinition[] = [];
        for (const { item, publishedRow } of publishedEntries) {
            actionIndexDefs.push(
                item.previous as unknown as AutomationActionIndexDefinition,
                publishedRow as unknown as AutomationActionIndexDefinition,
            );
        }
        const actionRevisions = await readAutomationActionWorkflowRevisionsInTx(params.tx, actionIndexDefs);

        // Batch shared-workflow audience reads and artifact publications across all changed definitions once.
        const sharedWorkflowIds = new Set<string>();
        const sharedDiffByIndex = new Map<number, Readonly<{
            oldShared: ReturnType<typeof projectAutomationActionIndexRows>;
            newShared: ReturnType<typeof projectAutomationActionIndexRows>;
            oldWorkflowId: string | null;
            newWorkflowId: string | null;
        }>>();
        for (let index = 0; index < publishedEntries.length; index += 1) {
            const { item, publishedRow } = publishedEntries[index]!;
            const prevDef = item.previous as unknown as AutomationActionIndexDefinition;
            const currDef = publishedRow as unknown as AutomationActionIndexDefinition;
            const oldShared = projectAutomationActionIndexRows(prevDef, actionRevisions, true);
            const newShared = projectAutomationActionIndexRows(currDef, actionRevisions, true);
            if (!isDeepStrictEqual(oldShared, newShared)) {
                const oldWorkflowId = oldShared.length ? prevDef.workflowDefinitionId : null;
                const newWorkflowId = newShared.length ? currDef.workflowDefinitionId : null;
                if (oldWorkflowId) sharedWorkflowIds.add(oldWorkflowId);
                if (newWorkflowId) sharedWorkflowIds.add(newWorkflowId);
                sharedDiffByIndex.set(index, { oldShared, newShared, oldWorkflowId, newWorkflowId });
            }
        }
        const audienceByWorkflowId = sharedWorkflowIds.size > 0
            ? await resolveArtifactAudiencesInTx(params.tx, [...sharedWorkflowIds])
            : new Map<string, readonly string[]>();

        const sharedRecipientsByWorkflowId = new Map<string, Set<string>>();
        const pendingSharedEmits: Array<Readonly<{
            accountId: string;
            workflowId: string;
            automationId: string;
            currDef: AutomationActionIndexDefinition;
            rows: ReturnType<typeof projectAutomationActionIndexRows>;
        }>> = [];

        let homeMonitorChanged = false;
        const homeTriggersSignature = (item: Pick<AutomationListItemRow, "enabled" | "triggers">) =>
            item.enabled
                ? item.triggers.filter(isHomeMonitorTrigger).map((trigger) => `${trigger.id}:${trigger.revision}`).join(",")
                : "";

        for (let index = 0; index < publishedEntries.length; index += 1) {
            const { item, publishedRow } = publishedEntries[index]!;
            const ownerCursor = cursorByAutomationKey.get(`${item.accountId}\0${item.automationId}`)!;
            const prevDef = item.previous as unknown as AutomationActionIndexDefinition;
            const currDef = publishedRow as unknown as AutomationActionIndexDefinition;
            const oldOwn = projectAutomationActionIndexRows(prevDef, actionRevisions);
            const newOwn = projectAutomationActionIndexRows(currDef, actionRevisions);
            const ownIndexChanged = !isDeepStrictEqual(oldOwn, newOwn);

            afterTx(params.tx, () => emitAutomationUpsert({
                accountId: item.accountId,
                automation: currDef,
                cursor: ownerCursor.resolveCursor(),
                ...(ownIndexChanged ? { actionIndex: { automationId: item.automationId, rows: newOwn } } : {}),
            }));

            const sharedDiff = sharedDiffByIndex.get(index);
            if (sharedDiff) {
                const { oldShared, newShared, oldWorkflowId, newWorkflowId } = sharedDiff;
                const oldAudience = oldWorkflowId ? (audienceByWorkflowId.get(oldWorkflowId) ?? []) : [];
                const newAudience = newWorkflowId === oldWorkflowId
                    ? oldAudience
                    : newWorkflowId ? (audienceByWorkflowId.get(newWorkflowId) ?? []) : [];
                const previousSet = new Set(oldAudience);
                const currentSet = new Set(newAudience);
                const recipients = [...new Set([...oldAudience, ...newAudience])].filter((id) => id !== item.accountId);
                const entityId = newWorkflowId ?? oldWorkflowId!;
                for (const recipientAccountId of recipients) {
                    const inPrev = previousSet.has(recipientAccountId);
                    const inCurr = currentSet.has(recipientAccountId);
                    if (inPrev && !inCurr && oldShared.length === 0) continue;
                    if (!inPrev && inCurr && newShared.length === 0) continue;
                    const rows = inCurr ? newShared : [];
                    let entityRecipients = sharedRecipientsByWorkflowId.get(entityId);
                    if (!entityRecipients) {
                        entityRecipients = new Set();
                        sharedRecipientsByWorkflowId.set(entityId, entityRecipients);
                    }
                    entityRecipients.add(recipientAccountId);
                    pendingSharedEmits.push({
                        accountId: recipientAccountId,
                        workflowId: entityId,
                        automationId: item.automationId,
                        currDef,
                        rows,
                    });
                }
            }

            if (!homeMonitorChanged && homeTriggersSignature(item.raw) !== homeTriggersSignature({
                enabled: disabledIdSet.has(item.automationId) ? false : item.raw.enabled,
                triggers: item.raw.triggers,
            })) {
                homeMonitorChanged = true;
            }

            emitAutomationAssignmentMutationAfterTx({
                tx: params.tx,
                accountId: item.accountId,
                automation: publishedRow as unknown as AutomationListItem,
                cursor: ownerCursor,
                previousAssignments: item.removed,
            });
        }

        if (sharedRecipientsByWorkflowId.size > 0) {
            const recipientsByEntity = new Map<string, readonly string[]>(
                [...sharedRecipientsByWorkflowId.entries()].map(([workflowId, accountIds]) => [workflowId, [...accountIds]]),
            );
            const sharedPublications = await markAccountProjectionChanges(params.tx, "artifact", recipientsByEntity);
            const sortedSharedPairs: Array<Readonly<{ accountId: string; entityId: string }>> = [];
            for (const entityId of [...recipientsByEntity.keys()].sort()) {
                for (const accountId of [...new Set(recipientsByEntity.get(entityId)!)].sort()) {
                    sortedSharedPairs.push({ accountId, entityId });
                }
            }
            sortedSharedPairs.sort((left, right) => left.accountId < right.accountId ? -1
                : left.accountId > right.accountId ? 1
                    : left.entityId < right.entityId ? -1
                        : left.entityId > right.entityId ? 1 : 0);
            const sharedCursorByKey = new Map<string, AccountChangePublication>();
            for (let i = 0; i < sortedSharedPairs.length; i += 1) {
                const pair = sortedSharedPairs[i]!;
                sharedCursorByKey.set(`${pair.accountId}\0${pair.entityId}`, sharedPublications[i]!);
            }
            for (const emit of pendingSharedEmits) {
                const sharedCursor = sharedCursorByKey.get(`${emit.accountId}\0${emit.workflowId}`)!;
                afterTx(params.tx, () => emitAutomationUpsert({
                    accountId: emit.accountId,
                    automation: emit.currDef,
                    cursor: sharedCursor.resolveCursor(),
                    actionIndex: { automationId: emit.automationId, rows: emit.rows },
                }));
            }
        }

        if (homeMonitorChanged) afterTx(params.tx, publishHomeMonitorWake);
    }

    const knownMaxConcurrentRunsByAutomationId = new Map<string, number | null>();
    for (const [automationId, raw] of rawAutomationsById) {
        knownMaxConcurrentRunsByAutomationId.set(automationId, raw.maxConcurrentRuns);
    }
    await settleRunsStrandedByDurableMachineLossTx({
        tx: params.tx,
        accountModes,
        machineId: params.machineId,
        now,
        knownMaxConcurrentRunsByAutomationId,
        lifecyclePoolSelections: params.lifecyclePoolSelections,
    });
    await settleAutomationReplyHandoffsForRevokedMachineBatchTx({
        tx: params.tx,
        accountIds: [...accountModes.keys()],
        machineId: params.machineId,
        now,
    });

    return { affectedAutomationIds, disabledAutomationIds };
}

type EndedManagedMachine = Readonly<{ machineId: string; deleted?: true }>;

/**
 * Runs that can no longer finish because their managed computer ended. A deleted
 * computer strands every Run. A stopped one can be started again and continue, except
 * a Restricted guest: it was enrolled for one unattended Run and nobody resumes it.
 */
async function readRunsOfEndedManagedMachineInTx(tx: Tx, input: EndedManagedMachine) {
    if (!input.deleted) {
        const machine = await tx.machine.findUnique({ where: { id: input.machineId }, select: { accessClass: true } });
        if (machine?.accessClass !== "restricted") return [];
    }
    return tx.automationRun.findMany({
        where: { assignments: { some: { machineId: input.machineId } }, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
        select: { id: true, accountId: true },
    });
}

function endedManagedMachineRunScope(runs: readonly Readonly<{ id: string; accountId: string }>[]): WorkflowPublicationScope {
    return { accountId: runs[0]!.accountId, additionalAccountIds: [...new Set(runs.map(run => run.accountId))],
        runIds: runs.map(run => run.id), includeLegacyPendingInputSessions: false };
}

/** The managed report locks this audience before it settles the same Runs. */
export async function readEndedManagedMachineRunAccountIdsInTx(tx: Tx, input: EndedManagedMachine): Promise<readonly string[]> {
    const runs = await readRunsOfEndedManagedMachineInTx(tx, input);
    return runs.length === 0 ? [] : (await getWorkflowPublicationAudienceInTx(tx, endedManagedMachineRunScope(runs))).accountIds;
}

/** Called in the transaction that commits the confirmed end; temporary offline never reaches it. */
export async function settleRunsOfEndedManagedMachineInTx(tx: Tx, input: EndedManagedMachine & Readonly<{ now: Date;
    machineEndCode?: WorkflowRunMachineEndCodeV1;
    lifecyclePoolSelections?: WorkflowLifecyclePoolSelections }>): Promise<void> {
    const runs = await readRunsOfEndedManagedMachineInTx(tx, input);
    if (runs.length === 0) return;
    await acquireWorkflowPublicationLocksInTx(tx, endedManagedMachineRunScope(runs));
    await settleRunsStrandedByDurableMachineLossTx({
        tx,
        accountModes: await acquireAccountEncryptionModesBatchInTx(tx, runs.map(run => run.accountId)),
        machineId: input.machineId,
        now: input.now,
        knownMaxConcurrentRunsByAutomationId: new Map(),
        machineEnded: true,
        machineEndCode: input.machineEndCode,
        lifecyclePoolSelections: input.lifecyclePoolSelections,
    });
}

async function acquireAccountEncryptionModesBatchInTx(
    tx: Tx,
    accountIds: readonly string[],
): Promise<Map<string, "plain" | "e2ee">> {
    const sortedIds = [...new Set(accountIds)].sort();
    const accountModes = new Map<string, "plain" | "e2ee">();
    if (sortedIds.length === 0) return accountModes;
    const present = await acquireAccountSessionOwnerMetadataFencesInTx(tx, sortedIds, "content");
    if (present.length !== sortedIds.length) {
        throw new AutomationMachineAssignmentRemovalFenceUnavailableError("account_not_found");
    }
    const accountById = new Map<string, {
        id: string;
        publicKey: string | null;
        encryptionMode: string | null;
        contentPublicKey: Uint8Array | null;
        contentPublicKeySig: Uint8Array | null;
    }>();
    for (const chunk of automationPortableQueryChunks({ values: sortedIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        const rows = await tx.account.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                publicKey: true,
                encryptionMode: true,
                contentPublicKey: true,
                contentPublicKeySig: true,
            },
        });
        for (const row of rows) accountById.set(row.id, row);
    }
    for (const accountId of sortedIds) {
        const account = accountById.get(accountId);
        if (!account) {
            throw new AutomationMachineAssignmentRemovalFenceUnavailableError("account_not_found");
        }
        const currentness = deriveAccountEncryptionCurrentnessFromRow(account);
        if (currentness.status === "inconsistent") {
            throw new AutomationMachineAssignmentRemovalFenceUnavailableError(currentness.reason);
        }
        accountModes.set(accountId, currentness.currentness.encryptionMode);
    }
    return accountModes;
}

/**
 * Settles the nonterminal Runs whose complete frozen assignment snapshot is
 * proven permanently revoked. The durable revoke writer has already run under
 * this composition's Account fence before this stage, so the removed machine
 * itself cannot keep a Run alive. A snapshot that still names an available or
 * reversibly replaced machine remains untouched: clearing replacement can make
 * that admitted authority usable again. Frozen snapshot rows are never
 * rewritten, transferred, or deleted — only the Run's own lifecycle settles.
 *
 * The affected set is expressed exactly through the existing indexed
 * relations: the machine index on `AutomationRunAssignment`, one batched
 * snapshot read for the candidate Runs, one batched machine read, and the
 * Run-state filter — chunked only at the portable provider bind seam. No
 * full-table scan, arbitrary batch limit, sweeper, or second transition
 * owner exists.
 */
async function settleRunsStrandedByDurableMachineLossTx(params: Readonly<{
    tx: Tx;
    accountModes: ReadonlyMap<string, "plain" | "e2ee">;
    machineId: string;
    now: Date;
    knownMaxConcurrentRunsByAutomationId: ReadonlyMap<string, number | null>;
    /** The managed owner proved that this Machine's computer ended, without revoking its registration. */
    machineEnded?: true;
    machineEndCode?: WorkflowRunMachineEndCodeV1;
    lifecyclePoolSelections?: WorkflowLifecyclePoolSelections;
}>): Promise<void> {
    const accountIds = [...params.accountModes.keys()];
    if (accountIds.length === 0) return;

    const strandedRefs: Array<{ runId: string }> = [];
    for (const accountChunk of automationPortableQueryChunks({
        values: accountIds,
        bindingsPerValue: 1,
        fixedBindings: 1 + AUTOMATION_RUN_TERMINAL_STATES.length,
    })) {
        strandedRefs.push(...await params.tx.automationRunAssignment.findMany({
            where: {
                machineId: params.machineId,
                run: { accountId: { in: [...accountChunk] }, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
            },
            select: { runId: true },
        }));
    }
    if (strandedRefs.length === 0) return;

    const candidateRunIds = [...new Set(strandedRefs.map((ref) => ref.runId))];
    const snapshotRows: Array<{ runId: string; machineId: string }> = [];
    for (const chunk of automationPortableQueryChunks({ values: candidateRunIds, bindingsPerValue: 1 })) {
        snapshotRows.push(...await params.tx.automationRunAssignment.findMany({
            where: { runId: { in: [...chunk] } },
            select: { runId: true, machineId: true },
        }));
    }

    const machinesById = new Map<string, {
        id: string;
        accountId: string;
        revokedAt: Date | null;
        replacedByMachineId: string | null;
    }>();
    for (const chunk of automationPortableQueryChunks({
        values: [...new Set(snapshotRows.map((row) => row.machineId))],
        bindingsPerValue: 1,
    })) {
        for (const machine of await params.tx.machine.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                accountId: true,
                revokedAt: true,
                replacedByMachineId: true,
            },
        })) {
            machinesById.set(machine.id, machine);
        }
    }

    const snapshotsByRunId = new Map<string, typeof snapshotRows>();
    for (const row of snapshotRows) {
        const existing = snapshotsByRunId.get(row.runId);
        if (existing) {
            existing.push(row);
        } else {
            snapshotsByRunId.set(row.runId, [row]);
        }
    }

    // Settlement requires positive proof that the complete snapshot points
    // only at permanently revoked Machines. The Run keeps its own Account custody;
    // a Team-granted controller need not belong to that same Account.
    // Replacement is deliberately not enough: it is reversible, and undo can
    // make that exact frozen assignment usable again without rewriting it.
    // Missing rows are not proof of durable Machine loss and fail closed.
    // This physical-loss fact grants no claim or dispatch authority.
    const strandedRunIds = candidateRunIds.filter((runId) => {
        const runSnapshot = snapshotsByRunId.get(runId) ?? [];
        return runSnapshot.length > 0 && runSnapshot.every((row) => {
            const machine = machinesById.get(row.machineId);
            if (!machine) return false;
            return classifyMachineAvailabilityState(machine) === "revoked"
                || (params.machineEnded === true && machine.id === params.machineId);
        });
    });
    if (strandedRunIds.length === 0) return;

    const strandedRunRows: Array<Awaited<ReturnType<typeof params.tx.automationRun.findMany<{ select: typeof automationRunItemSelect }>>>[number]> = [];
    const terminalFixed = AUTOMATION_RUN_TERMINAL_STATES.length + 2;
    const accountChunks = automationPortableQueryChunks({
        values: accountIds,
        bindingsPerValue: 1,
        fixedBindings: terminalFixed + 1,
    });
    for (const accountChunk of accountChunks) {
        const chunkRunIds = automationPortableQueryChunks({
            values: strandedRunIds,
            bindingsPerValue: 1,
            fixedBindings: accountChunk.length + terminalFixed,
        });
        for (const chunk of chunkRunIds) {
            strandedRunRows.push(...await params.tx.automationRun.findMany({
                where: {
                    id: { in: [...chunk] },
                    accountId: { in: [...accountChunk] },
                    state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
                },
                select: automationRunItemSelect,
                orderBy: [{ id: "asc" }],
            }));
        }
    }
    if (accountChunks.length > 1) {
        strandedRunRows.sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0));
    }
    const strandedRuns = strandedRunRows;
    if (strandedRuns.length === 0) return;

    type StrandedRunRow = (typeof strandedRuns)[number];
    const workflowCustodyRuns: StrandedRunRow[] = [];
    const ordinaryRuns: StrandedRunRow[] = [];
    for (const run of strandedRuns) {
        if (run.cloudJobKind !== null) throw new WorkflowRunServiceError("target_unavailable");
        if (run.workflowCustodyState !== null) {
            workflowCustodyRuns.push(run);
        } else if (
            isAutomationCauseRow(run)
            && (run.state === "queued" || run.state === "claimed" || run.state === "running")
        ) {
            ordinaryRuns.push(run);
        }
    }

    // Batch-settle ordinary pre-Workflow-custody Automation Runs directly from
    // the already-loaded rows using dialect-neutral updateMany + createMany +
    // coalesced AccountChange publications (eliminating O(R) per-run rereads,
    // updates, events, and Account seq bumps).
    if (ordinaryRuns.length > 0) {
        type ExecutionDispatchState = StrandedRunRow["executionDispatchState"];
        type OrdinarySettlement = Readonly<{
            previousRun: StrandedRunRow;
            previousState: "queued" | "claimed" | "running";
            terminalState: "cancelled" | "outcome_uncertain";
            dispatchPermitted: boolean;
            outcomeUncertain: boolean;
            nextExecutionDispatchState: ExecutionDispatchState | undefined;
            nextErrorCode: string | undefined;
            blockReplyHandoff: boolean;
        }>;
        const buckets = new Map<string, {
            accountId: string;
            previousState: "queued" | "claimed" | "running";
            previousExecutionDispatchState: ExecutionDispatchState;
            terminalState: "cancelled" | "outcome_uncertain";
            outcomeUncertain: boolean;
            nextExecutionDispatchState: ExecutionDispatchState | undefined;
            nextErrorCode: string | undefined;
            blockReplyHandoff: boolean;
            items: OrdinarySettlement[];
        }>();

        for (const previousRun of ordinaryRuns) {
            const previousState = previousRun.state as "queued" | "claimed" | "running";
            const dispatchPermitted = previousRun.executionDispatchState === "dispatchPermitted";
            const outcomeUncertain = dispatchPermitted || previousState === "running";
            const terminalState = outcomeUncertain ? "outcome_uncertain" : "cancelled";
            const nextExecutionDispatchState: ExecutionDispatchState | undefined = outcomeUncertain
                ? (previousRun.executionDispatchState === null ? null : "outcomeUnknown")
                : undefined;
            const nextErrorCode = outcomeUncertain
                ? (dispatchPermitted ? "execution_run_cancelled_outcome_unknown" : "execution_run_outcome_unknown")
                : undefined;
            const blockReplyHandoff = previousRun.causeKind === "conversation"
                && previousRun.replyHandoffState === "awaitingResult";
            const bucketKey = [
                previousRun.accountId,
                previousState,
                previousRun.executionDispatchState ?? "\0null",
                blockReplyHandoff ? "1" : "0",
            ].join("|");
            let bucket = buckets.get(bucketKey);
            if (!bucket) {
                bucket = {
                    accountId: previousRun.accountId,
                    previousState,
                    previousExecutionDispatchState: previousRun.executionDispatchState,
                    terminalState,
                    outcomeUncertain,
                    nextExecutionDispatchState,
                    nextErrorCode,
                    blockReplyHandoff,
                    items: [],
                };
                buckets.set(bucketKey, bucket);
            }
            bucket.items.push({
                previousRun,
                previousState,
                terminalState,
                dispatchPermitted,
                outcomeUncertain,
                nextExecutionDispatchState,
                nextErrorCode,
                blockReplyHandoff,
            });
        }

        const settledItems: Array<Readonly<{
            settlement: OrdinarySettlement;
            settledRun: AutomationRunItem;
        }>> = [];
        const fallbackRuns: StrandedRunRow[] = [];

        for (const bucket of buckets.values()) {
            for (const chunk of automationPortableQueryChunks({
                values: bucket.items,
                bindingsPerValue: 1,
                fixedBindings: 12,
            })) {
                const updated = await params.tx.automationRun.updateMany({
                    where: {
                        id: { in: chunk.map((entry) => entry.previousRun.id) },
                        accountId: bucket.accountId,
                        state: bucket.previousState,
                        executionDispatchState: bucket.previousExecutionDispatchState,
                        workflowCustodyState: null,
                    },
                    data: {
                        state: bucket.terminalState,
                        ...(bucket.outcomeUncertain ? {
                            executionDispatchState: bucket.nextExecutionDispatchState,
                            executionDispatchDueAt: null,
                            errorCode: bucket.nextErrorCode,
                        } : {}),
                        ...(bucket.blockReplyHandoff ? {
                            replyHandoffState: "blocked",
                            replyHandoffDueAt: null,
                        } : {}),
                        finishedAt: params.now,
                        revision: { increment: 1 },
                        updatedAt: params.now,
                    },
                });
                if (updated.count !== chunk.length) {
                    // Concurrent revision conflict on a subset of the chunk:
                    // fall back to exact per-run CAS for this chunk.
                    for (const entry of chunk) fallbackRuns.push(entry.previousRun);
                    continue;
                }
                for (const entry of chunk) {
                    const projected = projectAutomationOriginRun(entry.previousRun);
                    if (!projected) continue;
                    const settledRun: AutomationRunItem = {
                        ...projected,
                        state: entry.terminalState,
                        ...(entry.outcomeUncertain ? {
                            executionDispatchState: entry.nextExecutionDispatchState ?? null,
                            executionDispatchDueAt: null,
                            errorCode: entry.nextErrorCode ?? projected.errorCode,
                        } : {}),
                        ...(entry.blockReplyHandoff ? {
                            replyHandoffState: "blocked" as const,
                            replyHandoffDueAt: null,
                        } : {}),
                        finishedAt: params.now,
                        revision: projected.revision + 1,
                        updatedAt: params.now,
                    };
                    settledItems.push({ settlement: entry, settledRun });
                }
            }
        }

        if (settledItems.length > 0) {
            const events = settledItems.map(({ settlement, settledRun }) => ({
                runId: settledRun.id,
                ts: params.now,
                type: settlement.terminalState === "outcome_uncertain" ? "run_outcome_uncertain" : "run_cancelled",
                ...(settlement.dispatchPermitted
                    ? { payload: { reason: "cancelled_after_dispatch_permitted" } }
                    : settlement.outcomeUncertain
                        ? { payload: { reason: "cancelled_while_running" } }
                        : {}),
            }));
            for (const chunk of automationPortableQueryChunks({ values: events, bindingsPerValue: 4 })) {
                await params.tx.automationRunEvent.createMany({ data: [...chunk] });
            }

            const seenReviewSessionIds = new Set<string>();
            const workflowRunEntityRecipients = new Map<string, Set<string>>();
            const wakeCandidatesByKey = new Map<string, { accountId: string; automationId: string; runId: string }>();

            await advanceAutomationScheduleCursorsAfterTerminalRunsTx({
                tx: params.tx,
                runs: settledItems.map(({ settledRun }) => settledRun),
                now: params.now,
            });
            for (const { settlement, settledRun } of settledItems) {
                const reviewSessionId = getSessionReviewProjectionIdForRun(settledRun);
                if (reviewSessionId !== null && !seenReviewSessionIds.has(reviewSessionId)) {
                    seenReviewSessionIds.add(reviewSessionId);
                    await invalidateSessionReviewProjectionForRunInTx(params.tx, settledRun);
                }
                if (settledRun.workflowAcceptedSnapshotEnvelope === null) {
                    const entityId = `workflow-run:${settledRun.id}`;
                    let set = workflowRunEntityRecipients.get(entityId);
                    if (!set) {
                        set = new Set<string>();
                        workflowRunEntityRecipients.set(entityId, set);
                    }
                    set.add(settledRun.accountId);
                }

                if (occupiesAutomationRuleSlot(settlement.previousState, "pending")) {
                    const wakeKey = `${settledRun.accountId}\0${settledRun.automationId}`;
                    if (!wakeCandidatesByKey.has(wakeKey)) {
                        wakeCandidatesByKey.set(wakeKey, {
                            accountId: settledRun.accountId,
                            automationId: settledRun.automationId,
                            runId: settledRun.id,
                        });
                    }
                }
            }

            if (workflowRunEntityRecipients.size > 0) {
                await markAccountProjectionChanges(
                    params.tx,
                    "account",
                    new Map([...workflowRunEntityRecipients].map(([entityId, accounts]) => [entityId, [...accounts]] as const)),
                );
            }

            const summaryCursorByRunId = await markAutomationRunSummariesChangedBatchTx(
                params.tx,
                settledItems.map(({ settledRun }) => ({
                    accountId: settledRun.accountId,
                    automationId: settledRun.automationId,
                    runId: settledRun.id,
                })),
            );

            if (wakeCandidatesByKey.size > 0) {
                const unknownAutomationIds: string[] = [];
                const cappedAutomationIds = new Set<string>();
                for (const candidate of wakeCandidatesByKey.values()) {
                    const knownCap = params.knownMaxConcurrentRunsByAutomationId.get(candidate.automationId);
                    if (knownCap === undefined) unknownAutomationIds.push(candidate.automationId);
                    else if (knownCap !== null) cappedAutomationIds.add(candidate.automationId);
                }
                if (unknownAutomationIds.length > 0) {
                    for (const chunk of automationPortableQueryChunks({ values: [...new Set(unknownAutomationIds)], bindingsPerValue: 1, fixedBindings: 1 })) {
                        const rows = await params.tx.automation.findMany({
                            where: { id: { in: [...chunk] }, maxConcurrentRuns: { not: null } },
                            select: { id: true },
                        });
                        for (const row of rows) cappedAutomationIds.add(row.id);
                    }
                }
                if (cappedAutomationIds.size > 0) {
                    const automationsWithQueuedRuns = new Set<string>();
                    const cappedIds = [...cappedAutomationIds];
                    for (const chunk of automationPortableQueryChunks({ values: cappedIds, bindingsPerValue: 1, fixedBindings: 2 })) {
                        const queuedRows = await params.tx.automationRun.findMany({
                            where: {
                                automationId: { in: [...chunk] },
                                state: "queued",
                            },
                            select: { accountId: true, automationId: true },
                            distinct: ["accountId", "automationId"],
                        });
                        for (const row of queuedRows) {
                            if (row.automationId) automationsWithQueuedRuns.add(`${row.accountId}\0${row.automationId}`);
                        }
                    }
                    for (const [wakeKey, candidate] of wakeCandidatesByKey) {
                        if (!cappedAutomationIds.has(candidate.automationId)) continue;
                        if (!automationsWithQueuedRuns.has(wakeKey)) continue;
                        const cursor = summaryCursorByRunId.get(candidate.runId)!;
                        await publishQueuedAutomationRuleMachineWakesInTx(params.tx, {
                            accountId: candidate.accountId,
                            automationId: candidate.automationId,
                            cursor,
                        });
                    }
                }
            }

            afterTx(params.tx, () => {
                for (const { settlement, settledRun } of settledItems) {
                    const previousState = projectAutomationRunState(settlement.previousState);
                    if (previousState === null) throw new Error("Automation Run state is unavailable");
                    const cursor = summaryCursorByRunId.get(settledRun.id)!;
                    emitAutomationRunTransition({
                        accountId: settledRun.accountId,
                        run: settledRun,
                        previousState,
                        cursor: cursor.resolveCursor(),
                        ...(settlement.dispatchPermitted
                            ? { transitionCause: AUTOMATION_RUN_CANCELLED_AFTER_DISPATCH_PERMITTED_CAUSE_V1 }
                            : {}),
                    });
                }
            });
        }

        for (const previousRun of fallbackRuns) {
            const accountEncryptionMode = params.accountModes.get(previousRun.accountId)!;
            try {
                await cancelWorkflowRunTx(params.tx, {
                    accountId: previousRun.accountId,
                    runId: previousRun.id,
                    expectedRevision: previousRun.revision,
                    accountEncryptionMode,
                    cause: "permanent_target_loss",
                    machineEndCode: params.machineEndCode,
                    lifecyclePoolSelections: params.lifecyclePoolSelections,
                });
            } catch (error) {
                if (error instanceof WorkflowRunServiceError && error.code === "currentness_conflict") continue;
                throw error;
            }
        }
    }

    for (const previousRun of workflowCustodyRuns) {
        const accountEncryptionMode = params.accountModes.get(previousRun.accountId)!;
        try {
            await cancelWorkflowRunTx(params.tx, {
                accountId: previousRun.accountId,
                runId: previousRun.id,
                expectedRevision: previousRun.revision,
                accountEncryptionMode,
                cause: "permanent_target_loss",
                machineEndCode: params.machineEndCode,
                lifecyclePoolSelections: params.lifecyclePoolSelections,
            });
        } catch (error) {
            if (error instanceof WorkflowRunServiceError && error.code === "currentness_conflict") continue;
            throw error;
        }
    }
}
