import type { TeamCapabilitiesV1 } from '@happier-dev/protocol/teams';

import { useFeatureDecisions } from '@/hooks/server/useFeatureDecision';

const TEAM_OVERVIEW_PLAN_FEATURES = ['plans', 'plans.paid'] as const;

export function useTeamOverviewDestinations(serverId: string, capabilities: TeamCapabilitiesV1) {
    const features = useFeatureDecisions(TEAM_OVERVIEW_PLAN_FEATURES, { scopeKind: 'spawn', serverId });
    const plansState = features.plans?.state;
    return {
        plansState,
        destinations: resolveTeamOverviewDestinationIds(capabilities, {
            plans: plansState === 'enabled',
            paidPlans: features['plans.paid']?.state === 'enabled',
        }),
    };
}

export type TeamOverviewDestinationId =
    | 'members'
    | 'seats'
    | 'usage'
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
 * Seats use the Home's paid plans feature and the billing owner capability.
 * Usage uses the Home's plans feature and the Team admin capability.
 */
export function resolveTeamOverviewDestinationIds(
    capabilities: TeamCapabilitiesV1,
    options: Readonly<{ plans: boolean; paidPlans: boolean }> = { plans: false, paidPlans: false },
): readonly TeamOverviewDestinationId[] {
    const rows: TeamOverviewDestinationId[] = [];
    if (capabilities.viewRoster) rows.push('members');
    if (options.paidPlans && capabilities.manageOwners) rows.push('seats');
    if (options.plans && capabilities.manageMembers) rows.push('usage');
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
