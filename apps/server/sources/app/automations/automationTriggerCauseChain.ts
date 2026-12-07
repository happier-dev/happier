import type { AutomationRunLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationRunLifecycle';
import type { AutomationSessionLifecycleEvent } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import type { Prisma } from "@prisma/client";
import { parseStoredSessionTurnFacts } from "@/app/session/turns/parseSessionTurnState";
import { resolveWorkflowRunAccessInTx } from "@/app/workflows/workflowRunAccess";
import type { Tx } from "@/storage/inTx";
import { portableQueryChunks } from "@/storage/portableQueryChunks";

import { automationRunCauseSelect } from "./automationPersistenceSelect";
import { decodeAutomationRunCause, isAutomationCauseRow } from "./automationRunCauseCodec";

/** A signed Machine publisher can report only its own admitted Run origin. */
export async function isAutomationOriginRunPublisherTx(tx: Tx, params: Readonly<{
    accountId: string; machineId: string; runId: string;
    requireCurrentScopeEnd?: boolean;
}>): Promise<boolean> {
    if (!await resolveWorkflowRunAccessInTx(tx, { actorAccountId: params.accountId, runId: params.runId })) return false;
    const run = await tx.automationRun.findFirst({ where: { id: params.runId,
        assignments: { some: { machineId: params.machineId } } }, select: { id: true, automationId: true, state: true, executionInputEnvelope: true,
            ...automationRunCauseSelect } });
    if (!run) return false;
    if (!params.requireCurrentScopeEnd) return true;
    if (run.state === 'cancelled' || run.state === 'interrupted' || run.state === 'failed') return false;
    const cause = decodeAutomationRunCause(run);
    // Other FIN Actions retain their existing semantics. Only persisted
    // archive/terminal sources carry the scope-end effect obligation.
    if (cause?.kind !== 'trigger' || (cause.triggerKind !== 'sessionLifecycle' && cause.triggerKind !== 'runLifecycle')) return true;
    if (cause.triggerKind === 'sessionLifecycle' && cause.evidence.event !== 'sessionArchived'
        || cause.triggerKind === 'runLifecycle' && cause.evidence.condition !== 'terminal') return true;
    if (!isAutomationCauseRow(run)) return false;
    const trigger = await tx.automationTrigger.findFirst({ where: { id: cause.triggerId, automationId: run.automationId,
        revision: cause.triggerRevision, kind: cause.triggerKind, enabled: true, deletedAt: null,
        automation: { accountId: params.accountId, enabled: true, deletedAt: null } },
        select: { sourceRunId: true, sourceRunMachineId: true,
            automation: { select: { templateCiphertext: true } } } });
    if (!trigger) return false;
    const recipe = parseAutomationStoredWorkflowDefinitionRecipeV2(trigger.automation.templateCiphertext);
    // Admission copies this exact stored receipt, including opaque ciphertext.
    // Replacing it retires the old effect; Home never decrypts or infers content
    // equivalence from independently resealed envelopes.
    if (recipe.kind !== 'available'
        || run.executionInputEnvelope !== createCanonicalJsonSigningInput(recipe.recipe.workflow)) return false;
    // Accepted intent settles the FIN leaf, not the pending native operation.
    // The immutable occurrence remains authoritative even after budget use.
    if (cause.triggerKind === 'sessionLifecycle') {
        if (cause.evidence.event !== 'sessionArchived') return false;
        const source = await tx.session.findUnique({ where: { id: cause.evidence.sourceSessionId },
            select: { archivedAt: true } });
        return source?.archivedAt?.getTime() === cause.occurredAt;
    }
    if (cause.evidence.condition !== 'terminal' || trigger.sourceRunId !== cause.evidence.source.runId) return false;
    if (cause.evidence.source.kind === 'workflow_run') {
        return trigger.sourceRunMachineId === null
            && await resolveWorkflowRunAccessInTx(tx, { actorAccountId: params.accountId, runId: cause.evidence.source.runId }) !== null;
    }
    if (trigger.sourceRunMachineId !== cause.evidence.source.machineId) return false;
    if (!await tx.machine.findFirst({ where: { id: cause.evidence.source.machineId, accountId: params.accountId,
        revokedAt: null, replacedByMachineId: null }, select: { id: true } })) return false;
    return !cause.evidence.source.sessionId || await tx.session.findFirst({ where: {
        id: cause.evidence.source.sessionId, accountId: params.accountId }, select: { id: true } }) !== null;
}

async function sessionOriginRunIdTx(tx: Tx, source: Readonly<{
    sourceSessionId: string;
    sourceTurnId?: string;
    event: AutomationSessionLifecycleOccurrenceEvidenceV1["event"];
    originRunId?: string;
}>): Promise<string | null> {
    if (source.event === "sessionArchived") return source.originRunId ?? null;
    if (source.sourceTurnId !== undefined) {
        const turn = await tx.sessionTurn.findUnique({
            where: { sessionId_turnId: { sessionId: source.sourceSessionId, turnId: source.sourceTurnId } },
            select: { initiator: true, workDepth: true, workflowInvocationJson: true },
        });
        // A later user turn is an independent cause, even in a Run-created Session.
        if (!turn || turn.initiator !== "workflow") return null;
        return parseStoredSessionTurnFacts(turn).workflowInvocation?.runId ?? null;
    }
    // Creation origin proves Session birth, not who caused a later archive.
    if (source.event !== "sessionStarted") return null;
    const session = await tx.session.findUnique({
        where: { id: source.sourceSessionId }, select: { originRunId: true },
    });
    return session?.originRunId ?? null;
}

type CauseGraph = Readonly<{
    visitedRunIds: ReadonlySet<string>;
    triggerIdByRunId: ReadonlyMap<string, string>;
    parentByRunId: ReadonlyMap<string, string | null>;
    sessionLifecycleEvents: ReadonlySet<AutomationSessionLifecycleEvent>;
}>;

export type PreloadedAutomationRunCauseRow = Readonly<{ id: string }>
    & Prisma.AutomationRunGetPayload<{ select: typeof automationRunCauseSelect }>;

/**
 * Walks immutable Run cause links level-by-level in O(D) batched queries across
 * all supplied root IDs, keeping cycle protection and exact host-stamped turn
 * causality semantics.
 */
async function readAutomationRunCauseGraphTx(
    tx: Tx,
    initialRunIds: readonly string[],
    preloadedRuns: readonly PreloadedAutomationRunCauseRow[] = [],
): Promise<CauseGraph> {
    const visitedRunIds = new Set<string>();
    const triggerIdByRunId = new Map<string, string>();
    const parentByRunId = new Map<string, string | null>();
    const sessionLifecycleEvents = new Set<AutomationSessionLifecycleEvent>();
    const preloadedById = new Map(preloadedRuns.map(run => [run.id, run] as const));
    let frontier = [...new Set(initialRunIds)];

    while (frontier.length > 0) {
        const batch = frontier.filter(id => !visitedRunIds.has(id));
        if (batch.length === 0) break;
        for (const id of batch) visitedRunIds.add(id);

        const runs: PreloadedAutomationRunCauseRow[] = [];
        const missingIds: string[] = [];
        for (const id of batch) {
            const preloaded = preloadedById.get(id);
            if (preloaded) runs.push(preloaded);
            else missingIds.push(id);
        }
        if (missingIds.length === 1) {
            const single = await tx.automationRun.findUnique({
                where: { id: missingIds[0]! },
                select: { id: true, ...automationRunCauseSelect },
            });
            if (single) runs.push(single);
        } else if (missingIds.length > 1) {
            for (const chunk of portableQueryChunks({ values: missingIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                runs.push(...await tx.automationRun.findMany({
                    where: { id: { in: [...chunk] } },
                    select: { id: true, ...automationRunCauseSelect },
                }));
            }
        }

        const nextFrontier = new Set<string>();
        const pendingTurnLookups: Array<Readonly<{ runId: string; sessionId: string; turnId: string }>> = [];
        const pendingSessionLookups: Array<Readonly<{ runId: string; sessionId: string }>> = [];

        for (const run of runs) {
            const cause = decodeAutomationRunCause(run);
            if (cause !== null && cause.kind !== "manual" && cause.triggerId !== undefined) {
                triggerIdByRunId.set(run.id, cause.triggerId);
            }
            if (cause?.kind === "trigger" && cause.triggerKind === "sessionLifecycle") {
                const evidence = cause.evidence;
                sessionLifecycleEvents.add(evidence.event);
                if (evidence.event === "sessionArchived") {
                    const nextId = evidence.originRunId ?? null;
                    parentByRunId.set(run.id, nextId);
                    if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
                } else if ("sourceTurnId" in evidence && evidence.sourceTurnId !== undefined) {
                    pendingTurnLookups.push({
                        runId: run.id,
                        sessionId: evidence.sourceSessionId,
                        turnId: evidence.sourceTurnId,
                    });
                } else if (evidence.event === "sessionStarted") {
                    pendingSessionLookups.push({ runId: run.id, sessionId: evidence.sourceSessionId });
                } else {
                    parentByRunId.set(run.id, null);
                }
            } else if (cause?.kind === "trigger" && cause.triggerKind === "runLifecycle") {
                const nextId = cause.evidence.originRunId
                    ?? (cause.evidence.source.kind === "workflow_run" ? cause.evidence.source.runId : null);
                parentByRunId.set(run.id, nextId);
                if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
            } else if (cause?.kind === "trigger" && cause.triggerKind === "action") {
                const nextId = cause.evidence.originRunId ?? null;
                parentByRunId.set(run.id, nextId);
                if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
            } else {
                parentByRunId.set(run.id, null);
            }
        }

        if (pendingTurnLookups.length > 0) {
            const uniqueTurnKeys = [...new Map(pendingTurnLookups.map(item => [
                JSON.stringify([item.sessionId, item.turnId]),
                { sessionId: item.sessionId, turnId: item.turnId },
            ] as const)).values()];
            const originByTurnKey = new Map<string, string | null>();
            for (const chunk of portableQueryChunks({ values: uniqueTurnKeys, bindingsPerValue: 2, fixedBindings: 1 })) {
                const turns = await tx.sessionTurn.findMany({
                    where: { OR: chunk.map(key => ({ sessionId: key.sessionId, turnId: key.turnId })) },
                    select: { sessionId: true, turnId: true, initiator: true, workDepth: true, workflowInvocationJson: true },
                });
                for (const turn of turns) {
                    const key = JSON.stringify([turn.sessionId, turn.turnId]);
                    const nextId = turn.initiator === "workflow"
                        ? (parseStoredSessionTurnFacts(turn).workflowInvocation?.runId ?? null)
                        : null;
                    originByTurnKey.set(key, nextId);
                }
            }
            for (const lookup of pendingTurnLookups) {
                const nextId = originByTurnKey.get(JSON.stringify([lookup.sessionId, lookup.turnId])) ?? null;
                parentByRunId.set(lookup.runId, nextId);
                if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
            }
        }

        if (pendingSessionLookups.length > 0) {
            const uniqueSessionIds = [...new Set(pendingSessionLookups.map(item => item.sessionId))];
            const originBySessionId = new Map<string, string | null>();
            for (const chunk of portableQueryChunks({ values: uniqueSessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                const sessions = await tx.session.findMany({
                    where: { id: { in: [...chunk] } },
                    select: { id: true, originRunId: true },
                });
                for (const session of sessions) {
                    originBySessionId.set(session.id, session.originRunId ?? null);
                }
            }
            for (const lookup of pendingSessionLookups) {
                const nextId = originBySessionId.get(lookup.sessionId) ?? null;
                parentByRunId.set(lookup.runId, nextId);
                if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
            }
        }

        frontier = [...nextFrontier];
    }

    return { visitedRunIds, triggerIdByRunId, parentByRunId, sessionLifecycleEvents };
}

/**
 * Reads causality from immutable Run causes and exact host-stamped turn facts.
 * Both lifecycle admission owners use this before reserving an occurrence.
 * Nothing is copied to another registry or persisted as a parallel chain.
 */
export async function readAutomationRunCauseChainTx(
    tx: Tx,
    originRunIds: string | null | readonly string[],
): Promise<Readonly<{
    triggerIds: ReadonlySet<string>;
    runIds: ReadonlySet<string>;
    sessionLifecycleEvents: ReadonlySet<AutomationSessionLifecycleEvent>;
}>> {
    const roots = originRunIds === null
        ? []
        : typeof originRunIds === "string"
            ? [originRunIds]
            : originRunIds;
    if (roots.length === 0) return { triggerIds: new Set(), runIds: new Set(), sessionLifecycleEvents: new Set() };
    const graph = await readAutomationRunCauseGraphTx(tx, roots);
    return {
        triggerIds: new Set(graph.triggerIdByRunId.values()),
        runIds: graph.visitedRunIds,
        sessionLifecycleEvents: graph.sessionLifecycleEvents,
    };
}

/**
 * Resolves each root Run's exact ancestor trigger IDs in one batched O(D) cause-graph read.
 */
export async function readAutomationRunOriginTriggerIdsByRunIdTx(
    tx: Tx,
    originRunIds: readonly string[],
    preloadedRuns: readonly PreloadedAutomationRunCauseRow[] = [],
): Promise<ReadonlyMap<string, ReadonlySet<string>>> {
    const result = new Map<string, ReadonlySet<string>>();
    if (originRunIds.length === 0) return result;
    const uniqueRoots = [...new Set(originRunIds)];
    const graph = await readAutomationRunCauseGraphTx(tx, uniqueRoots, preloadedRuns);
    for (const root of uniqueRoots) {
        const triggerIds = new Set<string>();
        const visited = new Set<string>();
        let current: string | null = root;
        while (current !== null && !visited.has(current)) {
            visited.add(current);
            const triggerId = graph.triggerIdByRunId.get(current);
            if (triggerId !== undefined) triggerIds.add(triggerId);
            current = graph.parentByRunId.get(current) ?? null;
        }
        result.set(root, triggerIds);
    }
    return result;
}

export async function readAutomationLifecycleOriginRunIdTx(tx: Tx, occurrence:
    AutomationSessionLifecycleOccurrenceEvidenceV1 | AutomationRunLifecycleOccurrenceEvidenceV1,
    originRunId?: string,
): Promise<string | null> {
    return originRunId ?? (occurrence.kind === "sessionLifecycle"
        ? await sessionOriginRunIdTx(tx, occurrence)
        : occurrence.originRunId ?? (occurrence.source.kind === "workflow_run" ? occurrence.source.runId : null));
}

export async function readAutomationOriginTriggerIdsTx(tx: Tx, occurrence:
    AutomationSessionLifecycleOccurrenceEvidenceV1 | AutomationRunLifecycleOccurrenceEvidenceV1,
    originRunId?: string,
): Promise<ReadonlySet<string>> {
    const runId = await readAutomationLifecycleOriginRunIdTx(tx, occurrence, originRunId);
    return (await readAutomationRunCauseChainTx(tx, runId)).triggerIds;
}
