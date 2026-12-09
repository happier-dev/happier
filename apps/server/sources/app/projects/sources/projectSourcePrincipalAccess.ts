import type { ProjectSourceGrantV1, ProjectSourceOwnerV1 } from '@happier-dev/protocol/projects/sources/projectSourceV1';
import { isTeamPrincipalRoleV1 } from '@happier-dev/protocol/teams';
import type { TeamRole } from '@/storage/enums.generated';
import type { Tx } from '@/storage/inTx';
import { portableQueryChunks, portableQueryMaxChunkSize } from '@/storage/portableQueryChunks';
import { EFFECTIVE_TEAM_MEMBERSHIP_WHERE } from '@/app/teams/memberships/effectiveMembership';
import { resolveTeamGroupMembershipContextsInTx } from '@/app/teams/groups/effectiveGroupMembership';

export interface ProjectSourcePrincipalReadContext {
    readonly role: TeamRole;
    readonly groupIds: ReadonlySet<string>;
}

/** A group reference cannot outlive the Source principal scope that admitted it. */
export function projectSourceAdmitsGroup(principals: readonly ProjectSourceGrantV1['principal'][],
    group: Readonly<{ id: string; teamId: string }>,
): boolean {
    return principals.some(principal => principal.kind !== 'account' && principal.teamId === group.teamId
        && (principal.kind === 'team' || principal.groupId === group.id));
}

/** Source reads and selecting referenced principals consume the same visibility rule. */
export function projectSourcePrincipalCanRead(principal: ProjectSourceGrantV1['principal'], accountId: string,
    teamContext: (teamId: string) => ProjectSourcePrincipalReadContext | undefined,
): boolean {
    if (principal.kind === 'account') return principal.accountId === accountId;
    const context = teamContext(principal.teamId);
    if (!context) return false;
    return principal.kind === 'team' ? isTeamPrincipalRoleV1(context.role) : context.groupIds.has(principal.groupId);
}

/** Validate exact requested identities without enumerating the Source's audience or copying roles. */
export async function admitProjectSourcePrincipalSelectionInTx(tx: Tx,
    input: Readonly<{ owner: ProjectSourceOwnerV1; audience: readonly ProjectSourceGrantV1[];
        accountIds: readonly string[]; teamIds: readonly string[]; groups: readonly Readonly<{ id: string; teamId: string }>[] }>,
): Promise<boolean> {
    const sourcePrincipals = [input.owner, ...input.audience.map(grant => grant.principal)];
    const teamIds = [...new Set(sourcePrincipals.flatMap(principal => principal.kind === 'account' ? [] : [principal.teamId]))];
    const sourceTeamPrincipalIds = new Set<string>();
    const sourceGroupIdsByTeam = new Map<string, Set<string>>();
    for (const principal of sourcePrincipals) {
        if (principal.kind === 'team') sourceTeamPrincipalIds.add(principal.teamId);
        else if (principal.kind === 'group') {
            let groupIds = sourceGroupIdsByTeam.get(principal.teamId);
            if (!groupIds) { groupIds = new Set(); sourceGroupIdsByTeam.set(principal.teamId, groupIds); }
            groupIds.add(principal.groupId);
        }
    }
    // A whole Team is selectable only where the Source itself names that Team.
    const requestedTeamIds = [...new Set(input.teamIds)];
    if (requestedTeamIds.some(teamId => !sourceTeamPrincipalIds.has(teamId))) return false;
    if (requestedTeamIds.length > 0) {
        let activeTeams = 0;
        for (const ids of portableQueryChunks({ values: requestedTeamIds, bindingsPerValue: 1, fixedBindings: 1 })) {
            activeTeams += await tx.team.count({ where: { id: { in: [...ids] }, archivedAt: null } });
        }
        if (activeTeams !== requestedTeamIds.length) return false;
    }
    const requestedTeamIdsByGroupId = new Map<string, Set<string>>();
    for (const requested of input.groups) {
        let teams = requestedTeamIdsByGroupId.get(requested.id);
        if (!teams) { teams = new Set(); requestedTeamIdsByGroupId.set(requested.id, teams); }
        teams.add(requested.teamId);
    }
    const eligibleGroupIds = new Set<string>();
    for (const ids of portableQueryChunks({ values: [...requestedTeamIdsByGroupId.keys()], bindingsPerValue: 1, fixedBindings: 1 })) {
        const groups = await tx.teamGroup.findMany({ where: { id: { in: [...ids] }, archivedAt: null,
            team: { archivedAt: null } }, select: { id: true, teamId: true } });
        for (const group of groups) {
            const requestedTeams = requestedTeamIdsByGroupId.get(group.id);
            const groupAdmitted = sourceTeamPrincipalIds.has(group.teamId)
                || sourceGroupIdsByTeam.get(group.teamId)?.has(group.id) === true;
            if (groupAdmitted
                && (!requestedTeams || (requestedTeams.size === 1 && requestedTeams.has(group.teamId)))) {
                eligibleGroupIds.add(group.id);
            }
        }
    }
    if (input.groups.some(group => !eligibleGroupIds.has(group.id))) return false;
    const accountIds = [...new Set(input.accountIds)];
    const activeAccountIds = new Set<string>();
    for (const ids of portableQueryChunks({ values: accountIds, bindingsPerValue: 1, fixedBindings: 2 })) {
        const accounts = await tx.account.findMany({ where: { id: { in: [...ids] }, status: 'active' }, select: { id: true } });
        accounts.forEach(account => activeAccountIds.add(account.id));
    }
    if (accountIds.some(id => !activeAccountIds.has(id))) return false;
    const directAccountIds = new Set(sourcePrincipals.flatMap(principal => principal.kind === 'account' ? [principal.accountId] : []));
    const teamAccountIds = accountIds.filter(accountId => !directAccountIds.has(accountId));
    if (teamAccountIds.length === 0) return true;
    const contexts = new Map<string, Map<string, Omit<ProjectSourcePrincipalReadContext, 'groupIds'> & { groupIds: Set<string> }>>();
    const maxBatchedTeams = Math.max(1, Math.floor(portableQueryMaxChunkSize({ bindingsPerValue: 2, fixedBindings: 4 }) / 2));
    for (let teamOffset = 0; teamOffset < teamIds.length; teamOffset += maxBatchedTeams) {
        const teamChunk = teamIds.slice(teamOffset, teamOffset + maxBatchedTeams);
        for (const ids of portableQueryChunks({ values: teamAccountIds, bindingsPerValue: 1, fixedBindings: 3 + teamChunk.length })) {
            const memberships = await tx.teamMembership.findMany({
                where: {
                    ...EFFECTIVE_TEAM_MEMBERSHIP_WHERE,
                    teamId: { in: teamChunk },
                    accountId: { in: [...ids] },
                },
                select: { teamId: true, accountId: true, role: true },
            });
            for (const membership of memberships) {
                let accountContexts = contexts.get(membership.accountId);
                if (!accountContexts) { accountContexts = new Map(); contexts.set(membership.accountId, accountContexts); }
                accountContexts.set(membership.teamId, { role: membership.role, groupIds: new Set() });
            }
        }
    }
    const groupTeamIds = [...new Set(sourcePrincipals.flatMap(principal => principal.kind === 'group' ? [principal.teamId] : []))];
    for (let teamOffset = 0; teamOffset < groupTeamIds.length; teamOffset += maxBatchedTeams) {
        const groupTeamChunk = groupTeamIds.slice(teamOffset, teamOffset + maxBatchedTeams);
        for (const ids of portableQueryChunks({ values: teamAccountIds, bindingsPerValue: 1, fixedBindings: 3 + groupTeamChunk.length * 2 })) {
            const groups = await resolveTeamGroupMembershipContextsInTx(tx, {
                where: {
                    teamMembership: { teamId: { in: groupTeamChunk }, accountId: { in: [...ids] } },
                    group: { teamId: { in: groupTeamChunk } },
                },
            });
            for (const group of groups) {
                if (!group.effective) continue;
                contexts.get(group.accountId)?.get(group.teamId)?.groupIds.add(group.teamGroupId);
            }
        }
    }
    // This is structural eligibility of references. At dispatch the real actor's
    // credential is independently qualified by the existing Source admission.
    return teamAccountIds.every(accountId => {
        const accountContexts = contexts.get(accountId);
        if (!accountContexts) return false;
        for (const [teamId, context] of accountContexts) {
            if (sourceTeamPrincipalIds.has(teamId) && isTeamPrincipalRoleV1(context.role)) return true;
            const admittedGroups = sourceGroupIdsByTeam.get(teamId);
            if (admittedGroups) {
                for (const groupId of context.groupIds) {
                    if (admittedGroups.has(groupId)) return true;
                }
            }
        }
        return false;
    });
}
