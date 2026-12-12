import type { Prisma } from '@prisma/client';

type SessionDeleteTarget = Readonly<{
    accountId: string;
    shares: ReadonlyArray<Readonly<{ sharedWithUserId: string }>>;
}>;

export async function loadSessionDeleteRecipients(
    tx: {
        session: {
            findFirst: (args: {
                where: Prisma.SessionWhereInput;
                select: { accountId: true; shares: { select: { sharedWithUserId: true } } };
            }) => Promise<SessionDeleteTarget | null>;
        };
    },
    params: {
        sessionId: string;
        ownerAccountId?: string | null;
        sessionWhereGuard?: Prisma.SessionWhereInput;
    },
): Promise<Readonly<{ accountId: string; recipientAccountIds: readonly string[] }> | null> {
    const where = params.ownerAccountId
        ? { id: params.sessionId, accountId: params.ownerAccountId, ...(params.sessionWhereGuard ?? null) }
        : { id: params.sessionId, ...(params.sessionWhereGuard ?? null) };

    const session = await tx.session.findFirst({
        where,
        select: {
            accountId: true,
            shares: {
                select: {
                    sharedWithUserId: true,
                },
            },
        },
    });
    if (!session) return null;
    return {
        accountId: session.accountId,
        recipientAccountIds: [...new Set([session.accountId, ...session.shares.map(share => share.sharedWithUserId)])].sort(),
    };
}
