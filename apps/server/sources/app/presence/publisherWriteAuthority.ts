import { hasCurrentSessionScopedMachineAccessInTx } from "@/app/api/socket/sessionScopedBinding";
import { readCurrentPublisherGeneration } from "@/app/presence/readCurrentPublisherGeneration";
import type { Tx } from "@/storage/inTx";
import { isPrismaErrorCode } from "@/storage/prisma";

export type TrustedPublisherFence = Readonly<{
    accountId: string;
    machineId: string;
    sessionId: string;
    publisherGeneration: bigint;
}>;

export type TrustedPendingPublisherFence = TrustedPublisherFence;

export async function readTrustedPublisherSession(params: Readonly<{
    tx: Tx;
    actorUserId: string;
    sessionId: string;
    fence: TrustedPublisherFence;
}>) {
    const { tx, actorUserId, sessionId, fence } = params;
    if (actorUserId !== fence.accountId || sessionId !== fence.sessionId) return null;
    if (!await hasCurrentSessionScopedMachineAccessInTx({ tx, ...fence })) return null;
    const session = await tx.session.findUnique({
        where: { id: sessionId },
        select: {
            accountId: true,
            active: true,
            archivedAt: true,
            lastActiveAt: true,
            publisherGeneration: true,
            publisherGenerationLastActiveAt: true,
            updatedAt: true,
        },
    });
    if (!session
        || session.accountId !== actorUserId
        || !session.active
        || session.archivedAt !== null
        || readCurrentPublisherGeneration(session) !== fence.publisherGeneration
    ) return null;

    // The generation identifies the publisher. Use the timestamps observed in this
    // transaction only to guard conditional writes against changes since this read.
    return {
        where: {
            id: sessionId,
            accountId: actorUserId,
            active: true,
            archivedAt: null,
            publisherGeneration: session.publisherGeneration,
            publisherGenerationLastActiveAt: session.lastActiveAt,
            lastActiveAt: session.lastActiveAt,
        },
        updatedAt: session.updatedAt,
    };
}

/**
 * Revalidates publisher authority and acquires the Session-row serialization point inside the
 * caller's transaction. The same-value write preserves application timestamps while preventing
 * a replacement registration from committing between this check and the caller's mutation.
 */
export async function acquireTrustedPendingPublisherAuthority(
    params: Parameters<typeof readTrustedPublisherSession>[0],
): Promise<boolean> {
    const session = await readTrustedPublisherSession(params);
    if (!session) return false;

    try {
        await params.tx.session.update({
            where: { ...session.where, updatedAt: session.updatedAt },
            data: { lastActiveAt: session.where.lastActiveAt, updatedAt: session.updatedAt },
            select: { id: true },
        });
        return true;
    } catch (error) {
        if (isPrismaErrorCode(error, "P2025")) return false;
        throw error;
    }
}
