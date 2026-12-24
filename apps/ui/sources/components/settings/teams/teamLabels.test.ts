import { describe, expect, it } from 'vitest';

import { teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';

import { isTeamViewerSuspended } from './teamLabels';

describe('isTeamViewerSuspended', () => {
    // The Home withdraws every capability from both; only the first is suspended.
    it.each([
        { who: 'a suspended member', team: { capabilities: teamCapabilitiesFixture({ viewTeam: false, viewRoster: false }) }, suspended: true },
        { who: 'a member whose sign-in the Team does not accept', team: { capabilities: teamCapabilitiesFixture({ viewTeam: false, viewRoster: false }),
            authenticationQualification: { ok: false as const, error: 'team_authentication_required' as const } }, suspended: false },
    ])('tells $who apart', ({ team, suspended }) => {
        expect(isTeamViewerSuspended(teamSummaryFixture({ viewerRole: 'member', ...team }))).toBe(suspended);
    });
});
