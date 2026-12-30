import type { TeamCapabilitiesV1, TeamSummaryV1 } from '@happier-dev/protocol/teams';

import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';

const TEAM_OVERVIEW_PLAN_FEATURES = ['plans', 'plans.paid'] as const;

export function useTeamOverviewDestinations(serverId: string, team: Pick<TeamSummaryV1, 'capabilities' | 'hasPaidSeats'>) {
    const features = useFeatureDecisions(TEAM_OVERVIEW_PLAN_FEATURES, { scopeKind: 'spawn', serverId });
    const plansState = features.plans?.state;
    const paidPlansState = features['plans.paid']?.state;
    return {
        plansState,
        paidPlansState,
        destinations: resolveTeamOverviewDestinationIds(team.capabilities, {
            plans: plansState === 'enabled',
            paidPlans: paidPlansState === 'enabled',
            hasPaidSeats: team.hasPaidSeats === true,
        }),
    };
}

/**
 * Who manages the Team's credentials also manages the providers it pays itself. The Team's own projection doesn't carry
 * that authority; the Home grants it to exactly those who manage members, and decides again on every request.
 */
export function managesTeamCompute(capabilities: Pick<TeamCapabilitiesV1, 'manageMembers'>): boolean {
    return capabilities.manageMembers;
}

export type TeamOverviewDestinationId =
    | 'members'
    | 'seats'
    | 'usage'
    | 'compute'
    | 'groups'
    | 'invitations'
    | 'authentication'
    | 'settings';

/**
 * Pure presentation projection consumed by the Team overview.
 *
 * Members and Groups are reads, and the Home authorizes both on `viewRoster` — so
 * they are offered to every viewer the Home would actually answer, and the write
 * controls inside them stay gated on `manageMembers`/`manageGroups`. Gating the
 * destinations on the management capabilities instead would make the client
 * disagree with the server about who may read a roster, and would leave an
 * ordinary member looking at a Team with no contents at all. `viewTeam` alone is
 * not enough: a non-member Home administrator sees the Team but the roster and
 * Group reads refuse them unless they are recovering an ownerless Team (DR-20).
 *
 * Invitations, Authentication and Settings remain management destinations:
 * unlike the two rosters, their owners refuse a non-manager outright.
 *
 * Seats remain available to the billing owner of a paid Team after its Home stops selling seats.
 * Usage is the Team admins': it shows what members share, and the plan's use where the Home has plans.
 */
export function resolveTeamOverviewDestinationIds(
    capabilities: TeamCapabilitiesV1,
    options: Readonly<{ plans: boolean; paidPlans: boolean; hasPaidSeats?: boolean }> = { plans: false, paidPlans: false },
): readonly TeamOverviewDestinationId[] {
    const rows: TeamOverviewDestinationId[] = [];
    if (capabilities.viewRoster) rows.push('members');
    if (options.plans && (options.paidPlans || options.hasPaidSeats) && capabilities.manageOwners) rows.push('seats');
    if (capabilities.manageMembers) rows.push('usage');
    if (managesTeamCompute(capabilities)) rows.push('compute');
    if (capabilities.viewRoster) rows.push('groups');
    if (capabilities.manageInvitations) rows.push('invitations');
    if (capabilities.manageAuthentication) rows.push('authentication');
    if (
        capabilities.manageSettings
        || capabilities.managePolicy
        || capabilities.archiveTeam
        || capabilities.restoreTeam
    ) rows.push('settings');
    return Object.freeze(rows);
}
