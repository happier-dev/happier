import { buildAutomationRunSummaryChangeEntityIdV1, buildMachineAutomationAssignmentResidencyChangeEntityIdV1 } from '@happier-dev/protocol/changes';
import {
    markAccountChanged,
    markAccountChangesBatch,
    type MarkAccountChangeBatchEntry,
    markAccountProjectionChanges,
    type AccountChangePublication,
} from '@/app/changes/markAccountChanged';
import { afterTx, type Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { randomKeyNaked } from "@/utils/keys/randomKeyNaked";
import { eventRouter, type UpdatePayload } from "@/app/events/eventRouter";
import type { AutomationRunStateChangedHostEventV1 } from '@happier-dev/protocol/plugins/events/hostReferencesV1';
import type { ManagedWakeTargetV1 } from '@happier-dev/protocol/machines/managed/managedIntentV1';
import type { WorkflowRequesterScopeV1 } from '@happier-dev/protocol/updates';
import type { ActionAutomationIndexChangeV1 } from '@happier-dev/protocol/automations/automationActionTriggerV1';

import type {
    AutomationListItem,
    AutomationRunItem,
    AutomationRunState,
    AutomationRunWithAutomation,
} from "./automationTypes";
import { decodeAutomationRunCause } from "./automationRunCauseCodec";
import type { automationRunUpdateSelect } from "./automationPersistenceSelect";
import { isTerminalAutomationRunState, projectAutomationRunState } from "./automationTypes";
import { emitAutomationReplyHandoffWake } from "./automationScheduleWake";

export type AutomationAssignmentResidencyTarget = string | null | Readonly<{
    machineId: string;
    excludingAccountId: string;
}>;

/** Publish only to the installed worker's Account, without a definition or requester identity. */
export async function publishAutomationAssignmentResidencyChangesInTx(
    tx: Tx,
    targets: readonly AutomationAssignmentResidencyTarget[],
): Promise<void> {
    await markAccountChangesBatch(tx, await readAutomationAssignmentResidencyChangesInTx(tx, targets));
}

export async function readAutomationAssignmentResidencyChangesInTx(
    tx: Tx,
    targets: readonly AutomationAssignmentResidencyTarget[],
): Promise<MarkAccountChangeBatchEntry[]> {
    const excludedAccountByMachine = new Map<string, string | null>();
    for (const target of targets) {
        if (target === null) continue;
        const machineId = typeof target === "string" ? target : target.machineId;
        const exclusion = typeof target === "string" ? null : target.excludingAccountId;
        const previous = excludedAccountByMachine.get(machineId);
        // Any unconditional wake, or two distinct owners, reach this Machine's custodian.
        excludedAccountByMachine.set(machineId, previous === undefined || previous === exclusion ? exclusion : null);
    }
    const chunks = portableQueryChunks({ values: [...excludedAccountByMachine.keys()], bindingsPerValue: 1, fixedBindings: 2 });
    const machines: Array<{ id: string; accountId: string }> = [];
    for (const ids of chunks) {
        machines.push(...await tx.machine.findMany({
            where: { id: { in: [...ids] }, revokedAt: null },
            select: { id: true, accountId: true },
        }));
    }
    return machines.flatMap(machine => excludedAccountByMachine.get(machine.id) === machine.accountId ? [] : [{
        entityId: buildMachineAutomationAssignmentResidencyChangeEntityIdV1(machine.id), accountIds: [machine.accountId],
    }]);
}

export function markAutomationRunSummaryChangedTx(tx: Tx, params: Readonly<{
    accountId: string;
    automationId: string;
    runId: string;
}>): Promise<AccountChangePublication> {
    return markAccountChanged(tx, {
        accountId: params.accountId,
        kind: 'automation',
        entityId: buildAutomationRunSummaryChangeEntityIdV1(params.automationId, params.runId),
    });
}

/** A queued or picked-up Run has the same page invalidation key. */
export function markRunPickupChangedTx(tx: Tx, params: Readonly<{
    accountId: string;
    automationId: string | null;
    runId: string;
}>): Promise<AccountChangePublication> {
    return params.automationId === null
        ? markAccountChanged(tx, { accountId: params.accountId, kind: 'account', entityId: `workflow-run:${params.runId}` })
        : markAutomationRunSummaryChangedTx(tx, { ...params, automationId: params.automationId });
}

export async function markAutomationRunSummariesChangedBatchTx(
    tx: Tx,
    runs: readonly Readonly<{ accountId: string; automationId: string; runId: string }>[],
): Promise<ReadonlyMap<string, AccountChangePublication>> {
    if (runs.length === 0) return new Map();
    const recipientsByEntity = new Map<string, string[]>();
    const entityKeyByRunId = new Map<string, string>();
    for (const run of runs) {
        const entityId = buildAutomationRunSummaryChangeEntityIdV1(run.automationId, run.runId);
        entityKeyByRunId.set(run.runId, `${run.accountId}\0${entityId}`);
        const existing = recipientsByEntity.get(entityId);
        if (!existing) {
            recipientsByEntity.set(entityId, [run.accountId]);
        } else if (!existing.includes(run.accountId)) {
            existing.push(run.accountId);
        }
    }
    const publications = await markAccountProjectionChanges(tx, 'automation', recipientsByEntity);
    const pubsByAccount = new Map<string, AccountChangePublication[]>();
    for (const publication of publications) {
        const list = pubsByAccount.get(publication.accountId);
        if (list) list.push(publication);
        else pubsByAccount.set(publication.accountId, [publication]);
    }
    const indexByAccount = new Map<string, number>();
    const publicationByKey = new Map<string, AccountChangePublication>();
    for (const entityId of [...recipientsByEntity.keys()].sort()) {
        const accountIds = [...new Set(recipientsByEntity.get(entityId))].sort();
        for (const accountId of accountIds) {
            const idx = indexByAccount.get(accountId) ?? 0;
            indexByAccount.set(accountId, idx + 1);
            publicationByKey.set(`${accountId}\0${entityId}`, pubsByAccount.get(accountId)![idx]!);
        }
    }
    return new Map(
        runs.map((run) => [run.runId, publicationByKey.get(entityKeyByRunId.get(run.runId)!)!]),
    );
}

export async function markAutomationRunSummariesChangedTx(tx: Tx, params: Readonly<{
    accountId: string;
    runs: readonly Readonly<{ automationId: string; runId: string }>[];
}>): Promise<ReadonlyMap<string, AccountChangePublication>> {
    return markAutomationRunSummariesChangedBatchTx(
        tx,
        params.runs.map((run) => ({ accountId: params.accountId, automationId: run.automationId, runId: run.runId })),
    );
}

/** A connection stays open longer than one request, so it carries no content of another Account's check. Reading that asks for the Team's sign-in. */
function withoutSharedDefinitions(change: ActionAutomationIndexChangeV1, accountId: string): ActionAutomationIndexChangeV1 {
    return { ...change, rows: change.rows.map(row => {
        if (row.ownerAccountId === accountId || !('sharedDefinitionEnvelope' in row)) return row;
        const { sharedDefinitionEnvelope: _content, ...reference } = row;
        return reference;
    }) };
}

export function emitAutomationUpsert(params: {
    accountId: string;
    automation: Pick<AutomationListItem, "id" | "templateVersion" | "enabled" | "updatedAt">;
    cursor: number;
    actionIndex?: ActionAutomationIndexChangeV1;
}): void {
    eventRouter.emitUpdate({
        userId: params.accountId,
        payload: {
            id: randomKeyNaked(12),
            seq: params.cursor,
            body: {
                t: "automation-upsert",
                automationId: params.automation.id,
                version: params.automation.templateVersion,
                enabled: params.automation.enabled,
                updatedAt: params.automation.updatedAt.getTime(),
                ...(params.actionIndex ? { actionIndex: withoutSharedDefinitions(params.actionIndex, params.accountId) } : {}),
            },
            createdAt: Date.now(),
        },
        recipientFilter: { type: params.actionIndex ? "all-user-authenticated-connections" : "user-scoped-only" },
    });
}

export function emitAutomationDelete(params: {
    accountId: string;
    automationId: string;
    cursor: number;
    deletedAt: Date;
}): void {
    eventRouter.emitUpdate({
        userId: params.accountId,
        payload: {
            id: randomKeyNaked(12),
            seq: params.cursor,
            body: {
                t: "automation-delete",
                automationId: params.automationId,
                deletedAt: params.deletedAt.getTime(),
            },
            createdAt: Date.now(),
        },
        recipientFilter: { type: "all-user-authenticated-connections" },
    });
}

export function emitAutomationRunUpdated(params: {
    accountId: string;
    run: Pick<AutomationRunItem, keyof typeof automationRunUpdateSelect>;
    cursor: number;
}): void {
    if (params.run.replyHandoffState === "ready") emitAutomationReplyHandoffWake();
    eventRouter.emitUpdate({
        userId: params.accountId,
        payload: {
            id: randomKeyNaked(12),
            seq: params.cursor,
            body: {
                t: "automation-run-updated",
                runId: params.run.id,
                automationId: params.run.automationId,
                state: params.run.state,
                scheduledAt: params.run.scheduledAt.getTime(),
                startedAt: params.run.startedAt ? params.run.startedAt.getTime() : null,
                finishedAt: params.run.finishedAt ? params.run.finishedAt.getTime() : null,
                updatedAt: params.run.updatedAt.getTime(),
                machineId: params.run.claimedByMachineId,
                attempt: params.run.attempt,
            },
            createdAt: Date.now(),
        },
        recipientFilter: { type: "user-scoped-only" },
    });
}

/**
 * Publishes the two post-commit views of one persisted Run transition. The
 * existing update remains the worker/UI invalidation path; the separate
 * lifecycle carrier is daemon-only and observational.
 */
export function emitAutomationRunTransition(params: {
    accountId: string;
    run: AutomationRunItem | AutomationRunWithAutomation;
    previousState: AutomationRunState | null;
    cursor: number;
    /**
     * Why the transition happened, when the published state alone cannot say.
     * Only the lifecycle carrier takes it; the legacy update stays unchanged.
     */
    transitionCause?: AutomationRunStateChangedHostEventV1["transitionCause"];
}): void {
    let lifecycleFailed = false;
    let lifecycleError: unknown;
    // Some post-settlement updates retain canonical Run metadata without
    // changing its lifecycle state. Keep their incumbent invalidation, but do
    // not manufacture a public lifecycle edge from identical states.
    const publishesLifecycle = params.previousState !== params.run.state
        && (params.previousState !== null || params.run.state === "queued");
    if (publishesLifecycle) {
        try {
            const { id: runId, state: outcome, updatedAt } = params.run;
            if (isTerminalAutomationRunState(outcome) && outcome !== "skipped") {
                eventRouter.announceMcpEventNotice({ name: "run.finished", accountId: params.accountId, runId, outcome, occurredAt: updatedAt.getTime() });
            }
            eventRouter.emitUpdate({
                userId: params.accountId,
                payload: {
                    id: randomKeyNaked(12),
                    seq: params.cursor,
                    body: {
                        t: "automation-run-state-changed",
                        runId: params.run.id,
                        automationId: params.run.automationId,
                        runCause: decodeAutomationRunCause(params.run),
                        previousState: params.previousState,
                        currentState: params.run.state,
                        transitionedAt: params.run.updatedAt.getTime(),
                        claimedByMachineId: params.run.claimedByMachineId,
                        ...(params.transitionCause === undefined
                            ? {}
                            : { transitionCause: params.transitionCause }),
                    },
                    createdAt: Date.now(),
                },
                recipientFilter: { type: "user-machine-scoped-only" },
            });
        } catch (error) {
            lifecycleFailed = true;
            lifecycleError = error;
        }
    }
    let legacyFailed = false;
    let legacyError: unknown;
    try {
        emitAutomationRunUpdated(params);
    } catch (error) {
        legacyFailed = true;
        legacyError = error;
    }
    // Both carriers are best-effort post-commit projections. Preserve the
    // incumbent error precedence while still attempting both carriers despite
    // the ordering change; a lifecycle failure is surfaced when legacy emit
    // succeeds.
    if (legacyFailed) throw legacyError;
    if (lifecycleFailed) throw lifecycleError;
}

export function emitAutomationRunUpdatedToMachineOnly(params: {
    accountId: string;
    machineId: string;
    run: Readonly<{
        id: string;
        automationId: string | null;
        state: AutomationRunState | "pause_requested" | "paused" | "interrupted" | "waiting_for_review";
        scheduledAt: Date;
        startedAt: Date | null;
        finishedAt: Date | null;
        updatedAt: Date;
        claimedByMachineId: string | null;
        attempt: number;
    }>;
    cursor: number;
    workflowControl?: "cancel_requested" | "review_resolved";
    stopAgain?: true;
    managedWakeTargetV1?: ManagedWakeTargetV1;
    requesterScope?: WorkflowRequesterScopeV1;
    workflowAutomationRequesterAccountId?: string;
}): void {
    eventRouter.emitUpdate({
        userId: params.accountId,
        payload: buildAutomationRunMachineWakeUpdate(params),
        recipientFilter: { type: "machine-only", machineId: params.machineId },
    });
}

/** Live publication and authenticated reconnect replay share the same non-content carrier. */
export function buildAutomationRunMachineWakeUpdate(
    params: Parameters<typeof emitAutomationRunUpdatedToMachineOnly>[0],
): UpdatePayload {
    const projectedState = projectAutomationRunState(params.run.state);
    if (projectedState === null) throw new Error("Automation Run state is unavailable");
    return {
        id: randomKeyNaked(12),
        seq: params.cursor,
        body: {
            t: "automation-run-updated",
            runId: params.run.id,
            automationId: params.run.automationId,
            state: projectedState,
            scheduledAt: params.run.scheduledAt.getTime(),
            startedAt: params.run.startedAt ? params.run.startedAt.getTime() : null,
            finishedAt: params.run.finishedAt ? params.run.finishedAt.getTime() : null,
            updatedAt: params.run.updatedAt.getTime(),
            machineId: params.run.claimedByMachineId,
            attempt: params.run.attempt,
            targetMachineId: params.machineId,
            ...(params.workflowControl ? { workflowControl: params.workflowControl } : {}),
            ...(params.stopAgain ? { stopAgain: params.stopAgain } : {}),
            ...(params.managedWakeTargetV1 ? { managedWakeTargetV1: params.managedWakeTargetV1 } : {}),
            ...(params.requesterScope ? { requesterScope: params.requesterScope } : {}),
            ...(params.workflowAutomationRequesterAccountId
                ? { workflowAutomationRequesterAccountId: params.workflowAutomationRequesterAccountId } : {}),
        },
        createdAt: Date.now(),
    };
}

export function emitAutomationAssignmentUpdated(params: {
    accountId: string;
    machineId: string;
    automationId: string;
    enabled: boolean;
    reconcile?: 'machine';
    cursor: number;
    updatedAt: Date;
}): void {
    eventRouter.emitUpdate({
        userId: params.accountId,
        payload: {
            id: randomKeyNaked(12),
            seq: params.cursor,
            body: {
                t: "automation-assignment-updated",
                machineId: params.machineId,
                automationId: params.automationId,
                enabled: params.enabled,
                ...(params.reconcile === "machine" ? {} : { reconcile: "automation" }),
                updatedAt: params.updatedAt.getTime(),
            },
            createdAt: Date.now(),
        },
        recipientFilter: { type: "machine-scoped-only", machineId: params.machineId },
    });
}

/**
 * Invalidate the built-in Automation projection after a committed source-status
 * or watcher-catalog status write. The payload intentionally carries no source,
 * provider, or definition facts; the authenticated Automation query remains the
 * sole reader for those fields.
 */
export async function publishAutomationSourceStatusChangeTx(tx: Tx, accountId: string): Promise<void> {
    const cursor = await markAccountChanged(tx, { accountId, kind: 'automation', entityId: 'automation-source-status' });
    afterTx(tx, () => { emitAutomationSourceStatusUpdated({ accountId, cursor: cursor.resolveCursor() }); });
}

export function emitAutomationSourceStatusUpdated(params: {
    accountId: string;
    cursor: number;
}): void {
    eventRouter.emitUpdate({
        userId: params.accountId,
        payload: {
            id: randomKeyNaked(12),
            seq: params.cursor,
            body: {
                t: "automation-source-status-updated",
            },
            createdAt: Date.now(),
        },
        recipientFilter: { type: "user-scoped-only" },
    });
}
