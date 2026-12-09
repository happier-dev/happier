import { RelationshipStatus, type RelationshipStatus as RelationshipStatusType, type TransactionClient } from "@/storage/prisma";

export type RelationshipBatchWrite = Readonly<{
    from: string;
    to: string;
    status: RelationshipStatusType;
    exists: boolean;
    lastNotifiedAt?: Date;
}>;

export async function relationshipSet(tx: TransactionClient, from: string, to: string, status: RelationshipStatusType, lastNotifiedAt?: Date) {
    const acceptedAt = status === RelationshipStatus.friend ? new Date() : null;
    await tx.userRelationship.upsert({
        where: {
            fromUserId_toUserId: {
                fromUserId: from,
                toUserId: to,
            },
        },
        create: {
            fromUserId: from,
            toUserId: to,
            status,
            acceptedAt,
            lastNotifiedAt: lastNotifiedAt ?? null,
        },
        update: {
            status,
            acceptedAt,
            // Preserve existing lastNotifiedAt when omitted; only overwrite when explicitly provided.
            ...(lastNotifiedAt !== undefined ? { lastNotifiedAt } : {}),
        },
    });
}

export async function relationshipSetBatch(
    tx: TransactionClient,
    writes: readonly RelationshipBatchWrite[],
): Promise<void> {
    if (writes.length === 0) return;
    const now = new Date();
    const toCreate = writes.filter((write) => !write.exists);
    const toUpdate = writes.filter((write) => write.exists);

    if (toCreate.length > 0) {
        await tx.userRelationship.createMany({
            data: toCreate.map((write) => ({
                fromUserId: write.from,
                toUserId: write.to,
                status: write.status,
                acceptedAt: write.status === RelationshipStatus.friend ? now : null,
                lastNotifiedAt: write.lastNotifiedAt ?? null,
            })),
        });
    }

    if (toUpdate.length === 0) return;

    const uniformStatus = toUpdate[0]!.status;
    if (toUpdate.length > 1 && toUpdate.every((write) => write.status === uniformStatus && write.lastNotifiedAt === undefined)) {
        await tx.userRelationship.updateMany({
            where: {
                OR: toUpdate.map((write) => ({ fromUserId: write.from, toUserId: write.to })),
            },
            data: {
                status: uniformStatus,
                acceptedAt: uniformStatus === RelationshipStatus.friend ? now : null,
            },
        });
        return;
    }

    for (const write of toUpdate) {
        await tx.userRelationship.update({
            where: {
                fromUserId_toUserId: {
                    fromUserId: write.from,
                    toUserId: write.to,
                },
            },
            data: {
                status: write.status,
                acceptedAt: write.status === RelationshipStatus.friend ? now : null,
                ...(write.lastNotifiedAt !== undefined ? { lastNotifiedAt: write.lastNotifiedAt } : {}),
            },
            select: { fromUserId: true },
        });
    }
}
