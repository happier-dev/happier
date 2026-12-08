import { db } from '@/storage/db';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import type { SessionManagerPendingNoticeV1 } from '@happier-dev/protocol/sessions/follow/sessionManagerV1';

/** Called only by the transaction that changes the child's current manager. */
export async function publishPendingManagerNoticesInTx(tx: Tx, childIds: readonly string[]): Promise<void> {
    for (const ids of portableQueryChunks({ values: [...new Set(childIds)], bindingsPerValue: 4, fixedBindings: 2 })) {
        const existing = await tx.sessionManagerNotice.findMany({ where: { sessionId: { in: [...ids] } }, select: { sessionId: true } });
        const present = new Set(existing.map(row => row.sessionId));
        const priorIds = ids.filter(id => present.has(id));
        if (priorIds.length) {
            await tx.sessionManagerNotice.updateMany({ where: { sessionId: { in: priorIds } },
                data: { acknowledged: false, revision: { increment: 1 } } });
        }
        const newIds = ids.filter(id => !present.has(id));
        if (newIds.length) {
            const children = await tx.session.findMany({ where: { id: { in: newIds } }, select: { id: true, accountId: true } });
            await tx.sessionManagerNotice.createMany({ data: children.map(child => ({ sessionId: child.id, accountId: child.accountId })) });
        }
    }
}

export async function listPendingManagerNotices(input: Readonly<{
    accountId: string; sessionId?: string; cursor?: string; limit: number;
}>): Promise<Readonly<{ notices: SessionManagerPendingNoticeV1[]; nextCursor: string | null }>> {
    const rows = await db.sessionManagerNotice.findMany({
        where: {
            accountId: input.accountId,
            session: { accountId: input.accountId },
            acknowledged: false,
            sessionId: { equals: input.sessionId, gt: input.cursor },
        },
        orderBy: { sessionId: 'asc' }, take: input.limit + 1,
        select: { sessionId: true, revision: true },
    });
    const page = rows.slice(0, input.limit);
    return {
        notices: page.map(row => ({ ...row, state: 'pending' })),
        nextCursor: rows.length > input.limit ? page.at(-1)?.sessionId ?? null : null,
    };
}

export async function acknowledgeManagerNotice(input: Readonly<{ accountId: string; sessionId: string; revision: number }>):
    Promise<'acknowledged' | 'stale' | 'missing'> {
    const owner = { accountId: input.accountId, sessionId: input.sessionId, session: { accountId: input.accountId } };
    const updated = await db.sessionManagerNotice.updateMany({
        where: { ...owner, revision: input.revision, acknowledged: false }, data: { acknowledged: true },
    });
    if (updated.count) return 'acknowledged';
    const current = await db.sessionManagerNotice.findFirst({ where: owner, select: { revision: true, acknowledged: true } });
    if (!current) return 'missing';
    return current.revision === input.revision && current.acknowledged ? 'acknowledged' : 'stale';
}
