import { resourceGrantRelationsSelect } from '@/app/teams/resourceGrantRelationsSelect';

/** Machine grant relation projection shared by permission and admission reads. */
export function machineGrantRelationsSelect(actorAccountId?: string) {
    const { grants } = resourceGrantRelationsSelect(actorAccountId);
    const { memberships: groupMemberships } = grants.select.teamGroup.select;
    return { grants: { ...grants, select: { ...grants.select,
        accessClass: true,
        accountSelfRestricted: true,
        memberRestrictions: {
            ...(actorAccountId === undefined ? {} : { where: { teamMembership: { accountId: actorAccountId } } }),
            select: { teamMembershipId: true },
        },
        team: { select: { ...grants.select.team.select,
            memberships: { ...grants.select.team.select.memberships, select: { ...grants.select.team.select.memberships.select, id: true } },
        } },
        teamGroup: { select: { ...grants.select.teamGroup.select, teamId: true,
            memberships: { ...groupMemberships, select: { teamMembership: {
                select: { ...groupMemberships.select.teamMembership.select, id: true },
            } } },
        } },
    } } } as const;
}
