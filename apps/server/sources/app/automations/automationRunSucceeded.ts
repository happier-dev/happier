import { DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND } from '@happier-dev/protocol/automations/automationApiV3';
import { submitRunAlert } from '@/app/activity/remoteAlerts/submitRunAlert';
import type { WorkflowRunChangeHintV1 } from '@happier-dev/protocol/changes';
import { markAccountProjectionChanges } from "@/app/changes/markAccountChanged";
import { publishNextRunOfPresetComputerWakesInTx, publishQueuedAutomationRuleMachineWakesInTx } from "@/app/workflows/workflowRunMachineRouting";
import { readMachineAvailabilityStateInTx } from "@/app/machines/machineStateGuards";
import { afterTx, type Tx } from "@/storage/inTx";

import {
    emitAutomationRunTransition,
    markAutomationRunSummariesChangedTx,
    markAutomationRunSummaryChangedTx,
} from "./automationChangePublisher";
import { settleCloudGrowthOccurrenceUsageInTx } from './automationCloudGrowthUsage';
import { occupiesAutomationRuleSlot } from "./automationRunClaimEligibility";
import { automationRunItemSelect } from "./automationPersistenceSelect";
import { emitHostedPresetWake } from './automationScheduleWake';
import { readAutomationRunPresetPlacement } from './automationRunPresetPlacement';
import { decodeAutomationRunCause, projectAutomationOriginRun } from "./automationRunCauseCodec";
import {
    advanceAutomationScheduleCursorAfterTerminalRunTx,
    advanceAutomationScheduleCursorsAfterTerminalRunsTx,
} from "./automationRunQueueService";
import { getSessionReviewProjectionIdForRun, invalidateSessionReviewProjectionForRunInTx } from "./sessionReviewProjectionInvalidation";
import type { AutomationRunItem } from "./automationTypes";
import type { Prisma } from '@prisma/client';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { projectAutomationRunState } from './automationTypes';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { workflowTriggerAdmissionSlotWhere } from '@/app/workflows/workflowTriggerAdmission';
import { discardSettledWorkflowRunStartMaterialInTx } from '@/app/workflows/pressedWorkflowRunAdmission';

type AutomationTerminalState = "succeeded" | "failed" | "cancelled" | "outcome_uncertain" | "skipped" | "missed";

const AUTOMATION_TERMINAL_EVENT_BY_STATE = {
    succeeded: "run_succeeded",
    failed: "run_failed",
    cancelled: "run_cancelled",
    outcome_uncertain: "run_outcome_uncertain",
    skipped: "run_skipped",
    missed: "run_missed",
} as const satisfies Record<AutomationTerminalState, string>;

function uninitializedEventRunChangeHint(run: AutomationRunItem): { workflowRun: WorkflowRunChangeHintV1 } | undefined {
    if (run.causeTriggerKind !== "pluginEvent" || run.triggerId === null) return undefined;
    return {
        workflowRun: {
            // The accepted snapshot write establishes the source artifact and audience together.
            summary: { sourceArtifactId: null, automationId: run.automationId, triggerId: run.triggerId },
            attentionChanged: true,
            previousCursor: null,
        },
    };
}

/** Cloud templates and pre-initialization refusals settle directly on the Automation row. */
function terminalWorkflowRunPublication(run: AutomationRunItem): {
    hint: ReturnType<typeof uninitializedEventRunChangeHint>;
} | null {
    if (run.cloudJobKind === 'workflow_template') {
        return { hint: { workflowRun: {
            summary: { sourceArtifactId: null, automationId: run.automationId },
            attentionChanged: true,
            previousCursor: null,
        } } };
    }
    return run.workflowAcceptedSnapshotEnvelope === null ? { hint: uninitializedEventRunChangeHint(run) } : null;
}

/** One non-content failure writer serves preclaim refusal and missing requester custody. */
export async function failAutomationRunWithoutContentInTx(params: Readonly<{
    tx: Tx; accountId: string; runId: string; previousState: WorkflowRunSummaryV1['state'];
    where: Prisma.AutomationRunWhereInput;
    errorCode: string; settleWorkflowCustody: boolean; now: Date; state?: 'skipped' | 'missed';
    /** This Home ends the Run by itself: no computer reports it, and the person didn't cause it just now. */
    tellPerson?: boolean;
}>): Promise<Readonly<{ changed: boolean; run: AutomationRunItem | null }>> {
    const { state = 'failed' } = params;
    const changed = await params.tx.automationRun.updateMany({ where: { ...params.where,
        id: params.runId, accountId: params.accountId, state: params.previousState }, data: {
        state, finishedAt: params.now, errorCode: params.errorCode, errorMessage: null,
        ...(params.settleWorkflowCustody ? { workflowCustodyState: 'settled' } : {}),
        revision: { increment: 1 }, updatedAt: params.now,
    } });
    if (changed.count !== 1) return { changed: false, run: null };
    const run = await applyAutomationRunTerminalEffectsTx({ tx: params.tx, accountId: params.accountId,
        runId: params.runId, previousState: params.previousState, state, now: params.now,
        eventPayload: { errorCode: params.errorCode } });
    // Direct Workflow Runs have no Automation terminal effects.
    if (run === null && params.settleWorkflowCustody) {
        await discardSettledWorkflowRunStartMaterialInTx(params.tx, [params.runId]);
    }
    // Only a Workflow has the page this news opens.
    if (params.tellPerson && run && run.workflowCustodyState !== null) {
        afterTx(params.tx, () => { void submitRunAlert({ accountId: params.accountId, runId: params.runId, updateKind: 'failed' }); });
    }
    return { changed: true, run };
}

/** A pre-snapshot terminal Run has no remaining Workflow execution to open. */
async function discardUnstartedWorkflowAdmissionsTx(tx: Tx, runs: readonly AutomationRunItem[]): Promise<void> {
    const ids = runs.filter(run => run.causeTriggerKind === 'pluginEvent' && run.workflowCustodyState === 'settled'
        && run.workflowAcceptedSnapshotEnvelope === null && run.attempt > 0).map(run => run.id);
    for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 3 })) {
        const holds = await tx.workflowRunInvocation.findMany({
            where: { ...workflowTriggerAdmissionSlotWhere, runId: { in: [...chunk] } },
            select: { id: true, runId: true },
        });
        if (holds.length === 0) continue;
        await tx.workflowRunInvocation.deleteMany({ where: { id: { in: holds.map(hold => hold.id) } } });
        await tx.workflowRunDataKeyEnvelope.deleteMany({ where: { runId: { in: holds.map(hold => hold.runId) } } });
    }
}

/**
 * Applies the incumbent Automation-facing consequences after one physical Run
 * reaches a terminal state. Workflow and one-shot recipes share this owner;
 * direct workflow Runs intentionally bypass it because they have no Automation.
 */
export async function applyAutomationRunTerminalEffectsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    runId: string;
    previousState: WorkflowRunSummaryV1['state'];
    state: AutomationTerminalState;
    now: Date;
    eventPayload?: Readonly<Record<string, unknown>>;
    socialPublicationUsage?: 'used' | 'unused' | 'pending_broker';
    prepareWorkflowReplyHandoff?: boolean;
    transitionCause?: Parameters<typeof emitAutomationRunTransition>[0]["transitionCause"];
    prefetchedRun?: AutomationRunItem | null;
    /** Known Automation concurrency cap from the caller's read; null proves no rule-cap wake can match. */
    automationMaxConcurrentRuns?: number | null;
}>): Promise<AutomationRunItem | null> {
    let run: AutomationRunItem | null;
    if (params.prefetchedRun !== undefined) {
        run = params.prefetchedRun;
    } else {
        const stored = await params.tx.automationRun.findFirst({
            where: { id: params.runId, accountId: params.accountId },
            select: automationRunItemSelect,
        });
        run = stored ? projectAutomationOriginRun(stored) : null;
    }
    if (
        !run
        || run.state !== params.state
    ) return null;

    if (run.workflowCustodyState === 'settled') {
        await discardSettledWorkflowRunStartMaterialInTx(params.tx, [run.id]);
    }
    await discardUnstartedWorkflowAdmissionsTx(params.tx, [run]);

    if (run.cloudJobKind === 'gsc_sync' || run.cloudJobKind === 'social_publish' || run.cloudJobKind === 'seo_crawl') {
        const socialUsage = params.socialPublicationUsage;
        const used = socialUsage === undefined
            ? params.state === 'succeeded' || (run.cloudJobKind === 'social_publish' && params.state === 'outcome_uncertain'
                && (run.errorCode === 'social_partial' || run.errorCode === 'social_outcome_unknown'))
            : socialUsage === 'used';
        await settleCloudGrowthOccurrenceUsageInTx(params.tx, run.id, run.accountId, used,
            socialUsage === 'pending_broker' ? 'stopped_social' : 'terminal');
    }

    if (decodeAutomationRunCause(run).kind === "conversation") {
        const awaiting = run.replyHandoffState === "awaitingResult";
        if (awaiting) {
            if (params.state === "succeeded" && params.prepareWorkflowReplyHandoff) {
                if (
                    typeof run.resultEnvelope !== "string"
                    || typeof run.replyContextEnvelope !== "string"
                    || typeof run.replyHandoffActionPluginId !== "string"
                    || typeof run.replyHandoffActionLocalId !== "string"
                    || typeof run.replyHandoffTargetMachineId !== "string"
                    || typeof run.replyHandoffTargetMachineInstallationId !== "string"
                    || typeof run.replyHandoffTargetMaterializationId !== "string"
                    || typeof run.replyHandoffId !== "string"
                ) {
                    throw new Error("Automation workflow reply handoff is invalid");
                }
                const suppressed = await readMachineAvailabilityStateInTx({
                    tx: params.tx,
                    accountId: params.accountId,
                    machineId: run.replyHandoffTargetMachineId,
                }) === "revoked";
                const replyHandoffState = suppressed ? "suppressed" : "ready";
                const replyHandoffDueAt = suppressed ? null : params.now;
                await params.tx.automationRun.update({
                    where: { id: run.id },
                    data: {
                        replyHandoffState,
                        replyHandoffDueAt,
                        updatedAt: params.now,
                    },
                    select: { id: true },
                });
                run = {
                    ...run,
                    replyHandoffState,
                    replyHandoffDueAt,
                    updatedAt: params.now,
                };
            } else if (params.state !== "succeeded") {
                await params.tx.automationRun.update({
                    where: { id: run.id },
                    data: {
                        replyHandoffState: "blocked",
                        replyHandoffDueAt: null,
                        updatedAt: params.now,
                    },
                    select: { id: true },
                });
                run = {
                    ...run,
                    replyHandoffState: "blocked",
                    replyHandoffDueAt: null,
                    updatedAt: params.now,
                };
            }
        }
    }

    await params.tx.automationRunEvent.create({
        data: {
            runId: run.id,
            ts: params.now,
            type: AUTOMATION_TERMINAL_EVENT_BY_STATE[params.state],
            payload: params.eventPayload ?? null,
        },
    });
    if (run.cloudJobKind === DEPLOYMENT_VERSION_EFFECT_CLOUD_JOB_KIND) return run;
    await advanceAutomationScheduleCursorAfterTerminalRunTx({
        tx: params.tx,
        run: run as AutomationRunItem,
        now: params.now,
    });
    await invalidateSessionReviewProjectionForRunInTx(params.tx, run);
    const publication = terminalWorkflowRunPublication(run);
    if (publication) {
        await markAccountProjectionChanges(params.tx, "account", new Map([[ `workflow-run:${run.id}`, [params.accountId] ]]),
            publication.hint);
    }
    const cursor = await markAutomationRunSummaryChangedTx(params.tx, {
        accountId: params.accountId,
        automationId: run.automationId,
        runId: run.id,
    });
    // One that ended while it waited may have had a computer kept for it.
    if (run.managedCreationId || params.previousState === 'queued') {
        await publishNextRunOfPresetComputerWakesInTx(params.tx, { accountId: params.accountId, runIds: [run.id], cursor });
    }
    const previousState = projectAutomationRunState(params.previousState);
    if (previousState === null) throw new Error('Automation Run state is unavailable');
    // A prior pause request still had Workflow custody even when this terminal
    // write also settled it.
    if (occupiesAutomationRuleSlot(params.previousState, 'pending') && params.automationMaxConcurrentRuns !== null) {
        await publishQueuedAutomationRuleMachineWakesInTx(params.tx, { accountId: params.accountId, automationId: run.automationId, cursor });
    }
    afterTx(params.tx, () => {
        if (previousState === 'queued' || readAutomationRunPresetPlacement(run)?.brokerRentalEndsAt !== undefined) {
            emitHostedPresetWake({ kind: 'run-stopped', runId: params.runId });
        }
        emitAutomationRunTransition({
            accountId: params.accountId,
            run: run as AutomationRunItem,
            previousState,
            cursor: cursor.resolveCursor(),
            ...(params.transitionCause ? { transitionCause: params.transitionCause } : {}),
        });
    });
    return run as AutomationRunItem;
}

export function readQueuedAutomationRunsForSupersessionTx(tx: Tx, accountId: string, triggerId: string) {
    return tx.automationRun.findMany({
        where: { accountId, triggerId, state: "queued" },
        select: automationRunItemSelect,
    });
}

/**
 * Supersedes every queued Run on a scoped latest-pending trigger in batches so
 * admission never performs O(N) per-row rereads, updates, or Session queries inside FOR UPDATE.
 */
export async function supersedeQueuedAutomationRunsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    triggerId: string;
    now: Date;
    pendingRows?: Awaited<ReturnType<typeof readQueuedAutomationRunsForSupersessionTx>>;
}>): Promise<ReadonlySet<string>> {
    const pendingRows = params.pendingRows
        ?? await readQueuedAutomationRunsForSupersessionTx(params.tx, params.accountId, params.triggerId);
    if (pendingRows.length === 0) return new Set();

    const runs = pendingRows.map((row) => {
        const run = projectAutomationOriginRun(row);
        if (!run) throw new Error("Stored Automation Run has invalid origin correspondence");
        return run;
    });

    const partitions = new Map<string, {
        ids: string[];
        settleCustody: boolean;
        blockReplyHandoff: boolean;
    }>();
    const needsReplyBlockedByRunId = new Set<string>();
    for (const run of runs) {
        const settleCustody = run.workflowCustodyState !== null;
        const blockReplyHandoff = decodeAutomationRunCause(run).kind === "conversation"
            && run.replyHandoffState === "awaitingResult";
        if (blockReplyHandoff) needsReplyBlockedByRunId.add(run.id);
        const key = `${settleCustody ? "1" : "0"}:${blockReplyHandoff ? "1" : "0"}`;
        let bucket = partitions.get(key);
        if (!bucket) {
            bucket = { ids: [], settleCustody, blockReplyHandoff };
            partitions.set(key, bucket);
        }
        bucket.ids.push(run.id);
    }

    for (const bucket of partitions.values()) {
        for (const ids of portableQueryChunks({ values: bucket.ids, bindingsPerValue: 1, fixedBindings: 10 })) {
            await params.tx.automationRun.updateMany({
                where: { id: { in: [...ids] }, accountId: params.accountId, state: "queued" },
                data: {
                    state: "skipped",
                    errorCode: "superseded_by_newer_occurrence",
                    finishedAt: params.now,
                    workflowCustodyState: bucket.settleCustody ? "settled" : null,
                    revision: { increment: 1 },
                    updatedAt: params.now,
                    ...(bucket.blockReplyHandoff
                        ? { replyHandoffState: "blocked", replyHandoffDueAt: null }
                        : {}),
                },
            });
        }
    }

    for (const chunk of portableQueryChunks({ values: runs, bindingsPerValue: 3 })) {
        await params.tx.automationRunEvent.createMany({
            data: chunk.map((run) => ({
                runId: run.id,
                ts: params.now,
                type: AUTOMATION_TERMINAL_EVENT_BY_STATE.skipped,
            })),
        });
    }

    const seenReviewSessionIds = new Set<string>();
    const settledRuns: AutomationRunItem[] = [];
    const workflowRunEntityRecipients = new Map<string, readonly string[]>();
    let workflowRunChangeHint: ReturnType<typeof uninitializedEventRunChangeHint>;
    for (const run of runs) {
        const settledRun: AutomationRunItem = {
            ...run,
            state: "skipped",
            errorCode: "superseded_by_newer_occurrence",
            finishedAt: params.now,
            workflowCustodyState: run.workflowCustodyState !== null ? "settled" : null,
            revision: run.revision + 1,
            updatedAt: params.now,
            ...(needsReplyBlockedByRunId.has(run.id)
                ? { replyHandoffState: "blocked" as const, replyHandoffDueAt: null }
                : {}),
        };
        settledRuns.push(settledRun);
        const reviewSessionId = getSessionReviewProjectionIdForRun(settledRun);
        if (reviewSessionId !== null && !seenReviewSessionIds.has(reviewSessionId)) {
            seenReviewSessionIds.add(reviewSessionId);
            await invalidateSessionReviewProjectionForRunInTx(params.tx, settledRun);
        }
        if (settledRun.workflowAcceptedSnapshotEnvelope === null) {
            workflowRunEntityRecipients.set(`workflow-run:${settledRun.id}`, [params.accountId]);
            workflowRunChangeHint ??= uninitializedEventRunChangeHint(settledRun);
        }
    }
    await discardUnstartedWorkflowAdmissionsTx(params.tx, settledRuns);
    await advanceAutomationScheduleCursorsAfterTerminalRunsTx({
        tx: params.tx,
        runs: settledRuns,
        now: params.now,
    });
    if (workflowRunEntityRecipients.size > 0) {
        await markAccountProjectionChanges(params.tx, "account", workflowRunEntityRecipients, workflowRunChangeHint);
    }
    const summaryCursors = await markAutomationRunSummariesChangedTx(params.tx, {
        accountId: params.accountId,
        runs: settledRuns.map((settledRun) => ({
            automationId: settledRun.automationId,
            runId: settledRun.id,
        })),
    });
    await publishNextRunOfPresetComputerWakesInTx(params.tx, { accountId: params.accountId,
        runIds: settledRuns.map(run => run.id), cursor: summaryCursors.get(settledRuns[0]!.id)! });
    for (const settledRun of settledRuns) {
        const cursor = summaryCursors.get(settledRun.id)!;
        afterTx(params.tx, () => {
            emitAutomationRunTransition({
                accountId: params.accountId,
                run: settledRun,
                previousState: "queued",
                cursor: cursor.resolveCursor(),
            });
        });
    }
    return seenReviewSessionIds;
}

/**
 * Applies incumbent Automation-facing terminal effects across a batch of
 * already-transitioned physical Runs so bulk invalidation never executes O(N)
 * per-row rereads, events, schedule-cursor updates, or summary writes.
 */
export async function applyBatchAutomationRunTerminalEffectsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    state: Exclude<AutomationTerminalState, "succeeded">;
    now: Date;
    entries: readonly Readonly<{
        run: AutomationRunItem;
        previousState: WorkflowRunSummaryV1['state'];
    }>[];
}>): Promise<void> {
    if (params.entries.length === 0) return;

    const settledRuns = params.entries.map((entry) => entry.run);
    for (const chunk of portableQueryChunks({ values: settledRuns, bindingsPerValue: 3 })) {
        await params.tx.automationRunEvent.createMany({
            data: chunk.map((run) => ({
                runId: run.id,
                ts: params.now,
                type: AUTOMATION_TERMINAL_EVENT_BY_STATE[params.state],
            })),
        });
    }

    await advanceAutomationScheduleCursorsAfterTerminalRunsTx({
        tx: params.tx,
        runs: settledRuns,
        now: params.now,
    });

    const seenReviewSessionIds = new Set<string>();
    const projectionGroups = new Map<string, {
        recipients: Map<string, readonly string[]>;
        hint: ReturnType<typeof uninitializedEventRunChangeHint>;
    }>();
    for (const run of settledRuns) {
        const reviewSessionId = getSessionReviewProjectionIdForRun(run);
        if (reviewSessionId !== null && !seenReviewSessionIds.has(reviewSessionId)) {
            seenReviewSessionIds.add(reviewSessionId);
            await invalidateSessionReviewProjectionForRunInTx(params.tx, run);
        }
        const publication = terminalWorkflowRunPublication(run);
        if (publication) {
            const { hint } = publication;
            const groupKey = hint ? `${run.automationId}:${hint.workflowRun.summary?.triggerId ?? ''}` : '';
            let group = projectionGroups.get(groupKey);
            if (!group) {
                group = { recipients: new Map(), hint };
                projectionGroups.set(groupKey, group);
            }
            group.recipients.set(`workflow-run:${run.id}`, [params.accountId]);
        }
    }
    for (const group of projectionGroups.values()) {
        await markAccountProjectionChanges(params.tx, "account", group.recipients, group.hint);
    }

    const summaryCursors = await markAutomationRunSummariesChangedTx(params.tx, {
        accountId: params.accountId,
        runs: settledRuns.map((run) => ({
            automationId: run.automationId,
            runId: run.id,
        })),
    });

    const freedSlotAutomations = new Map<string, { resolveCursor(): number }>();
    for (const entry of params.entries) {
        if (occupiesAutomationRuleSlot(entry.previousState, 'pending')) {
            const cursor = summaryCursors.get(entry.run.id);
            if (cursor) freedSlotAutomations.set(entry.run.automationId, cursor);
        }
    }
    for (const [automationId, cursor] of freedSlotAutomations) {
        await publishQueuedAutomationRuleMachineWakesInTx(params.tx, {
            accountId: params.accountId,
            automationId,
            cursor,
        });
    }

    const transitions = params.entries.map((entry) => {
        const previousState = projectAutomationRunState(entry.previousState);
        if (previousState === null) throw new Error('Automation Run state is unavailable');
        return {
            run: entry.run,
            previousState,
            cursor: summaryCursors.get(entry.run.id)!,
        };
    });
    afterTx(params.tx, () => {
        for (const transition of transitions) {
            if (transition.previousState === 'queued') {
                emitHostedPresetWake({ kind: 'run-stopped', runId: transition.run.id });
            }
            emitAutomationRunTransition({
                accountId: params.accountId,
                run: transition.run,
                previousState: transition.previousState,
                cursor: transition.cursor.resolveCursor(),
            });
        }
    });
}
