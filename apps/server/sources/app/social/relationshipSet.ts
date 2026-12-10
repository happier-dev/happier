import { portableQueryChunks } from "@/storage/portableQueryChunks";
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
        const createRows = toCreate.map((write) => ({
            fromUserId: write.from,
            toUserId: write.to,
            status: write.status,
            acceptedAt: write.status === RelationshipStatus.friend ? now : null,
            lastNotifiedAt: write.lastNotifiedAt ?? null,
        }));
        for (const chunk of portableQueryChunks({ values: createRows, bindingsPerValue: 7, fixedBindings: 1 })) {
            await tx.userRelationship.createMany({ data: [...chunk] });
        }
    }

    if (toUpdate.length === 0) return;

    const groupedUpdates = new Map<string, {
        status: RelationshipStatusType;
        lastNotifiedAt: Date | undefined;
        pairs: Array<Readonly<{ fromUserId: string; toUserId: string }>>;
    }>();
    for (const write of toUpdate) {
        const key = `${write.status}\u0000${write.lastNotifiedAt === undefined ? "" : write.lastNotifiedAt.getTime()}`;
        const existing = groupedUpdates.get(key);
        if (existing) {
            existing.pairs.push({ fromUserId: write.from, toUserId: write.to });
        } else {
            groupedUpdates.set(key, {
                status: write.status,
                lastNotifiedAt: write.lastNotifiedAt,
                pairs: [{ fromUserId: write.from, toUserId: write.to }],
            });
        }
    }

    for (const group of groupedUpdates.values()) {
        const data = {
            status: group.status,
            acceptedAt: group.status === RelationshipStatus.friend ? now : null,
            ...(group.lastNotifiedAt !== undefined ? { lastNotifiedAt: group.lastNotifiedAt } : {}),
        };
        if (group.pairs.length === 1) {
            const pair = group.pairs[0]!;
            await tx.userRelationship.update({
                where: { fromUserId_toUserId: pair },
                data,
                select: { fromUserId: true },
            });
            continue;
        }
        for (const chunk of portableQueryChunks({ values: group.pairs, bindingsPerValue: 2, fixedBindings: 5 })) {
            await tx.userRelationship.updateMany({
                where: { OR: [...chunk] },
                data,
            });
        }
    }
}
