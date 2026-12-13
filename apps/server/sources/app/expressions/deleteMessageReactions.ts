import type { Prisma } from '@prisma/client';

import type { Tx } from '@/storage/inTx';
import { portableQueryChunks } from '@/storage/portableQueryChunks';
import { storageSql } from '@/storage/storageSql';

/** Erases both actor kinds at the target owner; parent queries avoid collecting an entire transcript. */
async function deleteMessageReactionsForTargetQueryInTx(
    tx: Tx,
    targetKind: 'session_message' | 'discussion_message',
    targetIds: Prisma.Sql,
): Promise<void> {
    const { sql, identifier: id } = storageSql();
    await tx.$executeRaw(sql.sql`
        DELETE FROM ${id('MessageReaction')}
        WHERE ${id('targetKind')} = ${targetKind} AND ${id('targetId')} IN (${targetIds})
    `);
    if (targetKind === 'discussion_message') {
        await tx.$executeRaw(sql.sql`
            DELETE FROM ${id('PublicShareGuestReaction')}
            WHERE ${id('targetId')} IN (${targetIds})
        `);
    }
}

export async function deleteSessionMessageReactionsForSessionsInTx(tx: Tx, sessionIds: readonly string[]): Promise<void> {
    const { sql, identifier: id } = storageSql();
    for (const ids of portableQueryChunks({ values: sessionIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        await deleteMessageReactionsForTargetQueryInTx(tx, 'session_message', sql.sql`
            SELECT ${id('id')} FROM ${id('SessionMessage')} WHERE ${id('sessionId')} IN (${sql.join(ids)})
        `);
    }
}

export async function deleteDiscussionMessageReactionsInTx(
    tx: Tx,
    scope: Readonly<{ discussionId: string } | { ownerAccountId: string } | { messageIds: readonly string[] }>,
): Promise<void> {
    const { sql, identifier: id } = storageSql();
    if ('messageIds' in scope) {
        for (const ids of portableQueryChunks({ values: scope.messageIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            await deleteMessageReactionsForTargetQueryInTx(tx, 'discussion_message', sql.join(ids));
        }
        return;
    }
    const targetIds = 'discussionId' in scope
        ? sql.sql`
            SELECT ${id('id')} FROM ${id('DiscussionMessage')} WHERE ${id('discussionId')} = ${scope.discussionId}
        `
        : sql.sql`
            SELECT m.${id('id')} FROM ${id('DiscussionMessage')} m
            JOIN ${id('Discussion')} d ON m.${id('discussionId')} = d.${id('id')}
            WHERE d.${id('ownerAccountId')} = ${scope.ownerAccountId}
        `;
    await deleteMessageReactionsForTargetQueryInTx(tx, 'discussion_message', targetIds);
}

/** Partial Session transcript deletion supplies only the exact messages removed in the transaction. */
export async function deleteMessageReactionsForMessageIdsInTx(tx: Tx, messageIds: readonly string[]): Promise<void> {
    for (const chunk of portableQueryChunks({ values: messageIds, bindingsPerValue: 1, fixedBindings: 1 })) {
        await tx.messageReaction.deleteMany({
            where: { targetKind: 'session_message', targetId: { in: [...chunk] } },
        });
    }
}
