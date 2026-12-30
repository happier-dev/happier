import { isAgentStateRequestCoveredByCompletedRequests } from '@happier-dev/agents/runtime/agent-state-request-coverage';
import { resolveAgentRequestKind } from '@happier-dev/protocol/activity/agentRequestSummary';
import { StrictSessionStoredMessageContentEnvelopeSchema } from '@happier-dev/protocol/sessions/messages/sessionStoredMessageContent';
import { readSessionQuestionHandoverV1 } from '@happier-dev/protocol/sessions/permissions/questionV1';
import { SessionPermissionRespondRpcParamsV1Schema } from '@happier-dev/protocol/sessions/permissions/respondRpcParamsV1';
import { AgentStateSchema, type AgentState } from '@happier-dev/session-core';
import type { RemainingNativeRequestCountsV1 } from '@happier-dev/protocol/sessions/personal/viewer';
import { resolveCanonicalMachineId, normalizeMachineIdentityString } from '@happier-dev/protocol/machines/identity/canonicalMachineId';
import { isSessionRuntimeRunningV1 } from '@happier-dev/protocol/sessions/awareness/runtime';

import { discussionSqlName as name } from '@/app/discussions/readSql';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { hasSessionTranscriptPublicationLiveFacts, SESSION_TRANSCRIPT_PUBLICATION_SELECT } from '@/app/session/sessionTranscriptPublicationPolicy';
import { readRetainedPendingNativeAnswerReceipt } from '@/app/session/pending/retainedPendingNativeAnswerReceipt';
import { pendingNativeAnswerWhere } from '@/app/session/pending/pendingQueueVisibility';
import { isStoredSessionProcessLost } from '@/app/session/turns/parseSessionTurnState';
import type { Tx } from '@/storage/inTx';
import { decodeSessionStoredContent, withSessionContentSelect } from '@/storage/sessionMachineStoredContent';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime as sql } from '@/storage/prisma';

type OpenRequestCounts = Readonly<{
    active?: boolean | null;
    archivedAt?: Date | null;
    latestTurnStatus?: string | null;
    latestTurnId?: string | null;
    lastRuntimeIssue?: string | null;
    pendingPermissionRequestCount?: number | null;
    pendingUserActionRequestCount?: number | null;
    pendingSharedActionConfirmationCount?: number | null;
    agentStateVersion?: number;
    pendingVersion?: number;
}>;

export type NativeRequestAttentionFacts = Readonly<{
    unansweredNativeRequestHeldByAwayMachine?: boolean;
    openQuestionOfLostProcess?: boolean;
    retainedNativeAnswerCounts?: Readonly<{ permission: number; userAction: number }>;
}>;

// The retained fence can still designate the publisher after a presence timeout.
function retainedNativePublisherSql() {
    return sql.sql`s.active = false AND s.${name('archivedAt')} IS NULL AND s.${name('publisherGeneration')} > 0
        AND s.${name('publisherGenerationLastActiveAt')} = s.${name('lastActiveAt')}
        AND s.${name('runtimeMachineTarget')} IS NOT NULL`;
}

/** Account-keyed candidacy. Each bounded page uses the exact Machine and answer facts below. */
export function nativeRequestAttentionCandidateSql() {
    return sql.sql`(((s.active = true OR (${retainedNativePublisherSql()}))
            AND (s.${name('pendingPermissionRequestCount')} > 0 OR s.${name('pendingUserActionRequestCount')} > 0))
        OR (s.active = false AND s.${name('archivedAt')} IS NULL AND s.${name('latestTurnStatus')} = 'failed'
            AND s.${name('pendingUserActionRequestCount')} > 0))`;
}

function countNativeRequests(row: OpenRequestCounts) {
    return (row.pendingPermissionRequestCount ?? 0) + (row.pendingUserActionRequestCount ?? 0);
}

async function readRetainedPublisherTargetsInTx(tx: Pick<Tx, '$queryRaw'>, ids: readonly string[]) {
    const jsonTextType = sql.raw(getDbProviderFromEnv(process.env, 'postgres') === 'mysql' ? 'CHAR' : 'TEXT');
    const placements = await tx.$queryRaw<Array<{ id: string; accountId: string; placement: string }>>(sql.sql`
        SELECT s.id, s.${name('accountId')}, CAST(s.${name('runtimeMachineTarget')} AS ${jsonTextType}) AS placement
        FROM ${name('Session')} s WHERE s.id IN (${sql.join(ids)}) AND ${retainedNativePublisherSql()}
    `);
    return placements.flatMap(({ id, accountId, placement }) => {
        const target = readRetainedSessionMachineBinding({ id, accountId, runtimeMachineTarget: JSON.parse(placement) });
        return target ? [target] : [];
    });
}

const machineSelect = { id: true, active: true, accountId: true, installationId: true, revokedAt: true, replacedByMachineId: true } as const;

export async function attachNativeRequestAttentionFactsInTx<Row extends OpenRequestCounts & NativeRequestAttentionFacts & Readonly<{ id: string }>>(
    tx: Pick<Tx, '$queryRaw' | 'machine' | 'session' | 'sessionPendingMessage'>, rows: readonly Row[],
): Promise<readonly Row[]> {
    const inactive = rows.filter(row => row.active === false && row.archivedAt == null && countNativeRequests(row) > 0);
    // Its questions still wait for the person, for an answer or then for the resume that sends it. Its permissions ended with it.
    const lost = new Set(inactive.filter(isStoredSessionProcessLost).map(row => row.id));
    const away = inactive.filter(row => !lost.has(row.id)).map(row => row.id);
    const targets = [];
    for (const chunk of portableQueryChunks({ values: away, bindingsPerValue: 1, fixedBindings: 0 })) {
        targets.push(...await readRetainedPublisherTargetsInTx(tx, chunk));
    }

    type Machine = Awaited<ReturnType<typeof tx.machine.findMany<{ select: typeof machineSelect }>>>[number];
    const machines = new Map<string, Machine>();
    const lookedUp = new Set<string>();
    let pending = targets.map(target => target.machineId);
    while (pending.length > 0) {
        const ids = [...new Set(pending)].filter(id => !lookedUp.has(id));
        pending = [];
        for (const chunk of portableQueryChunks({ values: ids, bindingsPerValue: 1, fixedBindings: 0 })) {
            for (const id of chunk) lookedUp.add(id);
            const batch = await tx.machine.findMany({ where: { id: { in: [...chunk] } }, select: machineSelect });
            for (const machine of batch) {
                machines.set(machine.id, machine);
                const successor = normalizeMachineIdentityString(machine.replacedByMachineId);
                if (successor) pending.push(successor);
            }
        }
    }

    const held = new Set<string>();
    for (const target of targets) {
        const initial = machines.get(target.machineId);
        if (!initial || initial.installationId !== target.installationId) continue;
        const resolution = resolveCanonicalMachineId(target.machineId, machines);
        if (!resolution || resolution.reason === 'missingReplacementTarget'
            || resolution.chain.some(id => machines.get(id)?.accountId !== initial.accountId)) continue;
        const current = machines.get(resolution.machineId);
        if (current?.active === false && current.revokedAt === null) held.add(target.sessionId);
    }

    const projected = rows.map(row => held.has(row.id)
        ? { ...row, unansweredNativeRequestHeldByAwayMachine: true }
        : lost.has(row.id) ? { ...row, openQuestionOfLostProcess: true } : row);
    const answerCandidates = new Map(projected.flatMap(row => {
        // A lost process keeps asking until it resumes or is archived.
        if (lost.has(row.id)) return [];
        const open = readLiveNativeRequestCounts(row, hasSessionTranscriptPublicationLiveFacts(row));
        return open.permission + open.userAction > 0 ? [[row.id, { row, open }] as const] : [];
    }));
    const retained = new Map<string, { permission: number; userAction: number }>();
    const coveredPlainRequests = new Map<string, Set<string>>();
    for (const chunk of portableQueryChunks({ values: [...answerCandidates.keys()], bindingsPerValue: 1, fixedBindings: 5 })) {
        const queued = await tx.sessionPendingMessage.findMany({
            where: retainedNativeAnswersWhere({ in: [...chunk] }),
            select: { sessionId: true, inputAdmissionReceipt: true, content: true },
        });
        const answers = queued.map(answer => ({ ...answer, envelope: StrictSessionStoredMessageContentEnvelopeSchema.safeParse(answer.content).data }));
        const plainSessions = [...new Set(answers.flatMap(answer => answer.envelope?.t === 'plain' ? [answer.sessionId] : []))];
        const plainStates = new Map<string, AgentState>();
        if (plainSessions.length > 0) {
            const rows = await tx.session.findMany({
                where: { id: { in: plainSessions }, encryptionMode: 'plain' },
                select: withSessionContentSelect({ id: true, agentState: true }),
            }).then(decodeSessionStoredContent);
            for (const row of rows) {
                const state = AgentStateSchema.safeParse(row.agentState);
                if (state.success) plainStates.set(row.id, state.data);
            }
        }
        for (const answer of answers) {
            const receipt = readRetainedPendingNativeAnswerReceipt(answer.inputAdmissionReceipt);
            const candidate = answerCandidates.get(answer.sessionId);
            if (!receipt || receipt.authorization.sessionId !== answer.sessionId || !candidate) continue;
            // The request says what it asks for, not the call that answered it: a plan is answered like a permission.
            const counts = retained.get(answer.sessionId) ?? { permission: 0, userAction: 0 };
            const { envelope } = answer;
            if (!envelope) continue;
            if (envelope.t === 'plain') {
                // The responder's schema excludes pass-up, which moves the question and does not answer it.
                const response = SessionPermissionRespondRpcParamsV1Schema.safeParse(envelope.v);
                const state = plainStates.get(answer.sessionId);
                if (!response.success || !state) continue;
                const { id, turnId, requestCreatedAt, handoverLocalId } = response.data;
                const request = Object.hasOwn(state.requests ?? {}, id) ? state.requests?.[id] : undefined;
                if (!request || request.turnId !== turnId
                    || (request.createdAt != null && requestCreatedAt !== undefined && request.createdAt !== requestCreatedAt)
                    || (requestCreatedAt === undefined && request.replacedRequestCreatedAt !== undefined
                        && request.replacedRequestCreatedAt !== request.createdAt)
                    || (handoverLocalId !== undefined && readSessionQuestionHandoverV1(request.currentHandler)?.localId !== handoverLocalId)
                    || isAgentStateRequestCoveredByCompletedRequests({ requestId: id, request, completedRequests: state.completedRequests })) continue;
                const covered = coveredPlainRequests.get(answer.sessionId) ?? new Set<string>();
                if (covered.has(id)) continue;
                covered.add(id);
                coveredPlainRequests.set(answer.sessionId, covered);
                counts[resolveAgentRequestKind({ toolName: request.tool, requestKind: request.kind, questionV1: request.questionV1 })
                    === 'permission' ? 'permission' : 'userAction']++;
            } else {
                // Encrypted answers cannot be matched to individual requests. Multiple kept answers may
                // all target the same request, so only the single open request, confirmations included, can be suppressed.
                // A receipt retained before the current Agent-state revision cannot cover its request.
                const { permission, userAction, sharedActionConfirmation } = candidate.open;
                if (permission + userAction + sharedActionConfirmation === 1 && receipt.observedAgentStateVersion !== undefined
                    && receipt.observedAgentStateVersion === candidate.row.agentStateVersion
                    && (!receipt.observedTurnId || !candidate.row.latestTurnId || receipt.observedTurnId === candidate.row.latestTurnId)) {
                    counts[permission === 1 ? 'permission' : 'userAction'] = 1;
                }
            }
            retained.set(answer.sessionId, counts);
        }
    }
    return retained.size === 0 ? projected : projected.map(row => retained.has(row.id)
        ? { ...row, retainedNativeAnswerCounts: retained.get(row.id) }
        : row);
}

function retainedNativeAnswersWhere(sessionId: string | { in: string[] }) {
    return { sessionId, status: 'queued' as const, targetExecutionRunId: null,
        ...pendingNativeAnswerWhere(), OR: [{ deliveryState: null }, { deliveryState: 'delivering' }] };
}

export function readLiveNativeRequestCounts(row: OpenRequestCounts & NativeRequestAttentionFacts, hasLiveFacts: boolean) {
    const nativeOpen = hasLiveFacts && row.archivedAt == null && (row.unansweredNativeRequestHeldByAwayMachine === true
        || isSessionRuntimeRunningV1({ active: row.active, presence: 'unknown' }, false));
    const questionsOpen = nativeOpen || (hasLiveFacts && row.openQuestionOfLostProcess === true);
    return {
        permission: nativeOpen ? Math.max(0, (row.pendingPermissionRequestCount ?? 0) - (row.retainedNativeAnswerCounts?.permission ?? 0)) : 0,
        userAction: questionsOpen ? Math.max(0, (row.pendingUserActionRequestCount ?? 0) - (row.retainedNativeAnswerCounts?.userAction ?? 0)) : 0,
        sharedActionConfirmation: hasLiveFacts ? row.pendingSharedActionConfirmationCount ?? 0 : 0,
    };
}

export async function readRemainingNativeRequestCountsInTx(
    tx: Tx, sessionId: string, options?: { onlyWhenRetained: true },
): Promise<RemainingNativeRequestCountsV1 | undefined> {
    if (options?.onlyWhenRetained && !await tx.sessionPendingMessage.findFirst({
        where: retainedNativeAnswersWhere(sessionId), select: { id: true },
    })) return undefined;
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
            ...SESSION_TRANSCRIPT_PUBLICATION_SELECT, id: true, active: true, archivedAt: true,
            latestTurnStatus: true, latestTurnId: true, lastRuntimeIssue: true, agentStateVersion: true, pendingVersion: true,
            pendingPermissionRequestCount: true, pendingUserActionRequestCount: true, pendingSharedActionConfirmationCount: true,
        },
    });
    if (!session || !hasSessionTranscriptPublicationLiveFacts(session)) return undefined;
    const [row] = await attachNativeRequestAttentionFactsInTx(tx, [session]);
    return { ...readLiveNativeRequestCounts(row, true), agentStateVersion: session.agentStateVersion, pendingVersion: session.pendingVersion };
}
