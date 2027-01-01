import type { Tx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';

/** Clear only Review handover fields that name the erased Account. */
export async function eraseReviewHandoversForAccountInTx(tx: Tx, accountId: string): Promise<void> {
    const { AnyNull, DbNull } = getActivePrismaRuntime();
    const rows = await tx.reviewMetadata.findMany({
        where: { OR: [{ handover: { not: AnyNull } }, { owningTask: { not: AnyNull } }, { handoverRecipientAccountId: accountId }] },
        select: { artifactId: true, handoverRecipientAccountId: true, handover: true, owningTask: true },
    });
    for (const row of rows) {
        const handover = row.handover && typeof row.handover === 'object' && !Array.isArray(row.handover)
            ? row.handover as Record<string, unknown> : undefined;
        const owningTask = row.owningTask && typeof row.owningTask === 'object' && !Array.isArray(row.owningTask)
            ? row.owningTask as Record<string, unknown> : undefined;
        const clearHandover = row.handoverRecipientAccountId === accountId
            || handover?.giverAccountId === accountId;
        const clearTask = owningTask?.ownerAccountId === accountId;
        if (!clearHandover && !clearTask) continue;
        await tx.reviewMetadata.update({ where: { artifactId: row.artifactId }, data: {
            ...(clearHandover ? { handoverRecipientAccountId: null, handover: DbNull } : {}),
            ...(clearTask ? { owningTask: DbNull } : {}),
        } });
    }
}
