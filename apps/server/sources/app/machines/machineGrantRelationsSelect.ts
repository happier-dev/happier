import { resourceGrantRelationsSelect } from '@/app/teams/resourceGrantRelationsSelect';

/** Machine grant relation projection shared by permission and admission reads. */
export function machineGrantRelationsSelect(actorAccountId?: string) {
    const { grants } = resourceGrantRelationsSelect(actorAccountId);
    return { grants: { ...grants, select: { ...grants.select,
        teamGroup: { select: { ...grants.select.teamGroup.select, teamId: true } },
    } } } as const;
}
