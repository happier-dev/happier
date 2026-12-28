import type { AutomationSessionLifecycleTriggerStatus } from '@happier-dev/protocol/automations/automationTriggerProjectionV1';
import type { AutomationRun as StoredAutomationRun } from '@prisma/client';

import { db } from "@/storage/db";
import type { Tx } from "@/storage/inTx";
import { AutomationRunState as StoredAutomationRunState, prismaRuntime } from "@/storage/prisma";
import { workflowRunSqlEnumList, workflowRunSqlIdentifier } from "@/app/workflows/workflowRunAttention";

import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import { AUTOMATION_SESSION_LIFECYCLE_TERMINAL_NO_RUN_ACTIONS } from "./automationSessionLifecycleTerminalTruth";
import { decodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";
import {
    projectAutomationOccurrenceState,
    isTerminalAutomationRunState,
    type AutomationTriggerSummarySource,
} from "./automationTypes";

type SessionLifecycleTrigger = AutomationTriggerSummarySource['triggers'][number] & Readonly<{
    kind: "sessionLifecycle";
}>;

type LifecycleStatusRun = Pick<StoredAutomationRun,
    "id" | "state" | "triggerId" | "causeSessionLifecycleEvent" | "causeSourceSessionId" | "causeSourceTurnId"
>;

function lifecycleTriggers(automations: readonly AutomationTriggerSummarySource[]) {
    return automations.flatMap((automation) => automation.triggers.flatMap((trigger) => (
        trigger.kind === "sessionLifecycle"
            ? [{
                automation,
                trigger: trigger as SessionLifecycleTrigger,
                stored: decodeAutomationSessionLifecycleConfiguration(trigger),
            }]
            : []
    )));
}

function sourceKey(sessionId: string, turnId: string): string {
    return JSON.stringify([sessionId, turnId]);
}

function admittedStatus(
    run: LifecycleStatusRun,
): AutomationSessionLifecycleTriggerStatus {
    if (isTerminalAutomationRunState(run.state)) return { state: "finished", runId: run.id };
    return projectAutomationOccurrenceState(run.state) === "running"
        ? { state: "running", runId: run.id }
        : { state: "triggered", runId: run.id };
}

/** Batch-derived lifecycle status from the source facts, budget, and latest immutable Run. */
export async function loadAutomationSessionLifecycleStatusProjections(params: Readonly<{
    automations: readonly AutomationTriggerSummarySource[];
    tx?: Tx;
}>): Promise<ReadonlyMap<string, ReadonlyMap<string, AutomationSessionLifecycleTriggerStatus>>> {
    const client = params.tx ?? db;
    const candidates = lifecycleTriggers(params.automations);
    const result = new Map<string, Map<string, AutomationSessionLifecycleTriggerStatus>>();
    for (const automation of params.automations) result.set(automation.id, new Map());
    if (candidates.length === 0) return result;

    const currentTurnCandidates = candidates.filter(({ stored }) => (
        stored.definition.policy.kind === "currentTurn"
    ));
    const id = workflowRunSqlIdentifier;
    const applicableRunStates = Object.values(StoredAutomationRunState)
        .filter((state) => projectAutomationOccurrenceState(state) !== null);
    const hasCurrentTurnCandidates = currentTurnCandidates.length > 0;
    const runPages: LifecycleStatusRun[][] = [];
    for (const page of automationPortableQueryChunks({
        values: candidates,
        bindingsPerValue: hasCurrentTurnCandidates ? 4 : 1,
        fixedBindings: applicableRunStates.length,
    })) {
        const triggerIds = page.map(({ trigger }) => trigger.id);
        const pageCurrentTurn = page.filter(({ stored }) => stored.definition.policy.kind === "currentTurn");
        const pageNonCurrentTurnIds = page
            .filter(({ stored }) => stored.definition.policy.kind !== "currentTurn")
            .map(({ trigger }) => trigger.id);
        const narrowingArms = [
            ...(pageNonCurrentTurnIds.length > 0
                ? [prismaRuntime.sql`r.${id("triggerId")} IN (${prismaRuntime.join(pageNonCurrentTurnIds)})`]
                : []),
            ...pageCurrentTurn.map(({ trigger, stored }) => prismaRuntime.sql`(r.${id("triggerId")} = ${trigger.id}
                AND r.${id("causeSourceSessionId")} = ${stored.definition.sourceSessionId}
                AND r.${id("causeSourceTurnId")} = ${stored.definition.policy.kind === "currentTurn" ? stored.definition.policy.sourceTurnId : ""})`),
        ];
        const currentTurnFilter = pageCurrentTurn.length > 0
            ? prismaRuntime.sql` AND (${prismaRuntime.join(narrowingArms, " OR ")})`
            : prismaRuntime.empty;
        runPages.push(await client.$queryRaw<LifecycleStatusRun[]>(prismaRuntime.sql`
            SELECT ${id("id")}, ${id("state")}, ${id("triggerId")}, ${id("causeSessionLifecycleEvent")},
                ${id("causeSourceSessionId")}, ${id("causeSourceTurnId")}
            FROM (
                SELECT r.${id("id")}, r.${id("state")}, r.${id("triggerId")}, r.${id("causeSessionLifecycleEvent")},
                    r.${id("causeSourceSessionId")}, r.${id("causeSourceTurnId")},
                    ROW_NUMBER() OVER (PARTITION BY r.${id("triggerId")}
                        ORDER BY r.${id("createdAt")} DESC, r.${id("id")} DESC) AS ${id("lifecycleStatusRank")}
                FROM ${id("AutomationRun")} r
                WHERE r.${id("causeKind")} = 'trigger' AND r.${id("causeTriggerKind")} = 'sessionLifecycle'
                    AND r.${id("state")} IN (${workflowRunSqlEnumList("AutomationRunState", applicableRunStates)})
                    AND r.${id("triggerId")} IN (${prismaRuntime.join(triggerIds)})${currentTurnFilter}
            ) ranked
            WHERE ranked.${id("lifecycleStatusRank")} = 1
        `));
    }

    const latestRunByTrigger = new Map<string, LifecycleStatusRun>();
    for (const run of runPages.flat()) {
        if (run.triggerId !== null) latestRunByTrigger.set(run.triggerId, run);
    }

    // Identify which currentTurn triggers still require session, receipt, or turn rows.
    // Triggers with an active (non-terminal) bound Run settle immediately without reading Session/Turn tables.
    const boundRunByTriggerId = new Map<string, LifecycleStatusRun>();
    const sessionCheckCandidates: typeof currentTurnCandidates = [];
    for (const candidate of currentTurnCandidates) {
        const { trigger, stored } = candidate;
        const definition = stored.definition;
        const latestRun = latestRunByTrigger.get(trigger.id);
        const boundRun = latestRun
            && stored.remainingOccurrences === 0
            && latestRun.causeSourceSessionId === definition.sourceSessionId
            && latestRun.causeSourceTurnId === (definition.policy.kind === "currentTurn" ? definition.policy.sourceTurnId : undefined)
            && definition.events.some((event) => event === latestRun.causeSessionLifecycleEvent)
            ? latestRun
            : undefined;
        if (boundRun) {
            boundRunByTriggerId.set(trigger.id, boundRun);
            if (!isTerminalAutomationRunState(boundRun.state)) continue;
        }
        sessionCheckCandidates.push(candidate);
    }

    const sourceSessionIds = [...new Set(sessionCheckCandidates.flatMap(({ stored }) => (
        stored.definition.sourceSessionId ? [stored.definition.sourceSessionId] : []
    )))];
    const existingSessions = new Set<string>();
    for (const page of automationPortableQueryChunks({ values: sourceSessionIds, bindingsPerValue: 1 })) {
        const rows = await client.session.findMany({
            where: { id: { in: [...page] } },
            select: { id: true },
        });
        for (const session of rows) existingSessions.add(session.id);
    }

    // Deduplicate (sessionId, turnId) pairs for currentTurn triggers whose session exists and have no bound Run.
    const uniqueTurnPairs = new Map<string, Readonly<{ sessionId: string; turnId: string }>>();
    for (const { trigger, stored } of sessionCheckCandidates) {
        if (boundRunByTriggerId.has(trigger.id)) continue;
        const sessionId = stored.definition.sourceSessionId;
        if (!sessionId || !existingSessions.has(sessionId) || stored.definition.policy.kind !== "currentTurn") continue;
        const turnId = stored.definition.policy.sourceTurnId;
        const key = sourceKey(sessionId, turnId);
        if (!uniqueTurnPairs.has(key)) uniqueTurnPairs.set(key, { sessionId, turnId });
    }

    const buildSessionTurnGroups = (pairs: readonly Readonly<{ sessionId: string; turnId: string }>[]) => {
        const bySession = new Map<string, string[]>();
        for (const pair of pairs) {
            const list = bySession.get(pair.sessionId);
            if (list) list.push(pair.turnId);
            else bySession.set(pair.sessionId, [pair.turnId]);
        }
        return [...bySession.entries()].map(([sessionId, turnIds]) => (
            turnIds.length === 1
                ? { sessionId, turnId: turnIds[0]! }
                : { sessionId, turnId: { in: turnIds } }
        ));
    };

    const receiptStatusBySource = new Map<string, AutomationSessionLifecycleTriggerStatus>();
    const pairList = [...uniqueTurnPairs.values()];
    for (const page of automationPortableQueryChunks({
        values: pairList,
        bindingsPerValue: 2,
        fixedBindings: 4,
    })) {
        const groups = buildSessionTurnGroups(page);
        const receipts = await client.sessionTurnMutationReceipt.findMany({
            where: {
                action: { in: [...AUTOMATION_SESSION_LIFECYCLE_TERMINAL_NO_RUN_ACTIONS] },
                decision: "applied",
                ...(groups.length === 1 ? groups[0]! : { OR: groups }),
            },
            select: { id: true, sessionId: true, turnId: true, action: true },
            orderBy: [{ appliedAt: "asc" }, { id: "asc" }],
        });
        for (const receipt of receipts) {
            if (receipt.turnId === null) continue;
            const status = receipt.action === "fail"
                ? { state: "sourceFailed", runId: null } as const
                : { state: "sourceCancelled", runId: null } as const;
            const key = sourceKey(receipt.sessionId, receipt.turnId);
            if (!receiptStatusBySource.has(key)) receiptStatusBySource.set(key, status);
        }
    }

    const remainingTurnPairs = pairList.filter(
        (pair) => !receiptStatusBySource.has(sourceKey(pair.sessionId, pair.turnId)),
    );
    const turnByKey = new Map<string, string>();
    for (const page of automationPortableQueryChunks({ values: remainingTurnPairs, bindingsPerValue: 2 })) {
        const groups = buildSessionTurnGroups(page);
        const turns = await client.sessionTurn.findMany({
            where: groups.length === 1 ? groups[0]! : { OR: groups },
            select: { sessionId: true, turnId: true, status: true },
        });
        for (const turn of turns) {
            turnByKey.set(sourceKey(turn.sessionId, turn.turnId), turn.status);
        }
    }

    for (const { automation, trigger, stored } of candidates) {
        const perTrigger = result.get(automation.id)!;
        const definition = stored.definition;
        const latestRun = latestRunByTrigger.get(trigger.id);
        // An exact-turn trigger has exactly one occurrence, so its status may
        // only report a Run the current registration produced. The Run's
        // stored trigger revision cannot decide that: every trigger write
        // advances it, including the pause/resume and unrelated editor saves
        // that keep the registration and its produced Run. The canonical
        // registration facts are the ones the trigger writer itself uses.
        // Selection and Event edits preserve the stored policy budget; only
        // changing the policy starts a new budget.
        const boundRun = definition.policy.kind !== "currentTurn"
            ? latestRun
            : boundRunByTriggerId.get(trigger.id);
        if (boundRun && !isTerminalAutomationRunState(boundRun.state)) {
            perTrigger.set(trigger.id, admittedStatus(boundRun));
            continue;
        }
        if (definition.policy.kind === 'currentTurn' && !existingSessions.has(definition.sourceSessionId!)) {
            perTrigger.set(trigger.id, { state: "sourceUnavailable", runId: null });
            continue;
        }
        if (definition.policy.kind === "currentTurn") {
            const key = sourceKey(definition.sourceSessionId!, definition.policy.sourceTurnId);
            // An admitted Run for this exact source turn is the genuine
            // outcome of the occurrence the trigger selected. Terminal source
            // truth describes the turn, not the Run, so it must not replace a
            // Run this trigger really produced from that same failure or
            // cancellation.
            if (boundRun) {
                perTrigger.set(trigger.id, admittedStatus(boundRun));
                continue;
            }
            const receiptStatus = receiptStatusBySource.get(key);
            if (receiptStatus) {
                perTrigger.set(trigger.id, receiptStatus);
                continue;
            }
            const turnStatus = turnByKey.get(key);
            if (turnStatus === "failed") perTrigger.set(trigger.id, { state: "sourceFailed", runId: null });
            else if (turnStatus === "cancelled") perTrigger.set(trigger.id, { state: "sourceCancelled", runId: null });
            else if (turnStatus === "completed" || (turnStatus === "in_progress" && stored.remainingOccurrences === 0)) {
                // Any Run this registration produced was already reported
                // above, so a completed turn reaching here finished without
                // one: the trigger was inert, disabled, or its Event
                // unselected at settlement.
                perTrigger.set(trigger.id, { state: "finished", runId: null });
            } else if (turnStatus === "in_progress") {
                perTrigger.set(trigger.id, !automation.enabled || !trigger.enabled
                    ? { state: "paused", runId: null }
                    : { state: "waiting", runId: null });
            } else perTrigger.set(trigger.id, { state: "sourceUnavailable", runId: null });
            continue;
        }
        if (stored.remainingOccurrences === 0) {
            perTrigger.set(trigger.id, { state: "finished", runId: latestRun?.id ?? null });
        } else if (!automation.enabled || !trigger.enabled) {
            perTrigger.set(trigger.id, { state: "paused", runId: null });
        } else {
            perTrigger.set(trigger.id, { state: "waiting", runId: null });
        }
    }
    return result;
}
