import * as React from 'react';
import type { TeamMembersListFilterV1 } from '@happier-dev/protocol/teams';

import { TeamMembersView } from '@/components/settings/teams/members/TeamMembersScreen';
import { TeamSectionPageHeader } from '@/components/settings/teams/TeamSection';
import type { TeamSectionContext } from '@/components/settings/teams/teamSectionContext';
import { accountDisplayProfileFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamCapabilitiesFixture, teamMembershipFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import type { TeamMembersRoster } from '@/hooks/teams/useTeamMembersRoster';
import { t } from '@/text';

/**
 * Dev-only: the Team Members page through the real view, as its owner sees it: their own row carries Leave Team, the
 * others open a person. Nothing reads or writes an Account; every action is inert.
 */
const SERVER_ID = 'team-members-specimen';
const SCOPE = Object.freeze({ serverId: SERVER_ID, accountId: 'persona-maya' });
const ADDRESS = Object.freeze({ serverId: SERVER_ID, teamId: 'team-northstar' });
const JOINED = Date.UTC(2026, 11, 11);
const noop = () => {};
const resolved = async () => {};

const TEAM = teamSummaryFixture({
    id: ADDRESS.teamId,
    name: 'Northstar Studio',
    viewerRole: 'owner',
    capabilities: teamCapabilitiesFixture({ manageMembers: true, manageInvitations: true, manageGroups: true, manageSettings: true, leave: true }),
    counts: { members: 3, suspendedMembers: 0, groups: 0, waitingInvitations: 0 },
});

function member(id: string, first: string, last: string, role: 'owner' | 'admin' | 'member') {
    return teamMembershipFixture({
        id: `membership-${id}`,
        teamId: ADDRESS.teamId,
        accountId: `persona-${id}`,
        role,
        joinedAt: JOINED,
        account: accountDisplayProfileFixture(first, { name: `${first} ${last}`, lastName: last }),
    });
}

const ROSTER: TeamMembersRoster = {
    rows: [member('maya', 'Maya', 'Park', 'owner'), member('alex', 'Alex', 'Rivera', 'admin'), member('jules', 'Jules', 'Chen', 'member')],
    status: 'ready',
    error: null,
    hasMore: false,
    loadMore: resolved,
    reload: resolved,
};

const CONTEXT: TeamSectionContext = {
    scope: SCOPE,
    address: ADDRESS,
    homeName: 'Personal Home',
    team: TEAM,
    staleReadFailure: null,
    mutationsAvailable: true,
    archived: false,
    canMutate: true,
    approvalPending: false,
    refresh: noop,
    requestApproval: noop,
    settleLeave: noop,
};

export function TeamMembersSpecimen() {
    const [filter, setFilter] = React.useState<TeamMembersListFilterV1>('all');
    const [query, setQuery] = React.useState('');
    const header = (
        <TeamSectionPageHeader title={t('teams.tabs.members')} description={t('teams.pages.members')} teamName={TEAM.name} homeName={CONTEXT.homeName} />
    );
    return <TeamMembersView context={CONTEXT} header={header} roster={ROSTER} filter={filter} setFilter={setFilter} query={query} setQuery={setQuery} />;
}
