import { buildLifecycleCause, projectSessionLifecycleOccurrenceWithProfile } from './automationSessionLifecycleCause';
import { resolveSessionAccessForOperation } from '@/app/session/access/sessionAccess';
import { backgroundDeliveryAuthentication } from '@/app/session/access/sessionAccessAuthentication';
import {
    readAutomationSessionLifecycleCandidatesInTx, readNewbornSessionLifecyclePoolCandidates,
    readSessionLifecyclePoolCandidatesInTx, selectsLifecycleEvent,
    type AutomationSessionLifecycleSourceFacts, type SessionLifecycleCandidateRow, type SessionLifecyclePoolDemand,
} from './automationSessionLifecycleSubjects';
import { AutomationSessionLifecycleOccurrenceEvidenceV1Schema, type AutomationSessionLifecycleOccurrenceEvidenceV1 } from '@happier-dev/protocol/automations/automationOccurrenceV1';
import { matchesAutomationSessionLifecycleFilter, type AutomationSessionLifecycleEvent } from '@happier-dev/protocol/automations/automationSessionLifecycle';
import { REVIEW_AND_CONVERGE_BUILTIN_ID } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import { type SessionTurnFactsV1 } from '@happier-dev/protocol/sessions/turns/sessionTurnMutationV1';

import { markAccountChanged } from "@/app/changes/markAccountChanged";
import { parseStoredAutomationLifecycleFacts, parseStoredSessionTurnFacts } from "@/app/session/turns/parseSessionTurnState";
import { afterTx, inReadSnapshot, inTx, TransactionReplayRequiredError, type Tx } from "@/storage/inTx";
import { getDbProviderFromEnv } from "@/storage/prisma";
import { log } from '@/utils/logging/log';
import { timeWebLatencyPhase } from '@/utils/webLatencyTrace';
import type { MachineDaemonPresenceSource } from '@/app/machines/machineDaemonPresence';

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

export { buildLifecycleCause } from './automationSessionLifecycleCause';

export type SessionLifecyclePoolTransport = MachineDaemonPresenceSource;
export type SessionLifecyclePoolSelections = ReadonlyMap<string, ReadonlyMap<string, AutomationPresetPoolSelection>>;

function buildSessionLifecyclePoolRequest(
    row: Pick<SessionLifecycleCandidateRow, 'id' | 'automationId'>,
    sessionId: string,
    event: AutomationSessionLifecycleEvent,
) {
    return { automationId: row.automationId, requestKey: `${row.id}:${sessionId}:${event}` };
}

/** Prepare possible existing trigger targets outside the Session write transaction. Membership stays authoritative in that transaction. */
export async function prepareSessionLifecyclePoolSelections(params: Readonly<{
    sessionId: string;
    transport: SessionLifecyclePoolTransport;
}> & SessionLifecyclePoolDemand): Promise<SessionLifecyclePoolSelections> {
    const candidates = await inReadSnapshot(async tx => {
        const session = await tx.session.findUnique({
            where: { id: params.sessionId },
            select: { id: true, accountId: true, projectKey: true, runtimeMachineTarget: true, launchProfileDigest: true },
        });
        if (!session) return [];
        return readSessionLifecyclePoolCandidatesInTx(tx, session, params);
    });
    const byAccount = new Map<string, Array<{ automationId: string; requestKey: string }>>();
    for (const row of candidates) {
        const requests = byAccount.get(row.automation.accountId) ?? [];
        requests.push(buildSessionLifecyclePoolRequest(row, params.sessionId, params.event));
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
    const rows = await readNewbornSessionLifecyclePoolCandidates(accounts);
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
type AttentionOccurrence = Extract<SessionLifecycleOccurrence, { event: "userActionRequired" }>;
type SessionLifecycleAdmissionSource =
    | { occurrence: ParentTurnOccurrence; sourceTurnFacts: SessionTurnFactsV1; sourceLatestTurnId?: never; planProposed?: never }
    | { occurrence: AttentionOccurrence; sourceLatestTurnId: string | null; planProposed?: boolean; sourceTurnFacts?: never }
    | { occurrence: Exclude<SessionLifecycleOccurrence, ParentTurnOccurrence | AttentionOccurrence>;
        sourceTurnFacts?: never; sourceLatestTurnId?: never; planProposed?: never };

function isTerminalLifecycleEvent(event: SessionLifecycleOccurrence["event"]): boolean {
    return event === "parentTurnCompleted" || event === "parentTurnFailed" || event === "parentTurnCancelled";
}

type TurnSignalOccurrence = Extract<SessionLifecycleOccurrence, { signalId?: string }> & Readonly<{ sourceTurnId: string }>;

/** What a finished turn or a new request says beyond that, each its own Event of the same turn. */
function readTurnSignals(occurrence: SessionLifecycleOccurrence, source: Readonly<{ providerLimited?: boolean; planProposed?: boolean }>): readonly TurnSignalOccurrence[] {
    if (occurrence.event === "userActionRequired") {
        const { requestId, requestKind: _requestKind, ...request } = occurrence;
        return source.planProposed ? [{ ...request, event: "planProposed", signalId: requestId }] : [];
    }
    if (occurrence.event !== "parentTurnCompleted" && occurrence.event !== "parentTurnFailed"
        && occurrence.event !== "parentTurnCancelled") return [];
    const { facts } = occurrence;
    const events: TurnSignalOccurrence["event"][] = [
        ...(source.providerLimited && occurrence.event === "parentTurnFailed" ? ["usageLimitOrAuthFailed" as const] : []),
        ...(facts?.prAction ? ["sessionPrUpdated" as const] : []),
        ...(facts?.committed ? ["turnCommitted" as const] : []),
        ...(facts?.testsFailed ? ["turnTestsFailed" as const] : []),
        ...(typeof facts?.contextUsagePercent === "number" ? ["contextNearLimit" as const] : []),
    ];
    return events.map(event => ({ ...occurrence, event, signalId: occurrence.sourceTurnId }));
}

/** A level stays reached for many turns. Only the turn that reaches it starts a Run. */
async function keepNewlyMatchingRowsInTx(
    tx: Tx,
    signal: TurnSignalOccurrence,
    rows: readonly SessionLifecycleCandidateRow[],
): Promise<readonly SessionLifecycleCandidateRow[]> {
    if (rows.length === 0) return rows;
    const previousTurn = await tx.sessionTurn.findFirst({
        where: {
            sessionId: signal.sourceSessionId,
            turnId: { not: signal.sourceTurnId },
            terminalAt: { not: null },
            // The turn writer stores compact JSON. An omitted or null reading leaves the last level in effect.
            automationLifecycleFactsJson: {
                contains: '"contextUsagePercent":',
                not: { contains: '"contextUsagePercent":null' },
            },
        },
        orderBy: [{ startedAt: "desc" }, { id: "desc" }],
        select: { automationLifecycleFactsJson: true },
    });
    const contextUsagePercent = parseStoredAutomationLifecycleFacts(previousTurn?.automationLifecycleFactsJson)?.contextUsagePercent;
    if (typeof contextUsagePercent !== "number") return rows;
    return rows.filter(row => {
        const { filter } = decodeAutomationSessionLifecycleConfiguration(row).definition;
        const level = filter?.all.filter(clause => clause.field === "/contextUsagePercent") ?? [];
        return !matchesAutomationSessionLifecycleFilter({ v: 1, all: level }, { contextUsagePercent });
    });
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
 * "When this turn ends" can be saved while the end of the same turn waits for its Session. The candidates were read
 * before that wait and a turn ends only once, so such a trigger would never start its Run.
 */
async function assertTurnEndTriggersCapturedTx(tx: Tx, sourceSession: AutomationSessionLifecycleSourceFacts,
    occurrence: Readonly<{ event: AutomationSessionLifecycleEvent; sourceTurnId: string }>, captured: readonly SessionLifecycleCandidateRow[]): Promise<void> {
    // SQLite reads the candidates as the only writer.
    if (getDbProviderFromEnv(process.env, "postgres") === "sqlite") return;
    const ids = new Set(captured.map(row => row.id));
    const saved = await tx.automationTrigger.findMany({
        where: { sourceSessionId: sourceSession.id, sourceTurnId: occurrence.sourceTurnId, kind: "sessionLifecycle", enabled: true, deletedAt: null },
        select: { id: true },
    });
    if (saved.every(row => ids.has(row.id))) return;
    const [{ rows }] = await readAutomationSessionLifecycleCandidatesInTx(tx, [sourceSession], [occurrence.event]);
    if (rows.some(row => row.sourceTurnId === occurrence.sourceTurnId && !ids.has(row.id))) {
        throw new TransactionReplayRequiredError("automation-turn-end-trigger-saved");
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
    onUnpreparedPool?: () => never;
    recipientPoolTransport?: SessionLifecyclePoolTransport;
    providerLimited?: boolean;
} & SessionLifecycleAdmissionSource>): Promise<ReadonlyArray<SessionLifecycleAdmissionResult>> {
    const occurrence = AutomationSessionLifecycleOccurrenceEvidenceV1Schema.parse(
        projectSessionLifecycleOccurrenceWithProfile(params.occurrence, params.sourceSession.launchProfileDigest),
    );
    const turnSignals = readTurnSignals(occurrence, params);
    const isImproveFix = params.sourceTurnFacts?.initiator === 'workflow'
        && params.sourceTurnFacts.workflowInvocation?.turnPurpose === 'improve_fix';
    return timeWebLatencyPhase(`automation.sessionLifecycle.admit.${occurrence.event}`, async () => {
        let admitPrimary = true;
        let resolvedOriginRunId: string | null | undefined;
        if (occurrence.event === "parentTurnStarted" || occurrence.event === "parentTurnCompleted" || occurrence.event === "parentTurnFailed"
            || occurrence.event === "parentTurnCancelled") {
            // These immutable facts come from the Turn written by this transaction.
            const initiator = params.sourceTurnFacts?.initiator;
            admitPrimary = initiator === "user" || initiator === "agent_session";
            if (!admitPrimary && turnSignals.length === 0) return [];
            // A Workflow's turn only offers its signals. They retain their source Run's same immutable causal origin;
            // user and agent_session turns are never workflow-originated.
            resolvedOriginRunId = initiator === "workflow"
                ? params.sourceTurnFacts?.workflowInvocation?.runId ?? null
                : null;
        }
        // Attention already has the candidate Turn and the locked Session writer's latest Turn.
        if (occurrence.event === "userActionRequired" && params.sourceLatestTurnId !== occurrence.sourceTurnId) return [];
        const [{ source, rows: candidates }] = await readAutomationSessionLifecycleCandidatesInTx(params.tx, [params.sourceSession]);
        if (occurrence.event === "parentTurnCompleted" || occurrence.event === "parentTurnFailed" || occurrence.event === "parentTurnCancelled") {
            await assertTurnEndTriggersCapturedTx(params.tx, params.sourceSession, occurrence, candidates);
        }
        const rows = occurrence.event === "sessionIdle" || occurrence.event === "userActionRequired"
            ? candidates.filter(row => [occurrence.event, ...turnSignals.map(signal => signal.event)]
                .some(event => selectsLifecycleEvent(row, event))) : candidates;
        if (rows.length === 0) return [];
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
        }
        const rowsByAccount = new Map<string, SessionLifecycleCandidateRow[]>();
        for (const row of rows) {
            const accountId = row.automation.accountId;
            const accountRows = rowsByAccount.get(accountId);
            if (accountRows) accountRows.push(row);
            else rowsByAccount.set(accountId, [row]);
        }
        const signals: Array<Readonly<{ occurrence: TurnSignalOccurrence; rows: readonly SessionLifecycleCandidateRow[] }>> = [];
        for (const signal of turnSignals) {
            const selecting = rows.filter(row => selectsLifecycleEvent(row, signal.event));
            const signalRows = signal.event === "contextNearLimit"
                ? await keepNewlyMatchingRowsInTx(params.tx, signal, selecting) : selecting;
            if (signalRows.length > 0) signals.push({ occurrence: signal, rows: signalRows });
        }
        const causeChain = admitPrimary || signals.length > 0
            ? await readAutomationRunCauseChainTx(
                params.tx,
                resolvedOriginRunId === undefined
                    ? await readAutomationLifecycleOriginRunIdTx(params.tx, occurrence)
                    : resolvedOriginRunId,
            )
            : null;
        const admitForAccount = async (
            tx: Tx,
            accountId: string,
            accountRows: readonly SessionLifecycleCandidateRow[],
            placement: {
                presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
                onUnpreparedPool?: () => never;
            } = {
                presetPoolSelections: params.presetPoolSelections?.get(accountId),
                onUnpreparedPool: params.onUnpreparedPool,
            },
        ) => {
            if (causeChain === null) return [];
            // What a turn specifically did must be considered before its
            // general terminal event can expire a current-turn trigger.
            const sourceSessionMachineId = accountId === source.ownerAccountId
                ? source.contexts.map(context => context.subject).find(subject => subject.kind === 'machine')?.machineId : undefined;
            const signalAdmissions: SessionLifecycleAdmissionResult[] = [];
            for (const signal of signals) {
                // Improve verifies its own correction. Another Account's Review habit still sees the commit.
                const skipReviewHabit = signal.occurrence.event === "turnCommitted"
                    && isImproveFix && accountId === causeChain.originRunAccountId;
                const signalRows = signal.rows.filter(row => row.automation.accountId === accountId
                    && !(skipReviewHabit && row.automation.workflowDefinitionId === REVIEW_AND_CONVERGE_BUILTIN_ID));
                if (signalRows.length === 0) continue;
                signalAdmissions.push(...await admitSessionLifecycleCandidatesTx({
                    ...placement, tx, accountId, occurrence: signal.occurrence, rows: signalRows,
                    sourceProjectId: params.sourceSession.projectKey, sourceSessionMachineId,
                    causeChain,
                }));
            }
            if (!admitPrimary) return signalAdmissions;
            const primaryAdmissions = await admitSessionLifecycleCandidatesTx({
                ...placement, tx, accountId, occurrence, causeChain, rows: accountRows,
                sourceProjectId: params.sourceSession.projectKey, sourceSessionMachineId,
            });
            return [...signalAdmissions, ...primaryAdmissions];
        };

        const ownRows = rowsByAccount.get(params.accountId) ?? [];
        rowsByAccount.delete(params.accountId);
        if (rowsByAccount.size > 0) {
            const recipients = new Set(params.recipientAccountIds);
            const transport = params.recipientPoolTransport;
            afterTx(params.tx, () => {
                void (async () => { for (const [accountId, accountRows] of rowsByAccount) {
                    let refreshPlacement = false;
                    let refreshedSelections: ReadonlyMap<string, AutomationPresetPoolSelection> | undefined;
                    await inTx(async tx => {
                        if (!recipients.has(accountId)) {
                            const access = await resolveSessionAccessForOperation(tx, {
                                accountId, sessionId: source.sessionId, capability: 'readTranscript',
                                authentication: backgroundDeliveryAuthentication(),
                            });
                            if (access.status !== 'allowed') return;
                        }
                        // An Idle admission updates the attempt's trigger budget view. Keep the captured
                        // rows intact so a rolled-back placement attempt can use the same occurrence.
                        const attemptRows = transport ? accountRows.map(row => ({ ...row })) : accountRows;
                        await admitForAccount(tx, accountId, attemptRows, {
                            presetPoolSelections: refreshedSelections ?? params.presetPoolSelections?.get(accountId),
                            onUnpreparedPool: transport && refreshedSelections === undefined ? () => {
                                // The source is already committed. Replay only this recipient's writer.
                                refreshPlacement = true;
                                throw new TransactionReplayRequiredError('automation-idle-pool-placement-changed');
                            } : undefined,
                        });
                    }, transport ? {
                        prepare: async () => {
                            if (refreshPlacement) {
                                refreshedSelections ??= await resolveAutomationPresetPoolSelections({
                                    accountId,
                                    requests: accountRows.map(row =>
                                        buildSessionLifecyclePoolRequest(row, occurrence.sourceSessionId, occurrence.event)),
                                    ...transport,
                                });
                            }
                            return async () => {};
                        },
                    } : undefined);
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
type AutomationRunCauseChain = Awaited<ReturnType<typeof readAutomationRunCauseChainTx>>;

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
    sourceSessionMachineId?: string;
    causeChain: AutomationRunCauseChain;
    rows: readonly SessionLifecycleCandidateRow[];
    presetPoolSelections?: ReadonlyMap<string, AutomationPresetPoolSelection>;
    onUnpreparedPool?: () => never;
}>): Promise<ReadonlyArray<SessionLifecycleAdmissionResult>> {
    const { occurrence, rows } = params;

    // OD-D3-1: Block all transitive userActionRequired -> userActionRequired causal cascades
    // across triggers (A -> B as well as cycles A -> A) without consuming trigger budget.
    if (occurrence.event === "userActionRequired" && params.causeChain.sessionLifecycleEvents.has("userActionRequired")) {
        return [];
    }
    const originTriggerIds = params.causeChain.triggerIds;
    const evaluatedRows: Array<Readonly<{
        listedRow: SessionLifecycleCandidateRow;
        stored: ReturnType<typeof decodeAutomationSessionLifecycleConfiguration>;
        selected: boolean;
        enabled: boolean;
        matchesFilter: boolean;
        expiresCurrentTurn: boolean;
    }>> = [];
    for (const listedRow of rows) {
        if (originTriggerIds.has(listedRow.id)) continue;
        const stored = decodeAutomationSessionLifecycleConfiguration(listedRow);
        const definition = stored.definition;
        const policy = definition.policy;
        const isCurrentTurn = policy.kind === "currentTurn";
        if (isCurrentTurn && (!("sourceTurnId" in occurrence) || policy.sourceTurnId !== occurrence.sourceTurnId)) continue;
        const selected = definition.events.includes(occurrence.event);
        const enabled = listedRow.enabled && listedRow.automation.enabled;
        const matchesFilter = matchesAutomationSessionLifecycleFilter(definition.filter, occurrence.facts);
        evaluatedRows.push({
            listedRow,
            stored,
            selected,
            enabled,
            matchesFilter,
            expiresCurrentTurn: isCurrentTurn && isTerminalLifecycleEvent(occurrence.event) && (!selected || !enabled || !matchesFilter),
        });
    }
    const lockedScopedById = await lockScopedAutomationTriggersBatchInTx(
        params.tx,
        params.accountId,
        evaluatedRows.flatMap(({ listedRow, selected, enabled, matchesFilter, expiresCurrentTurn }) => (
            listedRow.automation.scopeSessionId !== null && (expiresCurrentTurn || selected && enabled && matchesFilter)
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
    for (const { listedRow, stored: listedStored, selected, enabled, matchesFilter, expiresCurrentTurn } of evaluatedRows) {
        const scoped = listedRow.automation.scopeSessionId !== null
            ? (lockedScopedById.get(listedRow.id) ?? null) : null;
        if (scoped !== null && scoped.revision !== listedRow.revision) continue;
        const row = scoped ? { ...listedRow, ...scoped } : listedRow;
        const stored = scoped === null ? listedStored : { ...listedStored, remainingOccurrences: row.remainingOccurrences };
        const definition = stored.definition;
        if (expiresCurrentTurn) {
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
            sourceSessionMachineId: params.sourceSessionMachineId,
        };
    });
    const results = await admitAutomationRunsTx({
        tx: params.tx,
        accountId: params.accountId,
        alreadyLockedScopedTriggerIds: new Set(lockedScopedById.keys()),
        admissions,
        presetPoolSelections: params.presetPoolSelections,
        onUnpreparedPool: params.onUnpreparedPool,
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
