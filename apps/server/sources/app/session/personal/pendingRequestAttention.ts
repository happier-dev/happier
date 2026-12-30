import { resolveCanonicalMachineId, normalizeMachineIdentityString } from '@happier-dev/protocol/machines/identity/canonicalMachineId';
import { isSessionRuntimeRunningV1 } from '@happier-dev/protocol/sessions/awareness/runtime';

import { discussionSqlName as name } from '@/app/discussions/readSql';
import { readRetainedSessionMachineBinding } from '@/app/session/messages/sessionInputAdmission';
import { pendingNativeAnswerWhere } from '@/app/session/pending/pendingQueueVisibility';
import { isStoredSessionProcessLost } from '@/app/session/turns/parseSessionTurnState';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { getDbProviderFromEnv, prismaRuntime as sql } from '@/storage/prisma';

type OpenRequestCounts = Readonly<{
    active?: boolean | null;
    archivedAt?: Date | null;
    latestTurnStatus?: string | null;
    lastRuntimeIssue?: string | null;
    pendingPermissionRequestCount?: number | null;
    pendingUserActionRequestCount?: number | null;
}>;

export type NativeRequestAttentionFacts = Readonly<{
    unansweredNativeRequestHeldByAwayMachine?: boolean;
    unansweredNativeRequestOfLostProcess?: boolean;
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
    tx: Pick<Tx, '$queryRaw' | 'machine' | 'sessionPendingMessage'>, rows: readonly Row[],
): Promise<readonly Row[]> {
    const inactive = rows.filter(row => row.active === false && row.archivedAt == null && countNativeRequests(row) > 0);
    if (inactive.length === 0) return rows;
    // Its questions still wait for the person, whose answer reaches the agent after a resume. Its permissions ended with it.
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

    // Encrypted answers cannot be matched to individual requests. Multiple kept answers may
    // all target the same request, so only a single open native request can be suppressed.
    const answerCandidates = rows.filter(row => (held.has(row.id) || lost.has(row.id)) && countNativeRequests(row) === 1).map(row => row.id);
    for (const chunk of portableQueryChunks({ values: answerCandidates, bindingsPerValue: 1, fixedBindings: 4 })) {
        const answered = await tx.sessionPendingMessage.groupBy({
            by: ['sessionId'],
            where: { sessionId: { in: [...chunk] }, status: 'queued', targetExecutionRunId: null, ...pendingNativeAnswerWhere() },
        });
        for (const answer of answered) {
            held.delete(answer.sessionId);
            lost.delete(answer.sessionId);
        }
    }
    return held.size === 0 && lost.size === 0 ? rows : rows.map(row => held.has(row.id)
        ? { ...row, unansweredNativeRequestHeldByAwayMachine: true }
        : lost.has(row.id) ? { ...row, unansweredNativeRequestOfLostProcess: true } : row);
}

export function readLiveNativeRequestCounts(row: OpenRequestCounts & NativeRequestAttentionFacts, hasLiveFacts: boolean) {
    const nativeOpen = hasLiveFacts && row.archivedAt == null && (row.unansweredNativeRequestHeldByAwayMachine === true
        || isSessionRuntimeRunningV1({ active: row.active, presence: 'unknown' }, false));
    return {
        permission: nativeOpen ? row.pendingPermissionRequestCount ?? 0 : 0,
        userAction: nativeOpen || (hasLiveFacts && row.unansweredNativeRequestOfLostProcess === true) ? row.pendingUserActionRequestCount ?? 0 : 0,
    };
}
