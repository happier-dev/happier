import type { Tx } from "@/storage/inTx";
import { TransactionReplayRequiredError } from "@/storage/inTx";
import { assertAccountChangePublicationAudienceInTx, beforeAccountChangePublication } from "@/app/changes/markAccountChanged";

import {
    emitAutomationAssignmentMutationAfterTx,
    ensureAutomationEventCatalogStateTx,
    markAutomationChangedTx,
} from "./automationCrudService";
import { acquireAccountEncryptionTransitionFenceInTx } from "@/app/encryption/accountEncryptionTransition";
import { acquireWorkflowPublicationLocksInTx } from "@/app/workflows/acquireWorkflowPublicationLocksInTx";
import { getWorkflowPublicationAudienceInTx, type WorkflowPublicationScope, type WorkflowPublicationAudience } from "@/app/workflows/workflowPublicationAudience";
import type { AccountEncryptionInconsistencyReason } from "@/app/encryption/accountContentKeyAdmission";
import { classifyMachineAvailabilityState } from "@/app/machines/machineStateGuards";
import { readManagedWakeControllerPublicationAccountIdsInTx } from "@/app/machines/managed/managedWakeAvailability";
import { cancelWorkflowRunTx, WorkflowRunServiceError } from "@/app/workflows/workflowRunService";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import { automationListItemSelect, automationRunItemSelect } from "./automationPersistenceSelect";
import { projectAutomationPullRequestWatches } from "./automationPullRequestWatch";
import {
    AUTOMATION_RUN_TERMINAL_STATES,
    type AutomationListItem,
} from "./automationTypes";
import { settleAutomationReplyHandoffsForRevokedMachineTx } from "./automationReplyHandoffService";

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
}>;

async function machineAssignmentRemovalPublicationScope(tx: Tx,
    params: Readonly<{ accountId: string; machineId: string }>,
): Promise<Readonly<{ scope: WorkflowPublicationScope; contentAccountIds: readonly string[] }>> {
    // Exact assigned definitions and open Runs determine their real content-fence owners.
    const [definitions, runs, additionalAccountIds] = await Promise.all([
        tx.automation.findMany({ where: { assignments: { some: { machineId: params.machineId } } },
            select: { id: true, accountId: true } }),
        tx.automationRun.findMany({ where: { assignments: { some: { machineId: params.machineId } },
            state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } }, select: { id: true, accountId: true } }),
        readManagedWakeControllerPublicationAccountIdsInTx(tx, [params.machineId]),
    ]);
    const contentAccountIds = [...new Set([params.accountId, ...definitions.map(row => row.accountId), ...runs.map(row => row.accountId)])].sort();
    return { contentAccountIds, scope: { accountId: params.accountId, additionalAccountIds,
        automationIds: definitions.map(row => row.id), runIds: runs.map(row => row.id),
        machineTargets: contentAccountIds.map(accountId => ({ accountId, machineId: params.machineId })),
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
    for (const ids of automationPortableQueryChunks({ values: machineIds, bindingsPerValue: 1, fixedBindings: AUTOMATION_RUN_TERMINAL_STATES.length + 2 })) {
        const idList = [...ids];
        const [chunkDefs, chunkRuns] = await Promise.all([
            tx.automation.findMany({
                where: { assignments: { some: { machineId: { in: idList } } } },
                select: { id: true, accountId: true, assignments: { where: { machineId: { in: idList } }, select: { machineId: true } } },
            }),
            tx.automationRun.findMany({
                where: { assignments: { some: { machineId: { in: idList } } }, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } },
                select: { id: true, accountId: true, assignments: { where: { machineId: { in: idList } }, select: { machineId: true } } },
            }),
        ]);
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
        const [remainingAssignments, current] = await Promise.all([
            tx.automationAssignment.count({ where: { machineId: params.machineId, automation: { OR: [
                { deploymentEnvironmentId: null }, { deploymentEnvironmentId: { not: null }, enabled: true, deletedAt: null },
            ] } } }),
            machineAssignmentRemovalPublicationScope(tx, params).then(current => getWorkflowPublicationAudienceInTx(tx, current.scope)),
        ]);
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
    const accountModes = new Map<string, "plain" | "e2ee">();
    for (const accountId of census.contentAccountIds) {
        const accountFence = await acquireAccountEncryptionTransitionFenceInTx(params.tx, accountId, "content");
        if (accountFence.status !== "ready") {
            throw new AutomationMachineAssignmentRemovalFenceUnavailableError(
                accountFence.status === "account_not_found" ? "account_not_found" : accountFence.reason,
            );
        }
        accountModes.set(accountId, accountFence.account.currentness.encryptionMode);
    }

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
        for (const accountId of [...catalogChangedAccountIds].sort()) {
            // The enabled Event definition left the visible source
            // projection, so watchers must re-adopt through the
            // canonical catalog revision owner — once per affected Account.
            await ensureAutomationEventCatalogStateTx({
                tx: params.tx,
                accountId,
                projectionChanged: true,
            });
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

    for (const item of liveAffected) {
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
        const cursor = await markAutomationChangedTx(params.tx, {
            accountId: item.accountId,
            automationId: item.automationId,
            publication: {
                previous: item.previous as Parameters<typeof markAutomationChangedTx>[1]["publication"] extends { previous?: infer P } ? P : never,
                current: publishedRow as Parameters<typeof markAutomationChangedTx>[1]["publication"] extends { current?: infer C } ? C : never,
            },
        });
        emitAutomationAssignmentMutationAfterTx({
            tx: params.tx,
            accountId: item.accountId,
            automation: publishedRow as unknown as AutomationListItem,
            cursor,
            previousAssignments: item.removed,
        });
    }

    for (const [accountId, accountEncryptionMode] of accountModes) {
        await settleRunsStrandedByDurableMachineLossTx({ tx: params.tx, accountId,
            machineId: params.machineId, accountEncryptionMode });
        await settleAutomationReplyHandoffsForRevokedMachineTx({ tx: params.tx, accountId,
            machineId: params.machineId, now });
    }

    return { affectedAutomationIds, disabledAutomationIds };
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
    accountId: string;
    machineId: string;
    accountEncryptionMode: "plain" | "e2ee";
}>): Promise<void> {
    const strandedRefs = await params.tx.automationRunAssignment.findMany({
        where: { machineId: params.machineId,
            run: { accountId: params.accountId, state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] } } },
        select: { runId: true },
    });
    if (strandedRefs.length === 0) return;

    const candidateRunIds = [...new Set(strandedRefs.map((ref) => ref.runId))];
    const snapshotRows = (await Promise.all(automationPortableQueryChunks({
        values: candidateRunIds,
        bindingsPerValue: 1,
    }).map((chunk) => params.tx.automationRunAssignment.findMany({
        where: { runId: { in: [...chunk] } },
        select: { runId: true, machineId: true },
    })))).flat();

    const machinesById = new Map(
        (await Promise.all(automationPortableQueryChunks({
            values: [...new Set(snapshotRows.map((row) => row.machineId))],
            bindingsPerValue: 1,
        }).map((chunk) => params.tx.machine.findMany({
            where: { id: { in: [...chunk] } },
            select: {
                id: true,
                accountId: true,
                revokedAt: true,
                replacedByMachineId: true,
            },
        })))).flat().map((machine) => [machine.id, machine] as const),
    );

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
            return classifyMachineAvailabilityState(machine) === "revoked";
        });
    });
    if (strandedRunIds.length === 0) return;

    const strandedRuns = (await Promise.all(automationPortableQueryChunks({
        values: strandedRunIds,
        bindingsPerValue: 1,
        fixedBindings: 1 + AUTOMATION_RUN_TERMINAL_STATES.length,
    }).map((chunk) => params.tx.automationRun.findMany({
        where: {
            id: { in: [...chunk] },
            accountId: params.accountId,
            state: { notIn: [...AUTOMATION_RUN_TERMINAL_STATES] },
        },
        select: automationRunItemSelect,
        orderBy: [{ id: "asc" }],
    })))).flat();
    if (strandedRuns.length === 0) return;

    for (const previousRun of strandedRuns) {
        try {
            await cancelWorkflowRunTx(params.tx, {
                accountId: params.accountId,
                runId: previousRun.id,
                expectedRevision: previousRun.revision,
                accountEncryptionMode: params.accountEncryptionMode,
                cause: "permanent_target_loss",
            });
        } catch (error) {
            if (error instanceof WorkflowRunServiceError && error.code === "currentness_conflict") continue;
            throw error;
        }
    }
}
