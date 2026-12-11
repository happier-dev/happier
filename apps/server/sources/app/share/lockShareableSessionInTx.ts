import { lockPostgresSessionForWriteInTx } from '@/app/session/inSessionWriteTx';
import { getActiveDbProvider } from '@/storage/prisma';
import type { Tx } from '@/storage/inTx';

export async function lockShareableSessionInTx(tx: Tx, sessionId: string) {
    const postgres = getActiveDbProvider() === 'postgres';
    if (postgres) await lockPostgresSessionForWriteInTx(tx, sessionId);
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: { cloudCopyLeftAt: true, encryptionMode: true, updatedAt: true },
    });
    if (!session || session.cloudCopyLeftAt !== null) return null;
    if (postgres) return session;
    // Share creation and cloud copy removal serialize on the same Session row.
    const claim = await tx.session.updateMany({
        where: { id: sessionId, cloudCopyLeftAt: null, updatedAt: session.updatedAt },
        data: { updatedAt: session.updatedAt },
    });
    return claim.count === 1 ? session : null;
}
