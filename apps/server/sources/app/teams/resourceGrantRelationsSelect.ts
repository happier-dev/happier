/** Common relation projection; resource identity and persisted mode remain adapter-owned. */
export function resourceGrantRelationsSelect(actorAccountId?: string | readonly string[]) {
    const accountFilter = actorAccountId === undefined ? {} : {
        accountId: typeof actorAccountId === 'string' ? actorAccountId : { in: [...actorAccountId] },
    };
    return { grants: {
        ...(actorAccountId === undefined ? {} : { where: { OR: [
            accountFilter, { teamId: { not: null } }, { teamGroupId: { not: null } },
        ] } }),
        select: { id: true, principalKind: true, accountId: true, teamId: true, teamGroupId: true, accessLevel: true,
            account: { select: { status: true } },
            team: { select: { archivedAt: true, memberships: { where: accountFilter, select: {
                accountId: true, status: true, role: true, account: { select: { status: true } },
            } } } },
            teamGroup: { select: { archivedAt: true, team: { select: { archivedAt: true } },
                memberships: { where: { teamMembership: accountFilter }, select: { teamMembership: {
                    select: { accountId: true, status: true, account: { select: { status: true } } },
                } } },
            } },
        },
    } } as const;
}

/** The same relations with what decides whether the caller's credential may use each Team. */
export function resourceGrantCredentialRelationsSelect(actorAccountId?: string | readonly string[]) {
    const { grants } = resourceGrantRelationsSelect(actorAccountId);
    const { team, teamGroup } = grants.select;
    return { ...grants, select: { ...grants.select,
        team: { select: { ...team.select, id: true, authenticationPolicy: true } },
        teamGroup: { select: { ...teamGroup.select, teamId: true, team: { select: { ...teamGroup.select.team.select, id: true, authenticationPolicy: true } } } },
    } } as const;
}
