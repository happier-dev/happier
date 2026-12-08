import type { SessionUsageLimitWaitStateV1, SessionUsageLimitWaitV1 } from '@happier-dev/protocol/sessions/state/valueSchemas/usageLimitRecovery';

import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';

export async function publishSessionUsageLimitWaitInTx(tx: Tx, input: Readonly<{
    sessionId: string; accountId: string; intentRevision: number; wait: SessionUsageLimitWaitStateV1;
}>): Promise<void> {
    const value = {
        armed: input.wait.status === 'armed',
        intentRevision: input.intentRevision,
        dueAtMs: input.wait.dueAtMs === null ? null : BigInt(input.wait.dueAtMs),
    };
    await tx.sessionUsageLimitWait.upsert({
        where: { sessionId: input.sessionId },
        create: { ...value, sessionId: input.sessionId, accountId: input.accountId },
        update: value,
    });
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
