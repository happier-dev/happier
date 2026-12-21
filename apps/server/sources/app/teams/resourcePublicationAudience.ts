import type { Tx } from '@/storage/inTx';
import { AccountStatus, TeamMembershipStatus } from '@/storage/enums.generated';
import { portableQueryChunks } from '@/storage/portableQueryChunks';

/** Payload-free resource invalidation reaches the Teams' current active recipients. */
export async function readTeamResourcePublicationAudiencesInTx(tx: Tx, teamIds: readonly string[]): Promise<string[]> {
    const uniqueTeamIds = [...new Set(teamIds)];
    if (uniqueTeamIds.length === 0) return [];
    const accountIds = new Set<string>();
    for (const chunk of portableQueryChunks({ values: uniqueTeamIds, bindingsPerValue: 1, fixedBindings: 4 })) {
        const rows = await tx.teamMembership.findMany({
            where: {
                teamId: { in: [...chunk] },
                status: TeamMembershipStatus.active,
                account: { status: AccountStatus.active },
            },
            select: { accountId: true },
            distinct: ['accountId'],
        });
        for (const member of rows) accountIds.add(member.accountId);
    }
    return [...accountIds];
}

/** Payload-free resource invalidation reaches the Team's current active recipients. */
export async function readTeamResourcePublicationAudienceInTx(tx: Tx, teamId: string): Promise<string[]> {
    return readTeamResourcePublicationAudiencesInTx(tx, [teamId]);
}
