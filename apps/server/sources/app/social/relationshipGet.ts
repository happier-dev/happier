import { RelationshipStatus, type PrismaClientType, type TransactionClient, type RelationshipStatus as RelationshipStatusType } from "@/storage/prisma";

export type RelationshipRowSnapshot = Readonly<{
    status: RelationshipStatusType;
    lastNotifiedAt: Date | null;
    exists: boolean;
}>;

export async function relationshipGet(tx: TransactionClient | PrismaClientType, from: string, to: string): Promise<RelationshipStatusType> {
    const relationship = await tx.userRelationship.findUnique({
        where: {
            fromUserId_toUserId: {
                fromUserId: from,
                toUserId: to,
            },
        },
        select: { status: true },
    });
    return relationship?.status || RelationshipStatus.none;
}

export async function relationshipGetPair(
    tx: TransactionClient | PrismaClientType,
    from: string,
    to: string,
): Promise<Readonly<{ forward: RelationshipRowSnapshot; reverse: RelationshipRowSnapshot }>> {
    const rows = await tx.userRelationship.findMany({
        where: {
            OR: [
                { fromUserId: from, toUserId: to },
                { fromUserId: to, toUserId: from },
            ],
        },
        select: {
            fromUserId: true,
            toUserId: true,
            status: true,
            lastNotifiedAt: true,
        },
    });
    const forwardRow = rows.find((row) => row.fromUserId === from && row.toUserId === to);
    const reverseRow = rows.find((row) => row.fromUserId === to && row.toUserId === from);
    return {
        forward: forwardRow
            ? { status: forwardRow.status, lastNotifiedAt: forwardRow.lastNotifiedAt, exists: true }
            : { status: RelationshipStatus.none, lastNotifiedAt: null, exists: false },
        reverse: reverseRow
            ? { status: reverseRow.status, lastNotifiedAt: reverseRow.lastNotifiedAt, exists: true }
            : { status: RelationshipStatus.none, lastNotifiedAt: null, exists: false },
    };
}
