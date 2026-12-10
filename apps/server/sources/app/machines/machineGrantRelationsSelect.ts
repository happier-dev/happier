import { resourceGrantRelationsSelect } from '@/app/teams/resourceGrantRelationsSelect';

/** Machine grant relation projection shared by permission and admission reads. */
export function machineGrantRelationsSelect(actorAccountId?: string) {
    const { grants } = resourceGrantRelationsSelect(actorAccountId);
    return { grants: { ...grants, select: { ...grants.select,
        accessClass: true,
        memberRestrictions: {
            ...(actorAccountId === undefined ? {} : { where: { teamMembership: { accountId: actorAccountId } } }),
            select: { teamMembershipId: true },
        },
        team: { select: { ...grants.select.team.select,
            memberships: { ...grants.select.team.select.memberships, select: { ...grants.select.team.select.memberships.select, id: true } },
        } },
        teamGroup: { select: { ...grants.select.teamGroup.select, teamId: true } },
    } } } as const;
}
