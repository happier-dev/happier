import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import { hasEnabledAutomationSessionLifecycleDemandInTx, readAutomationSessionLifecycleCandidatesInTx, type AutomationSessionLifecycleSourceFacts, type SessionLifecycleCandidateRow } from './automationSessionLifecycleSubjects';
import { AutomationRunCauseSchema } from '@happier-dev/protocol/automations/run-cause';
import { AutomationSessionLifecycleOccurrenceEvidenceV1Schema, deriveAutomationOccurrenceKeyV1, type AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { matchesAutomationSessionLifecycleFilter, snapshotAutomationSessionLifecyclePolicy } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { type SessionTurnFactsV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { parseStoredSessionTurnFacts } from "@/app/session/turns/parseSessionTurnState";
import { afterTx, inReadSnapshot, inTx, type Tx } from "@/storage/inTx";
import { decodeSessionStoredContent } from '@/storage/sessionMachineStoredContent';
import { getDbProviderFromEnv } from "@/storage/prisma";
import { db } from '@/storage/db';
import { log } from '@/utils/logging/log';
import { timeWebLatencyPhase } from '@/utils/webLatencyTrace';

import { emitAutomationSourceStatusUpdated } from "./automationChangePublisher";
import {
    admitAutomationRunsTx,
    type AutomationRunAdmissionRequest,
    type AutomationRunAdmissionResult,
} from "./automationRunAdmissionService";
import { decodeAutomationSessionLifecycleConfiguration } from "./automationSessionLifecycleConfigurationCodec";
import { portableQueryChunks as automationPortableQueryChunks } from "@/storage/portableQueryChunks";
import { readAutomationLifecycleOriginRunIdTx, readAutomationRunCauseChainTx } from "./automationTriggerCauseChain";
import { resolveAutomationPresetPoolSelections, type AutomationPresetPoolSelection } from './automationPresetPoolSelection';
import type { SessionInitialTriggerAdmissionV1 } from '@happier-dev/protocol/sessions/creation/sessionInitialTriggerAdmissionV1';

export type SessionLifecyclePoolTransport = Pick<Parameters<typeof resolveAutomationPresetPoolSelections>[0], 'io' | 'forwardRpcForUser'>;
export type SessionLifecyclePoolSelections = ReadonlyMap<string, ReadonlyMap<string, AutomationPresetPoolSelection>>;

/** Prepare possible existing trigger targets outside the Session write transaction. Membership stays authoritative in that transaction. */
export async function prepareSessionLifecyclePoolSelections(params: Readonly<{
    sessionId: string;
    event: SessionLifecycleOccurrence['event'];
    transport: SessionLifecyclePoolTransport;
}>): Promise<SessionLifecyclePoolSelections> {
    const candidates = await inReadSnapshot(async tx => {
        const session = await tx.session.findUnique({ where: { id: params.sessionId } }).then(row => row && decodeSessionStoredContent(row));
        if (!session) return [];
        const [{ rows }] = await readAutomationSessionLifecycleCandidatesInTx(tx, [session]);
        return rows;
    });
    const byAccount = new Map<string, Array<{ automationId: string; requestKey: string }>>();
    for (const row of candidates) {
        const requests = byAccount.get(row.automation.accountId) ?? [];
        requests.push({ automationId: row.automationId, requestKey: `${row.id}:${params.sessionId}:${params.event}` });
        byAccount.set(row.automation.accountId, requests);
    }
    const selections = new Map<string, ReadonlyMap<string, AutomationPresetPoolSelection>>();
    for (const [accountId, requests] of byAccount) {
        selections.set(accountId, await resolveAutomationPresetPoolSelections({ accountId, requests, ...params.transport }));
    }
    return selections;
}

/** A newborn row has no persisted source identity yet. Preflight possible audience triggers and the exact prepared birth definitions. */
export async function prepareNewbornSessionLifecyclePoolSelections(params: Readonly<{
    accountId: string;
    audienceAccountIds: readonly string[];
    initialTriggers: readonly SessionInitialTriggerAdmissionV1[];
    requestKey: string;
    transport: SessionLifecyclePoolTransport;
}>): Promise<SessionLifecyclePoolSelections> {
    const accounts = [...new Set([params.accountId, ...params.audienceAccountIds])];
    const rows = (await Promise.all(automationPortableQueryChunks({ values: accounts, bindingsPerValue: 1,
        fixedBindings: 2 }).map(accountIds => db.automationTrigger.findMany({
        where: { kind: 'sessionLifecycle', deletedAt: null,
            automation: { accountId: { in: [...accountIds] }, deletedAt: null } },
        select: { id: true, automationId: true, automation: { select: { accountId: true } } },
    })))).flat();
    type Request = Parameters<typeof resolveAutomationPresetPoolSelections>[0]['requests'][number];
    const requestsByAccount = new Map<string, Request[]>();
    for (const row of rows) {
        const requests = requestsByAccount.get(row.automation.accountId) ?? [];
        requests.push({ automationId: row.automationId, requestKey: `${params.requestKey}:${row.id}` });
        requestsByAccount.set(row.automation.accountId, requests);
    }
    for (const admission of params.initialTriggers) {
        const requests = requestsByAccount.get(params.accountId) ?? [];
        requests.push({ automationId: admission.automationId, requestKey: `${params.requestKey}:${admission.automationId}`,
            executionRecipe: admission.executionRecipe });
        requestsByAccount.set(params.accountId, requests);
    }
    const selections = new Map<string, ReadonlyMap<string, AutomationPresetPoolSelection>>();
    for (const [accountId, requests] of requestsByAccount) {
        selections.set(accountId, await resolveAutomationPresetPoolSelections({ accountId, requests, ...params.transport }));
    }
    return selections;
}

export type SessionLifecycleAdmissionResult = Readonly<{
    triggerId: string;
    result: AutomationRunAdmissionResult;
}>;

type SessionLifecycleOccurrence = AutomationSessionLifecycleOccurrenceEvidenceV1;
type ParentTurnOccurrence = Extract<SessionLifecycleOccurrence, {
    event: "parentTurnStarted" | "parentTurnCompleted" | "parentTurnFailed" | "parentTurnCancelled";
}>;
type SessionLifecycleAdmissionSource =
    | { occurrence: ParentTurnOccurrence; sourceTurnFacts: SessionTurnFactsV1 }
    | { occurrence: Exclude<SessionLifecycleOccurrence, ParentTurnOccurrence>; sourceTurnFacts?: never };

export function buildLifecycleCause(params: Readonly<{
    triggerId: string;
    triggerRevision: number;
    definition: ReturnType<typeof decodeAutomationSessionLifecycleConfiguration>["definition"];
    occurrence: SessionLifecycleOccurrence;
    sourceProjectId?: string | null;
}>) {
    const { occurrence } = params;
    const normalizedSourceProjectId = typeof params.sourceProjectId === "string" && params.sourceProjectId.trim().length > 0
        ? params.sourceProjectId.trim()
        : undefined;
    const cause = AutomationRunCauseSchema.parse({
        kind: "trigger",
        triggerId: params.triggerId,
        triggerRevision: params.triggerRevision,
        triggerKind: "sessionLifecycle",
        occurrenceKey: deriveAutomationOccurrenceKeyV1({
            triggerId: params.triggerId,
            evidence: occurrence,
        }),
        occurredAt: occurrence.occurredAt,
        evidence: {
            event: occurrence.event,
            sourceSessionId: occurrence.sourceSessionId,
            ...(occurrence.event === "sessionArchived" && occurrence.originRunId !== undefined
                ? { originRunId: occurrence.originRunId } : {}),
            ...("sourceTurnId" in occurrence && occurrence.sourceTurnId !== undefined
                ? { sourceTurnId: occurrence.sourceTurnId } : {}),
            ...(occurrence.event === "userActionRequired"
                ? {
                    requestId: occurrence.requestId,
                    requestKind: occurrence.requestKind,
                    ...(occurrence.facts?.attentionKind !== undefined
                        ? { attentionKind: occurrence.facts.attentionKind }
                        : {}),
                    ...(normalizedSourceProjectId !== undefined
                        ? { sourceProjectId: normalizedSourceProjectId }
                        : {}),
                }
                : {}),
            policy: snapshotAutomationSessionLifecyclePolicy(params.definition.policy),
        },
    });
    if (cause.kind !== "trigger" || cause.triggerKind !== "sessionLifecycle") {
        throw new Error("Session lifecycle cause codec returned the wrong cause arm");
    }
    return cause;
}

function selectsLifecycleEvent(row: SessionLifecycleCandidateRow, event: SessionLifecycleOccurrence["event"]): boolean {
    return row.enabled && row.automation.enabled
        && decodeAutomationSessionLifecycleConfiguration(row).definition.events.includes(event);
}

function isTerminalLifecycleEvent(event: SessionLifecycleOccurrence["event"]): boolean {
    return event === "parentTurnCompleted" || event === "parentTurnFailed" || event === "parentTurnCancelled";
}

/**
 * A consumed occurrence that produced no Run still changes the trigger status
 * every Automation reader projects, and admission's own publication cannot
 * carry it because there is no Run. Reuse the incumbent Automation change and
 * content-free invalidation rather than inventing a budget event: the
 * authenticated Automation query stays the only reader of what changed.
 */
async function publishNoRunBudgetConsumptionTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    automationIds: ReadonlySet<string>;
}>): Promise<void> {
    for (const automationId of params.automationIds) {
        const cursor = await markAccountChanged(params.tx, {
            accountId: params.accountId,
            kind: "automation",
            entityId: automationId,
        });
        afterTx(params.tx, () => {
            emitAutomationSourceStatusUpdated({ accountId: params.accountId, cursor: cursor.resolveCursor() });
        });
    }
}

/**
 * Canonical Session lifecycle membership, bounded-consumption, and cause owner.
 * The caller composes this inside the Session fact's incumbent transaction.
 */
export async function admitSessionLifecycleAutomationRunsTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    sourceSession: AutomationSessionLifecycleSourceFacts;
    recipientAccountIds: readonly string[];
    presetPoolSelections?: SessionLifecyclePoolSelections;
    providerLimited?: boolean;
} & SessionLifecycleAdmissionSource>): Promise<ReadonlyArray<SessionLifecycleAdmissionResult>> {
    const launchProfileId = params.sourceSession.launchProfileDigest;
    const occurrence = AutomationSessionLifecycleOccurrenceEvidenceV1Schema.parse(launchProfileId
        ? { ...params.occurrence, facts: { ...params.occurrence.facts, launchProfileId } }
        : params.occurrence);
    const providerLimitOccurrence = params.providerLimited && occurrence.event === "parentTurnFailed"
        ? { ...occurrence, event: "usageLimitOrAuthFailed", signalId: occurrence.sourceTurnId } as const
        : null;
    if (occurrence.event === "sessionIdle"
        && !await hasEnabledAutomationSessionLifecycleDemandInTx(params.tx, occurrence.event)) return [];
    return timeWebLatencyPhase(`automation.sessionLifecycle.admit.${occurrence.event}`, async () => {
        let admitPrimary = true;
        let resolvedOriginRunId: string | null | undefined;
        if (occurrence.event === "parentTurnStarted" || occurrence.event === "parentTurnCompleted" || occurrence.event === "parentTurnFailed"
            || occurrence.event === "parentTurnCancelled") {
            // These immutable facts come from the Turn written by this transaction.
            const initiator = params.sourceTurnFacts?.initiator;
            admitPrimary = initiator === "user" || initiator === "agent_session";
            if (!admitPrimary && providerLimitOccurrence === null) return [];
            // A user or agent_session turn is never workflow-originated, so we already proved originRunId === null.
            resolvedOriginRunId = null;
        }
        if (occurrence.event === "userActionRequired") {
            // A pending main-turn request can only be awaiting the user while its
            // exact host-stamped parent turn is still the Session's live turn. A
            // missing, already terminalized, or superseded turn is stale publisher
            // truth arriving late, not a new occurrence: it must bind to no turn,
            // admit no Run, and consume no trigger budget.
            const sourceTurn = await params.tx.sessionTurn.findUnique({
                where: {
                    sessionId_turnId: {
                        sessionId: occurrence.sourceSessionId,
                        turnId: occurrence.sourceTurnId,
                    },
                },
                select: { status: true, initiator: true, workDepth: true, workflowInvocationJson: true },
            });
            if (sourceTurn?.status !== "in_progress") return [];
            resolvedOriginRunId = sourceTurn.initiator === "workflow"
                ? parseStoredSessionTurnFacts(sourceTurn).workflowInvocation?.runId ?? null
                : null;
            const sourceSession = await params.tx.session.findUnique({
                where: { id: occurrence.sourceSessionId },
                select: { latestTurnId: true },
            });
            if (sourceSession?.latestTurnId !== occurrence.sourceTurnId) return [];
        }
        const [{ source, rows: candidates }] = await readAutomationSessionLifecycleCandidatesInTx(params.tx, [params.sourceSession]);
        const rows = occurrence.event === "sessionIdle"
            ? candidates.filter(row => selectsLifecycleEvent(row, occurrence.event)) : candidates;
        if (rows.length === 0) return [];
        const admitForAccount = async (tx: Tx, accountId: string, accountRows: readonly SessionLifecycleCandidateRow[]) => {
            const providerLimitRows = providerLimitOccurrence === null ? []
                : accountRows.filter(row => selectsLifecycleEvent(row, providerLimitOccurrence.event));
            // An account's specific failure must be considered before its
            // general terminal event can expire a current-turn trigger.
            const providerLimitAdmissions = providerLimitOccurrence !== null && providerLimitRows.length > 0
                ? await admitSessionLifecycleCandidatesTx({
                    ...params, tx, accountId, occurrence: providerLimitOccurrence, rows: providerLimitRows,
                    sourceProjectId: params.sourceSession.projectKey,
                    resolvedOriginRunId: params.sourceTurnFacts?.initiator === "workflow"
                        ? params.sourceTurnFacts.workflowInvocation?.runId ?? null : null,
                }) : [];
            if (!admitPrimary) return providerLimitAdmissions;
            const primaryAdmissions = await admitSessionLifecycleCandidatesTx({
                ...params, tx, accountId, occurrence, resolvedOriginRunId, rows: accountRows,
                sourceProjectId: params.sourceSession.projectKey,
            });
            return [...providerLimitAdmissions, ...primaryAdmissions];
        };

        const rowsByAccount = new Map<string, SessionLifecycleCandidateRow[]>();
        for (const row of rows) {
            const accountId = row.automation.accountId;
            const accountRows = rowsByAccount.get(accountId);
            if (accountRows) accountRows.push(row);
            else rowsByAccount.set(accountId, [row]);
        }
        const ownRows = rowsByAccount.get(params.accountId) ?? [];
        rowsByAccount.delete(params.accountId);
        if (rowsByAccount.size > 0) {
            const recipients = new Set(params.recipientAccountIds);
            afterTx(params.tx, () => {
                void (async () => { for (const [accountId, accountRows] of rowsByAccount) {
                    await inTx(async tx => {
                        if (!recipients.has(accountId)) {
                            const access = await resolveSessionAccessForOperation(tx, {
                                accountId, sessionId: source.sessionId, capability: 'readTranscript',
                                authentication: backgroundDeliveryAuthentication(),
                            });
                            if (access.status !== 'allowed') return;
                        }
                        await admitForAccount(tx, accountId, accountRows);
                    });
                } })().catch(error => log({ module: 'automation-session-lifecycle', level: 'error' },
                    'Session lifecycle recipient admission failed after source commit', error));
            });
        }
        return ownRows.length === 0 ? [] : admitForAccount(params.tx, params.accountId, ownRows);
    });
}

type LockedScopedTriggerState = Readonly<{
    revision: number;
    remainingOccurrences: number | null;
}>;

/**
 * Lock all candidate scoped triggers in sorted ID order in one batched operation
 * (1 SQL query on PostgreSQL via FOR NO KEY UPDATE, or 1 batched updateMany + findMany
 * on SQLite/MySQL) instead of 2 serial queries per trigger.
 */
async function lockScopedAutomationTriggersBatchInTx(
    tx: Tx,
    accountId: string,
    triggerIds: readonly string[],
): Promise<ReadonlyMap<string, LockedScopedTriggerState>> {
    const sortedIds = [...new Set(triggerIds)].sort();
    const lockedById = new Map<string, LockedScopedTriggerState>();
    if (sortedIds.length === 0) return lockedById;

    const provider = getDbProviderFromEnv(process.env, "postgres");
    if (provider === "postgres" && typeof tx.$queryRawUnsafe === "function") {
        const rows = await tx.$queryRawUnsafe<Array<{
            id: string;
            revision: number;
            remainingOccurrences: number | null;
        }>>(
            'SELECT t."id", t."revision", t."remainingOccurrences" FROM "AutomationTrigger" t INNER JOIN "Automation" a ON a."id" = t."automationId" WHERE t."id" = ANY($1::text[]) AND a."accountId" = $2 AND a."scopeSessionId" IS NOT NULL ORDER BY t."id" FOR NO KEY UPDATE OF t',
            sortedIds,
            accountId,
        );
        for (const row of rows) {
            lockedById.set(row.id, {
                revision: row.revision,
                remainingOccurrences: row.remainingOccurrences,
            });
        }
        return lockedById;
    }

    for (const chunk of automationPortableQueryChunks({ values: sortedIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const locked = await tx.automationTrigger.updateMany({
            where: { id: { in: [...chunk] }, automation: { accountId, scopeSessionId: { not: null } } },
            data: { revision: { increment: 0 } },
        });
        if (locked.count === 0) continue;
        const rows = await tx.automationTrigger.findMany({
            where: { id: { in: [...chunk] }, automation: { accountId, scopeSessionId: { not: null } } },
            select: { id: true, revision: true, remainingOccurrences: true },
        });
        for (const row of rows) {
            lockedById.set(row.id, {
                revision: row.revision,
                remainingOccurrences: row.remainingOccurrences,
            });
        }
    }
    return lockedById;
}

async function admitSessionLifecycleCandidatesTx(params: Readonly<{
    tx: Tx;
    accountId: string;
    occurrence: SessionLifecycleOccurrence;
    sourceProjectId?: string | null;
    resolvedOriginRunId?: string | null;
    rows: readonly SessionLifecycleCandidateRow[];
    presetPoolSelections?: SessionLifecyclePoolSelections;
}>): Promise<ReadonlyArray<SessionLifecycleAdmissionResult>> {
    const { occurrence, rows } = params;

    const originRunId = rows.length === 0
        ? null
        : params.resolvedOriginRunId !== undefined
            ? params.resolvedOriginRunId
            : await readAutomationLifecycleOriginRunIdTx(params.tx, occurrence);
    const causeChain = originRunId !== null
        ? await readAutomationRunCauseChainTx(params.tx, originRunId)
        : null;
    // OD-D3-1: Block all transitive userActionRequired -> userActionRequired causal cascades
    // across triggers (A -> B as well as cycles A -> A) without consuming trigger budget.
    if (occurrence.event === "userActionRequired" && causeChain?.sessionLifecycleEvents.has("userActionRequired")) {
        return [];
    }
    const originTriggerIds = causeChain?.triggerIds ?? new Set<string>();
    const lockedScopedById = await lockScopedAutomationTriggersBatchInTx(
        params.tx,
        params.accountId,
        rows.flatMap((listedRow) => (
            !originTriggerIds.has(listedRow.id) && listedRow.automation.scopeSessionId !== null
                ? [listedRow.id]
                : []
        )),
    );
    const candidates: Array<{
        row: typeof rows[number];
        cause: ReturnType<typeof buildLifecycleCause>;
        reserved: boolean;
    }> = [];
    const exhausted: Array<{
        row: typeof rows[number];
        cause: ReturnType<typeof buildLifecycleCause>;
    }> = [];
    const budgetConsumedWithoutRun = new Set<string>();
    const toExpireCurrentTurn: Array<{ row: typeof rows[number] }> = [];
    const matched: Array<{
        row: typeof rows[number];
        stored: ReturnType<typeof decodeAutomationSessionLifecycleConfiguration>;
        scoped: LockedScopedTriggerState | null;
        cause: ReturnType<typeof buildLifecycleCause>;
    }> = [];
    for (const listedRow of rows) {
        if (originTriggerIds.has(listedRow.id)) continue;
        const scoped = listedRow.automation.scopeSessionId !== null
            ? (lockedScopedById.get(listedRow.id) ?? null) : null;
        const row = scoped ? { ...listedRow, ...scoped } : listedRow;
        const stored = decodeAutomationSessionLifecycleConfiguration(row);
        const definition = stored.definition;
        const matchesFilter = matchesAutomationSessionLifecycleFilter(definition.filter, occurrence.facts);
        const isCurrentTurn = definition.policy.kind === "currentTurn";
        if (
            definition.policy.kind === "currentTurn"
            && (!("sourceTurnId" in occurrence) || definition.policy.sourceTurnId !== occurrence.sourceTurnId)
        ) continue;

        const selected = definition.events.includes(occurrence.event);
        const enabled = row.enabled && row.automation.enabled;
        if (isCurrentTurn && isTerminalLifecycleEvent(occurrence.event) && (!selected || !enabled || !matchesFilter)) {
            toExpireCurrentTurn.push({ row });
            continue;
        }
        if (!selected || !enabled || !matchesFilter) continue;
        const cause = buildLifecycleCause({
            triggerId: row.id,
            triggerRevision: row.revision,
            definition,
            occurrence,
            sourceProjectId: params.sourceProjectId,
        });
        matched.push({ row, stored, scoped, cause });
    }

    const supportsUpdateManyAndReturn = getDbProviderFromEnv(process.env, "postgres") !== "mysql";
    if (toExpireCurrentTurn.length > 0) {
        const expireRowById = new Map(toExpireCurrentTurn.map(({ row }) => [row.id, row] as const));
        if (supportsUpdateManyAndReturn) {
            for (const chunk of automationPortableQueryChunks({
                values: [...expireRowById.keys()],
                bindingsPerValue: 1,
                fixedBindings: 2,
            })) {
                const consumedRows = await params.tx.automationTrigger.updateManyAndReturn({
                    where: { id: { in: [...chunk] }, remainingOccurrences: { gt: 0 } },
                    data: { remainingOccurrences: 0 },
                    select: { id: true, automationId: true },
                });
                for (const consumed of consumedRows) {
                    const row = expireRowById.get(consumed.id);
                    if (row) row.remainingOccurrences = 0;
                    budgetConsumedWithoutRun.add(consumed.automationId);
                }
            }
        } else {
            for (const { row } of toExpireCurrentTurn) {
                const consumed = await params.tx.automationTrigger.updateMany({
                    where: { id: row.id, remainingOccurrences: { gt: 0 } },
                    data: { remainingOccurrences: 0 },
                });
                if (consumed.count === 1) {
                    row.remainingOccurrences = 0;
                    budgetConsumedWithoutRun.add(row.automationId);
                }
            }
        }
    }

    const scopedMatchedIds = matched.flatMap(({ row, scoped }) => (scoped !== null ? [row.id] : []));
    const queuedTriggerIds = new Set<string>();
    if (scopedMatchedIds.length > 0) {
        for (const chunk of automationPortableQueryChunks({
            values: scopedMatchedIds,
            bindingsPerValue: 1,
            fixedBindings: 2,
        })) {
            const queuedRuns = await params.tx.automationRun.findMany({
                where: { accountId: params.accountId, triggerId: { in: [...chunk] }, state: "queued" },
                select: { triggerId: true },
                distinct: ["triggerId"],
            });
            for (const run of queuedRuns) {
                if (run.triggerId !== null) queuedTriggerIds.add(run.triggerId);
            }
        }
    }

    const toReserveByRevision = new Map<number, string[]>();
    const boundedIds = new Set<string>();
    const eligibleMatched: Array<{
        row: typeof rows[number];
        stored: ReturnType<typeof decodeAutomationSessionLifecycleConfiguration>;
        cause: ReturnType<typeof buildLifecycleCause>;
        bounded: boolean;
    }> = [];
    for (const item of matched) {
        const replacesPending = item.scoped !== null && queuedTriggerIds.has(item.row.id);
        if (item.stored.remainingOccurrences === 0 && !replacesPending) {
            exhausted.push({ row: item.row, cause: item.cause });
            continue;
        }
        const bounded = item.stored.remainingOccurrences !== null && !replacesPending;
        if (bounded) {
            boundedIds.add(item.row.id);
            const ids = toReserveByRevision.get(item.row.revision);
            if (ids) ids.push(item.row.id);
            else toReserveByRevision.set(item.row.revision, [item.row.id]);
        }
        eligibleMatched.push({ row: item.row, stored: item.stored, cause: item.cause, bounded });
    }

    const reservedIds = new Set<string>();
    if (toReserveByRevision.size > 0) {
        await timeWebLatencyPhase('automation.sessionLifecycle.reserve', async () => {
            for (const [revision, ids] of toReserveByRevision) {
                if (supportsUpdateManyAndReturn) {
                    for (const chunk of automationPortableQueryChunks({
                        values: ids,
                        bindingsPerValue: 1,
                        fixedBindings: 3,
                    })) {
                        const updated = await params.tx.automationTrigger.updateManyAndReturn({
                            where: {
                                id: { in: [...chunk] },
                                revision,
                                remainingOccurrences: { gt: 0 },
                            },
                            data: { remainingOccurrences: { decrement: 1 } },
                            select: { id: true },
                        });
                        for (const row of updated) reservedIds.add(row.id);
                    }
                } else {
                    for (const id of ids) {
                        const reserved = await params.tx.automationTrigger.updateMany({
                            where: {
                                id,
                                revision,
                                remainingOccurrences: { gt: 0 },
                            },
                            data: { remainingOccurrences: { decrement: 1 } },
                        });
                        if (reserved.count === 1) reservedIds.add(id);
                    }
                }
            }
        });
    }

    for (const item of eligibleMatched) {
        if (item.bounded) {
            if (!reservedIds.has(item.row.id)) continue;
            item.row.remainingOccurrences = item.stored.remainingOccurrences! - 1;
        }
        candidates.push({ row: item.row, cause: item.cause, reserved: item.bounded });
    }
    if (exhausted.length > 0) {
        const existingKeys = new Set<string>();
        for (const page of automationPortableQueryChunks({
            values: exhausted,
            bindingsPerValue: 2,
        })) {
            const existingPage = await params.tx.automationRun.findMany({
                where: {
                    OR: page.map(({ row, cause }) => ({
                        triggerId: row.id,
                        occurrenceKey: cause.occurrenceKey,
                    })),
                },
                select: { triggerId: true, occurrenceKey: true },
            });
            for (const run of existingPage) {
                existingKeys.add(JSON.stringify([run.triggerId, run.occurrenceKey]));
            }
        }
        for (const candidate of exhausted) {
            if (existingKeys.has(JSON.stringify([candidate.row.id, candidate.cause.occurrenceKey]))) {
                candidates.push({ ...candidate, reserved: false });
            }
        }
    }
    if (candidates.length === 0) {
        await publishNoRunBudgetConsumptionTx({
            tx: params.tx,
            accountId: params.accountId,
            automationIds: budgetConsumedWithoutRun,
        });
        return [];
    }

    const admissions: AutomationRunAdmissionRequest[] = candidates.map(({ row, cause }) => {
        return {
            automationId: row.automationId,
            now: new Date(occurrence.occurredAt),
            cause,
        };
    });
    const results = await admitAutomationRunsTx({
        tx: params.tx,
        accountId: params.accountId,
        alreadyLockedScopedTriggerIds: new Set(lockedScopedById.keys()),
        admissions,
        presetPoolSelections: params.presetPoolSelections?.get(params.accountId),
    });

    const restoreTriggerIds: string[] = [];
    for (let index = 0; index < candidates.length; index += 1) {
        const candidate = candidates[index]!;
        const result = results[index]!;
        if (!candidate.reserved || result.kind === "admitted") continue;
        // An exact-turn trigger is consumed by its first selected occurrence.
        // When an invariant leaves that occurrence without a Run, returning
        // the reserved occurrence would restore a repeatability this policy
        // never has, so the trigger stays inert and the settlement caller's
        // typed ineligibility diagnostic carries the outcome. A rejoin is a
        // replay of one occurrence and still returns its reservation.
        if (
            result.kind === "ineligible"
            && candidate.cause.evidence.policy.kind === "currentTurn"
        ) {
            budgetConsumedWithoutRun.add(candidate.row.automationId);
            continue;
        }
        restoreTriggerIds.push(candidate.row.id);
        candidate.row.remainingOccurrences = (candidate.row.remainingOccurrences ?? 0) + 1;
    }
    if (restoreTriggerIds.length > 0) {
        for (const chunk of automationPortableQueryChunks({
            values: restoreTriggerIds,
            bindingsPerValue: 1,
            fixedBindings: 1,
        })) {
            await params.tx.automationTrigger.updateMany({
                where: { id: { in: [...chunk] } },
                data: { remainingOccurrences: { increment: 1 } },
            });
        }
    }
    await publishNoRunBudgetConsumptionTx({
        tx: params.tx,
        accountId: params.accountId,
        automationIds: budgetConsumedWithoutRun,
    });
    return candidates.map((candidate, index) => ({
        triggerId: candidate.row.id,
        result: results[index]!,
    }));
}
