import {
    AutomationSessionLifecycleEventSchema,
    type AutomationSessionLifecycleEvent,
} from '@happier-dev/protocol/automations/automationSessionLifecycle';
import type { AutomationRunLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationRunLifecycle';
import type { AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { createCanonicalJsonSigningInput } from '@happier-dev/protocol/crypto/canonicalJson';
import { parseAutomationStoredWorkflowDefinitionRecipeV2 } from '@happier-dev/protocol/automations/automationWorkflowRecipeV2';

import type { Prisma } from "@prisma/client";
import { parseStoredSessionTurnFacts } from "@/app/session/turns/parseSessionTurnState";
import { workflowRunSqlIdentifier } from "@/app/workflows/workflowRunAttention";
import { resolveWorkflowRunAccessInTx } from "@/app/workflows/workflowRunAccess";
import { resolveDbSqlDialect } from "@/config/databaseProvider";
import type { Tx } from "@/storage/inTx";
import { getDbProviderFromEnv, prismaRuntime } from "@/storage/prisma";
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
    originRunAccountId: string | null;
    visitedRunIds: ReadonlySet<string>;
    triggerIdByRunId: ReadonlyMap<string, string>;
    parentByRunId: ReadonlyMap<string, string | null>;
    sessionLifecycleEvents: ReadonlySet<AutomationSessionLifecycleEvent>;
}>;

export type PreloadedAutomationRunCauseRow = Readonly<{ id: string }>
    & Prisma.AutomationRunGetPayload<{ select: typeof automationRunCauseSelect }>;

const automationRunCauseGraphSelect = {
    id: true,
    accountId: true,
    originKind: true,
    triggerId: true,
    causeKind: true,
    causeTriggerKind: true,
    causeSessionLifecycleEvent: true,
    causeSourceSessionId: true,
    causeSourceTurnId: true,
    causeOriginRunId: true,
    causeRunLifecycleEvidenceJson: true,
    causeActionEvidenceJson: true,
} satisfies Prisma.AutomationRunSelect;

type CauseGraphRow = Readonly<{
    id: string;
    accountId?: string;
    originKind: string;
    triggerId: string | null;
    causeKind: string | null;
    causeTriggerKind: string | null;
    causeSessionLifecycleEvent: string | null;
    causeSourceSessionId: string | null;
    causeSourceTurnId: string | null;
    causeOriginRunId: string | null;
    causeRunLifecycleEvidenceJson: string | null;
    causeActionEvidenceJson: string | null;
    resolvedByCte?: true;
    resolvedSessionOriginRunId?: string | null;
    resolvedTurnInitiator?: string | null;
    resolvedTurnWorkDepth?: number | null;
    resolvedTurnWorkflowInvocationJson?: string | null;
}>;

let validSessionLifecycleEvents: ReadonlySet<string> | undefined;

function readValidSessionLifecycleEvent(value: string | null): AutomationSessionLifecycleEvent {
    if (value === null) throw new Error("Automation Run cause has no causeSessionLifecycleEvent");
    validSessionLifecycleEvents ??= new Set<string>(AutomationSessionLifecycleEventSchema.options);
    if (!validSessionLifecycleEvents.has(value)) {
        throw new Error(`Automation Run cause has invalid causeSessionLifecycleEvent: ${value}`);
    }
    return value as AutomationSessionLifecycleEvent;
}

function parseRunLifecycleParentRunId(rawJson: string | null): string | null {
    if (rawJson === null) throw new Error("Automation Run cause has no causeRunLifecycleEvidenceJson");
    const parsed = JSON.parse(rawJson) as {
        originRunId?: unknown;
        source?: { kind?: unknown; runId?: unknown };
    };
    if (typeof parsed?.originRunId === "string" && parsed.originRunId.length > 0) {
        return parsed.originRunId;
    }
    if (
        parsed?.source?.kind === "workflow_run"
        && typeof parsed.source.runId === "string"
        && parsed.source.runId.length > 0
    ) {
        return parsed.source.runId;
    }
    return null;
}

function parseActionParentRunId(rawJson: string | null): string | null {
    if (rawJson === null) throw new Error("Automation Run cause has no causeActionEvidenceJson");
    const parsed = JSON.parse(rawJson) as { originRunId?: unknown };
    return typeof parsed?.originRunId === "string" && parsed.originRunId.length > 0
        ? parsed.originRunId
        : null;
}

function causeChainDialect() {
    return resolveDbSqlDialect(getDbProviderFromEnv(process.env, "postgres"));
}

function causeSqlEnum(
    enumType: "AutomationRunCauseKind" | "AutomationTriggerKind" | "AutomationSessionLifecycleEvent",
    value: string,
): Prisma.Sql {
    return causeChainDialect() === "postgres"
        ? prismaRuntime.sql`CAST(${value} AS ${workflowRunSqlIdentifier(enumType)})`
        : prismaRuntime.sql`${value}`;
}

function causeJsonText(column: Prisma.Sql, path: readonly string[]): Prisma.Sql {
    const dialect = causeChainDialect();
    if (dialect === "sqlite") {
        const jsonPath = `$.${path.join(".")}`;
        return prismaRuntime.sql`CASE WHEN json_valid(${column}) AND json_type(${column}, ${jsonPath}) = 'text' THEN json_extract(${column}, ${jsonPath}) ELSE NULL END`;
    }
    if (dialect === "mysql") {
        const jsonPath = `$.${path.join(".")}`;
        return prismaRuntime.sql`CASE WHEN JSON_VALID(${column}) AND JSON_TYPE(JSON_EXTRACT(${column}, ${jsonPath})) = 'STRING' THEN JSON_UNQUOTE(JSON_EXTRACT(${column}, ${jsonPath})) ELSE NULL END`;
    }
    const pgPath = `{${path.join(",")}}`;
    return prismaRuntime.sql`CASE WHEN jsonb_typeof(${column}::jsonb #> ${pgPath}::text[]) = 'string' THEN (${column}::jsonb #>> ${pgPath}::text[]) ELSE NULL END`;
}

async function fetchCauseGraphSubtreeCteTx(
    tx: Tx,
    seedRunIds: readonly string[],
): Promise<Map<string, CauseGraphRow>> {
    const fetchedById = new Map<string, CauseGraphRow>();
    const id = workflowRunSqlIdentifier;
    const triggerKind = causeSqlEnum("AutomationRunCauseKind", "trigger");
    const sessionLifecycleKind = causeSqlEnum("AutomationTriggerKind", "sessionLifecycle");
    const runLifecycleKind = causeSqlEnum("AutomationTriggerKind", "runLifecycle");
    const actionKind = causeSqlEnum("AutomationTriggerKind", "action");
    const sessionArchivedEvent = causeSqlEnum("AutomationSessionLifecycleEvent", "sessionArchived");
    const sessionStartedEvent = causeSqlEnum("AutomationSessionLifecycleEvent", "sessionStarted");

    for (const chunk of portableQueryChunks({ values: seedRunIds, bindingsPerValue: 1, fixedBindings: 64 })) {
        const rows = await tx.$queryRaw<Array<Omit<CauseGraphRow, "resolvedByCte">>>(prismaRuntime.sql`
            WITH RECURSIVE ancestors(id) AS (
                SELECT r.${id("id")}
                FROM ${id("AutomationRun")} r
                WHERE r.${id("id")} IN (${prismaRuntime.join([...chunk])})
                UNION
                SELECT
                    CASE
                        WHEN r.${id("originKind")} = 'automation'
                            AND r.${id("causeKind")} = ${triggerKind}
                            AND r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                            AND r.${id("causeSessionLifecycleEvent")} = ${sessionArchivedEvent}
                            THEN r.${id("causeOriginRunId")}
                        WHEN r.${id("originKind")} = 'automation'
                            AND r.${id("causeKind")} = ${triggerKind}
                            AND r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                            AND r.${id("causeSessionLifecycleEvent")} = ${sessionStartedEvent}
                            THEN s.${id("originRunId")}
                        WHEN r.${id("originKind")} = 'automation'
                            AND r.${id("causeKind")} = ${triggerKind}
                            AND r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                            AND r.${id("causeSourceTurnId")} IS NOT NULL
                            AND t.${id("initiator")} = 'workflow'
                            AND t.${id("workflowInvocationJson")} IS NOT NULL
                            THEN NULLIF(${causeJsonText(prismaRuntime.sql`t.${id("workflowInvocationJson")}`, ["runId"])}, '')
                        WHEN r.${id("originKind")} = 'automation'
                            AND r.${id("causeKind")} = ${triggerKind}
                            AND r.${id("causeTriggerKind")} = ${runLifecycleKind}
                            AND r.${id("causeRunLifecycleEvidenceJson")} IS NOT NULL
                            THEN COALESCE(
                                NULLIF(${causeJsonText(prismaRuntime.sql`r.${id("causeRunLifecycleEvidenceJson")}`, ["originRunId"])}, ''),
                                CASE
                                    WHEN ${causeJsonText(prismaRuntime.sql`r.${id("causeRunLifecycleEvidenceJson")}`, ["source", "kind"])} = 'workflow_run'
                                        THEN NULLIF(${causeJsonText(prismaRuntime.sql`r.${id("causeRunLifecycleEvidenceJson")}`, ["source", "runId"])}, '')
                                    ELSE NULL
                                END
                            )
                        WHEN r.${id("originKind")} = 'automation'
                            AND r.${id("causeKind")} = ${triggerKind}
                            AND r.${id("causeTriggerKind")} = ${actionKind}
                            AND r.${id("causeActionEvidenceJson")} IS NOT NULL
                            THEN NULLIF(${causeJsonText(prismaRuntime.sql`r.${id("causeActionEvidenceJson")}`, ["originRunId"])}, '')
                        ELSE NULL
                    END AS id
                FROM ancestors a
                JOIN ${id("AutomationRun")} r ON r.${id("id")} = a.id
                LEFT JOIN ${id("Session")} s
                    ON r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                    AND r.${id("causeSessionLifecycleEvent")} = ${sessionStartedEvent}
                    AND s.${id("id")} = r.${id("causeSourceSessionId")}
                LEFT JOIN ${id("SessionTurn")} t
                    ON r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                    AND r.${id("causeSessionLifecycleEvent")} NOT IN (${sessionArchivedEvent}, ${sessionStartedEvent})
                    AND r.${id("causeSourceTurnId")} IS NOT NULL
                    AND t.${id("sessionId")} = r.${id("causeSourceSessionId")}
                    AND t.${id("turnId")} = r.${id("causeSourceTurnId")}
                WHERE a.id IS NOT NULL
            )
            SELECT
                r.${id("id")} AS ${id("id")},
                r.${id("accountId")} AS ${id("accountId")},
                r.${id("originKind")} AS ${id("originKind")},
                r.${id("triggerId")} AS ${id("triggerId")},
                r.${id("causeKind")} AS ${id("causeKind")},
                r.${id("causeTriggerKind")} AS ${id("causeTriggerKind")},
                r.${id("causeSessionLifecycleEvent")} AS ${id("causeSessionLifecycleEvent")},
                r.${id("causeSourceSessionId")} AS ${id("causeSourceSessionId")},
                r.${id("causeSourceTurnId")} AS ${id("causeSourceTurnId")},
                r.${id("causeOriginRunId")} AS ${id("causeOriginRunId")},
                r.${id("causeRunLifecycleEvidenceJson")} AS ${id("causeRunLifecycleEvidenceJson")},
                r.${id("causeActionEvidenceJson")} AS ${id("causeActionEvidenceJson")},
                s.${id("originRunId")} AS ${id("resolvedSessionOriginRunId")},
                t.${id("initiator")} AS ${id("resolvedTurnInitiator")},
                t.${id("workDepth")} AS ${id("resolvedTurnWorkDepth")},
                t.${id("workflowInvocationJson")} AS ${id("resolvedTurnWorkflowInvocationJson")}
            FROM ancestors a
            JOIN ${id("AutomationRun")} r ON r.${id("id")} = a.id
            LEFT JOIN ${id("Session")} s
                ON r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                AND r.${id("causeSessionLifecycleEvent")} = ${sessionStartedEvent}
                AND s.${id("id")} = r.${id("causeSourceSessionId")}
            LEFT JOIN ${id("SessionTurn")} t
                ON r.${id("causeTriggerKind")} = ${sessionLifecycleKind}
                AND r.${id("causeSessionLifecycleEvent")} NOT IN (${sessionArchivedEvent}, ${sessionStartedEvent})
                AND r.${id("causeSourceTurnId")} IS NOT NULL
                AND t.${id("sessionId")} = r.${id("causeSourceSessionId")}
                AND t.${id("turnId")} = r.${id("causeSourceTurnId")}
        `);
        for (const row of rows) {
            fetchedById.set(row.id, { ...row, resolvedByCte: true });
        }
    }
    return fetchedById;
}

/**
 * Walks immutable Run cause links via a single dialect-neutral recursive CTE
 * (with zero giant action-union Zod parsing), keeping exact cycle protection
 * and host-stamped turn causality semantics.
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
    const knownRowsById = new Map<string, CauseGraphRow>(
        preloadedRuns.map((run) => [run.id, run] as const),
    );
    const queriedMissingIds = new Set<string>();
    const supportsRecursiveCte = typeof tx.$queryRaw === "function";
    let frontier = [...new Set(initialRunIds)];

    while (frontier.length > 0) {
        const batch = frontier.filter((id) => !visitedRunIds.has(id));
        if (batch.length === 0) break;
        for (const id of batch) visitedRunIds.add(id);

        const missingIds: string[] = [];
        for (const id of batch) {
            if (!knownRowsById.has(id) && !queriedMissingIds.has(id)) {
                missingIds.push(id);
            }
        }
        if (missingIds.length > 0) {
            for (const id of missingIds) queriedMissingIds.add(id);
            if (supportsRecursiveCte) {
                const fetched = await fetchCauseGraphSubtreeCteTx(tx, missingIds);
                for (const [id, row] of fetched) {
                    if (!knownRowsById.has(id)) knownRowsById.set(id, row);
                }
            } else if (missingIds.length === 1) {
                const single = await tx.automationRun.findUnique({
                    where: { id: missingIds[0]! },
                    select: automationRunCauseGraphSelect,
                });
                if (single) knownRowsById.set(single.id, single);
            } else {
                for (const chunk of portableQueryChunks({ values: missingIds, bindingsPerValue: 1, fixedBindings: 1 })) {
                    const found = await tx.automationRun.findMany({
                        where: { id: { in: [...chunk] } },
                        select: automationRunCauseGraphSelect,
                    });
                    for (const row of found) knownRowsById.set(row.id, row);
                }
            }
        }

        const nextFrontier = new Set<string>();
        const pendingTurnLookups: Array<Readonly<{ runId: string; sessionId: string; turnId: string }>> = [];
        const pendingSessionLookups: Array<Readonly<{ runId: string; sessionId: string }>> = [];

        for (const id of batch) {
            const run = knownRowsById.get(id);
            if (!run) continue;
            if (run.originKind === "direct") {
                parentByRunId.set(run.id, null);
                continue;
            }
            if (run.originKind !== "automation" || run.causeKind === null) {
                throw new Error("Automation Run has invalid origin correspondence");
            }
            if (run.causeKind === "manual") {
                parentByRunId.set(run.id, null);
                continue;
            }
            if (run.causeKind === "conversation") {
                if (run.triggerId !== null) triggerIdByRunId.set(run.id, run.triggerId);
                parentByRunId.set(run.id, null);
                continue;
            }
            if (run.triggerId === null) throw new Error("Automation Run cause has no triggerId");
            triggerIdByRunId.set(run.id, run.triggerId);

            if (run.causeTriggerKind === "sessionLifecycle") {
                const event = readValidSessionLifecycleEvent(run.causeSessionLifecycleEvent);
                if (run.causeSourceSessionId === null) {
                    throw new Error("Automation Run cause has no causeSourceSessionId");
                }
                sessionLifecycleEvents.add(event);
                if (event === "sessionArchived") {
                    const nextId = run.causeOriginRunId ?? null;
                    parentByRunId.set(run.id, nextId);
                    if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
                } else if (event === "sessionStarted") {
                    if (run.resolvedByCte) {
                        const nextId = run.resolvedSessionOriginRunId ?? null;
                        parentByRunId.set(run.id, nextId);
                        if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
                    } else {
                        pendingSessionLookups.push({ runId: run.id, sessionId: run.causeSourceSessionId });
                    }
                } else if (run.causeSourceTurnId !== null) {
                    if (run.resolvedByCte) {
                        const nextId = run.resolvedTurnInitiator === "workflow"
                            ? (parseStoredSessionTurnFacts({
                                initiator: run.resolvedTurnInitiator,
                                workDepth: Number(run.resolvedTurnWorkDepth ?? 0),
                                workflowInvocationJson: run.resolvedTurnWorkflowInvocationJson ?? null,
                            }).workflowInvocation?.runId ?? null)
                            : null;
                        parentByRunId.set(run.id, nextId);
                        if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
                    } else {
                        pendingTurnLookups.push({
                            runId: run.id,
                            sessionId: run.causeSourceSessionId,
                            turnId: run.causeSourceTurnId,
                        });
                    }
                } else {
                    parentByRunId.set(run.id, null);
                }
            } else if (run.causeTriggerKind === "runLifecycle") {
                const nextId = parseRunLifecycleParentRunId(run.causeRunLifecycleEvidenceJson);
                parentByRunId.set(run.id, nextId);
                if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
            } else if (run.causeTriggerKind === "action") {
                const nextId = parseActionParentRunId(run.causeActionEvidenceJson);
                parentByRunId.set(run.id, nextId);
                if (nextId !== null && !visitedRunIds.has(nextId)) nextFrontier.add(nextId);
            } else if (run.causeTriggerKind === "schedule" || run.causeTriggerKind === "pluginEvent") {
                parentByRunId.set(run.id, null);
            } else {
                throw new Error("Automation trigger cause has no valid trigger kind");
            }
        }

        if (pendingTurnLookups.length > 0) {
            const uniqueTurnKeys = [...new Map(pendingTurnLookups.map((item) => [
                JSON.stringify([item.sessionId, item.turnId]),
                { sessionId: item.sessionId, turnId: item.turnId },
            ] as const)).values()];
            const originByTurnKey = new Map<string, string | null>();
            for (const chunk of portableQueryChunks({ values: uniqueTurnKeys, bindingsPerValue: 2, fixedBindings: 1 })) {
                const turns = await tx.sessionTurn.findMany({
                    where: { OR: chunk.map((key) => ({ sessionId: key.sessionId, turnId: key.turnId })) },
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
            const uniqueSessionIds = [...new Set(pendingSessionLookups.map((item) => item.sessionId))];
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

    const originRunAccountId = initialRunIds.length === 1
        ? knownRowsById.get(initialRunIds[0]!)?.accountId ?? null
        : null;
    return { originRunAccountId, visitedRunIds, triggerIdByRunId, parentByRunId, sessionLifecycleEvents };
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
    originRunAccountId: string | null;
    triggerIds: ReadonlySet<string>;
    runIds: ReadonlySet<string>;
    sessionLifecycleEvents: ReadonlySet<AutomationSessionLifecycleEvent>;
}>> {
    const roots = originRunIds === null
        ? []
        : typeof originRunIds === "string"
            ? [originRunIds]
            : originRunIds;
    if (roots.length === 0) {
        return { originRunAccountId: null, triggerIds: new Set(), runIds: new Set(), sessionLifecycleEvents: new Set() };
    }
    const graph = await readAutomationRunCauseGraphTx(tx, roots);
    return {
        originRunAccountId: graph.originRunAccountId,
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
