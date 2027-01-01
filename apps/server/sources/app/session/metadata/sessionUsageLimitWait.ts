import type { SessionUsageLimitWaitStateV1, SessionUsageLimitWaitV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { acquireAccountChangePublicationLocksInTx } from '@/app/changes/markAccountChanged';
import { markSessionProjectionRecipientsChanged } from '@/app/session/changeTracking/markSessionProjectionRecipientsChanged';
import { db } from '@/storage/db';
import { jsonPathEquals } from '@/storage/jsonPathFilter';
import type { Tx } from '@/storage/inTx';

const ENDED_WAIT = { armed: false, dueAtMs: null } as const;

/** An archived Session waits for nothing: its runner may still report the wait it knew before the archive. */
export async function publishSessionUsageLimitWaitInTx(tx: Tx, input: Readonly<{
    sessionId: string; accountId: string; archived: boolean; intentRevision: number; wait: SessionUsageLimitWaitStateV1;
}>): Promise<void> {
    const value = {
        intentRevision: input.intentRevision,
        ...(input.wait.status === 'armed' && !input.archived
            ? { armed: true, dueAtMs: input.wait.dueAtMs === null ? null : BigInt(input.wait.dueAtMs) }
            : ENDED_WAIT),
    };
    await tx.sessionUsageLimitWait.upsert({
        where: { sessionId: input.sessionId },
        create: { ...value, sessionId: input.sessionId, accountId: input.accountId },
        update: value,
    });
}

/** Ends the wait and tells the Session's Account. The caller holds that Account's cursor. */
export async function endSessionUsageLimitWaitInTx(
    tx: Tx,
    session: Readonly<{ id: string; accountId: string }>,
    options?: Readonly<{ undatedOnly: true }>,
): Promise<void> {
    const ended = await tx.sessionUsageLimitWait.updateMany({
        where: { sessionId: session.id, armed: true, ...(options?.undatedOnly ? { dueAtMs: null } : {}) },
        data: ENDED_WAIT,
    });
    if (ended.count === 0) return;
    await markSessionProjectionRecipientsChanged({
        tx, sessionId: session.id, recipientAccountIds: [session.accountId], hint: { usageLimitWaitChanged: true },
        followSourceChanged: false, usageAccountingChanged: false, memoryInputsChanged: false,
    });
}

/**
 * Removing a Machine ends the waits of the Sessions placed on it, whichever Account owns them. A Session that
 * only kept a key there runs elsewhere and goes on waiting. Runs before the Machine's keys are deleted.
 */
export async function endMachineUsageLimitWaitsInTx(tx: Tx, machineId: string): Promise<void> {
    const waiting = await tx.session.findMany({
        where: { usageLimitWait: { armed: true }, accessKeys: { some: { machineId } },
            runtimeMachineTarget: jsonPathEquals(['machineId'], machineId) },
        select: { id: true, accountId: true },
    });
    await acquireAccountChangePublicationLocksInTx(tx, waiting.map(session => session.accountId), { sqliteWriterAlreadyHeld: true });
    for (const session of waiting) await endSessionUsageLimitWaitInTx(tx, session);
}

export async function readSessionUsageLimitWaits(input: Readonly<{
    accountId: string; sessionId?: string; cursor?: string; limit: number;
}>): Promise<Readonly<{ waits: SessionUsageLimitWaitV1[]; nextCursor: string | null }>> {
    const rows = await db.sessionUsageLimitWait.findMany({
        where: {
            accountId: input.accountId,
            session: { accountId: input.accountId, ...(input.sessionId ? {} : { archivedAt: null }) },
            ...(input.sessionId ? { sessionId: input.sessionId } : {
                armed: true,
                ...(input.cursor ? { sessionId: { gt: input.cursor } } : {}),
            }),
        },
        orderBy: { sessionId: 'asc' }, take: input.limit + 1,
        select: { sessionId: true, intentRevision: true, armed: true, dueAtMs: true },
    });
    const page = rows.slice(0, input.limit);
    return {
        waits: page.map(({ sessionId, intentRevision, armed, dueAtMs }) => armed
            ? { sessionId, intentRevision, status: 'armed', dueAtMs: dueAtMs === null ? null : Number(dueAtMs) }
            : { sessionId, intentRevision, status: 'cleared', dueAtMs: null }),
        nextCursor: rows.length > input.limit ? page.at(-1)?.sessionId ?? null : null,
    };
}
