import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installSettingsViewCommonModuleMocks } from '@/components/settings/settingsViewTestHelpers';
import { SESSION_SPAWN_NEW_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Platform boundaries only: the Teams directory runs its real owner behind the Home HTTP boundary.
installSettingsViewCommonModuleMocks({ storage: 'real' });
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { ApprovalPreviewFacts } = await import('./ApprovalPreviewCard');
const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');

const NOTICE = 'approvals.preview.team-credential-defaults';
const TEAMS_LIST_PATH = '/v1/teams/list';

async function renderStartReview(teams: readonly Readonly<{ id: string; name: string }>[]) {
    const home = await harness.addHome({ name: 'Studio', serverUrl: 'https://studio.example', accountId: 'member-a',
        teamsEnabled: true, active: true });
    await harness.selectHomes([home]);
    harness.answer(home, '/v1/home/governance/eligibility/get', { body: { teamsEnabled: true, createTeam: false,
        createTeamForChosenAccount: false, teamCreationPolicy: 'managed_only', administratorNames: [], showTeams: true } });
    harness.answer(home, TEAMS_LIST_PATH, { body: { items: teams.map(team => teamSummaryFixture(team)), nextCursor: null } });
    const screen = await renderScreen(<ApprovalPreviewFacts serverId={home}
        request={{ actionId: SESSION_SPAWN_NEW_ACTION_ID_V1, actionArgs: {} }}
        preview={{ teamCredentialDefaults: 'unavailable_without_requester_team' }} />);
    await waitForHomeGovernance(() => harness.requestsFor(TEAMS_LIST_PATH).length > 0);
    return screen;
}

describe('a start that cannot use Team credential defaults', () => {
    beforeEach(async () => {
        resetTeamsSnapshotsForTests();
        resetTeamsDirectoryEngineForTests();
        await harness.reset();
        await harness.selectHomes([]);
    });
    afterEach(() => standardCleanup());

    it('says so to a person in a Team', async () => {
        const screen = await renderStartReview([{ id: 'team-1', name: 'Acme' }]);
        await waitForHomeGovernance(() => screen.findByTestId(NOTICE) !== null);
    });

    it('says nothing about a Team to a person without one', async () => {
        const screen = await renderStartReview([]);
        await new Promise(resolve => setTimeout(resolve, 20));
        expect(screen.findByTestId(NOTICE)).toBeNull();
    });
});
