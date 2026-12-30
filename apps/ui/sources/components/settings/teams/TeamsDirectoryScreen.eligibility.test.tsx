import * as React from 'react';
import { CurtainProbe, startTestLaunchCurtain } from '@/dev/testkit/harness/launchCurtainHarness';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { collectRenderedTestIds, createDeferred, renderScreen, standardCleanup, teamSummaryFixture } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';

import { installSettingsViewCommonModuleMocks } from '../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const routerPush = vi.hoisted(() => vi.fn());
const virtualizedBoundary = vi.hoisted(() => ({ props: null as Record<string, unknown> | null }));

// Native recycling is the boundary; keep the app's list normalization and adapters real.
vi.mock('@legendapp/list/react-native', async () => {
    const { createLegendListModuleMock } = await import('@/dev/testkit/mocks/legendList');
    return createLegendListModuleMock({ onCommit: props => { virtualizedBoundary.props = props; } });
});

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: routerPush, replace: vi.fn(), back: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
// Import the real screen at collection, after the boundaries: a cold import inside a test body can outlast it.
const { TeamsDirectoryScreen } = await import('./TeamsDirectoryScreen');
const { getActiveServerSnapshot } = await import('@/sync/domains/server/serverRuntime');
const { publishAppliedActiveServerSnapshot } = await import('@/sync/runtime/orchestration/appliedActiveServerRuntime');
const { storage } = await import('@/sync/domains/state/storage');
const { readHomeShownUnavailable } = await import('@/components/navigation/connectionStatus/HomeReachabilityGate');
const { primeServerFeaturesSnapshot, resetServerFeaturesClientForTests } = await import("@/sync/api/capabilities/serverFeaturesClient");

const ELIGIBILITY_PATH = '/v1/home/governance/eligibility/get';
const GOVERNANCE_PATH = '/v1/home/governance/get';
const TEAMS_LIST_PATH = '/v1/teams/list';

async function renderDirectory() {
    return renderScreen(<TeamsDirectoryScreen />);
}

beforeEach(async () => {
    const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
    const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
    const { resetHomeGovernanceEligibilitySnapshotsForTests } = await import(
        '@/sync/store/home/governance/homeGovernanceEligibilitySnapshots'
    );
    const { resetHomeGovernanceEligibilityEngineForTests } = await import(
        '@/sync/engine/home/governance/homeGovernanceEligibilityEngine'
    );
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetHomeGovernanceEligibilitySnapshotsForTests();
    resetHomeGovernanceEligibilityEngineForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    routerPush.mockReset();
    virtualizedBoundary.props = null;
});

afterEach(() => standardCleanup());

describe('TeamsDirectoryScreen Team-creation eligibility', () => {
    it('releases the focused directory when its Home becomes unavailable and stays gone on return', async () => {
        const launch = startTestLaunchCurtain();
        const answer = createDeferred<void>();
        const serverUrl = 'https://teams-launch.example';
        const home = await harness.addHome({ name: 'Studio', serverUrl, teamsEnabled: true });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [], nextCursor: null },
            respondAfter: answer.promise,
        });
        const previousHome = getActiveServerSnapshot();
        const { endpointStatus, endpointReason, socketStatus, syncError } = storage.getState();
        publishAppliedActiveServerSnapshot({ ...previousHome, serverId: home, serverUrl });
        storage.setState({ endpointStatus: 'online', endpointReason: null, socketStatus: 'connected', syncError: null });
        const page = (show: boolean) => <>{show && <TeamsDirectoryScreen />}<CurtainProbe /></>;
        const screen = await renderScreen(page(true));
        const curtain = () => screen.root.findByType('CurtainProbe').props.state;
        try {
            await vi.waitFor(() => expect(screen.findByTestId('teams-directory-loading')).not.toBeNull());
            expect(readHomeShownUnavailable(home)).toBe(false);
            launch.releaseShell();
            await launch.paint();
            expect(curtain()).toBe('up');

            await act(async () => { storage.setState({ endpointStatus: 'offline' }); });
            expect(readHomeShownUnavailable(home)).toBe(true);
            await launch.paint();
            expect(curtain()).toBe('leaving');
            await act(async () => { launch.finish(); });

            await screen.update(page(false));
            await act(async () => { storage.setState({ endpointStatus: 'online' }); });
            await screen.update(page(true));
            await vi.waitFor(() => expect(screen.findByTestId('teams-directory-loading')).not.toBeNull());
            await launch.paint();
            expect(curtain()).toBe('gone');
        } finally {
            await screen.unmount();
            answer.resolve();
            storage.setState({ endpointStatus, endpointReason, socketStatus, syncError });
            publishAppliedActiveServerSnapshot(previousHome, false);
            launch.dispose();
        }
    });

    it('searches the retained cross-Home directory inside one virtualized scroll owner', async () => {
        const homeA = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'member-a',
            teamsEnabled: true,
        });
        const homeB = await harness.addHome({
            name: 'Home B',
            serverUrl: 'https://home-b.example',
            accountId: 'member-b',
            teamsEnabled: true,
        });
        await harness.selectHomes([homeA, homeB]);
        harness.answer(homeA, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });
        harness.answer(homeB, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });
        // Search is offered once the list no longer fits at a glance (more than eight Teams).
        harness.answer(homeA, TEAMS_LIST_PATH, {
            body: {
                items: [
                    teamSummaryFixture({ id: 'alpha', name: 'Alpha' }),
                    ...Array.from({ length: 8 }, (_, i) => teamSummaryFixture({ id: `alpha-${i}`, name: `Alpha ${i}` })),
                ],
                nextCursor: null,
            },
        });
        harness.answer(homeB, TEAMS_LIST_PATH, {
            body: { items: [teamSummaryFixture({ id: 'beta', name: 'Beta' })], nextCursor: null },
        });

        const screen = await renderDirectory();
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain(`teams-row:${homeB}:beta`));

        expect(virtualizedBoundary.props?.['data-testid']).toBe('teams-directory-virtualized-list');
        expect(virtualizedBoundary.props?.maintainVisibleContentPosition).toBe(true);
        expect(screen.findByTestId('teams-directory-search')?.props.placeholder)
            .toBe('teams.directory.searchLoadedPlaceholder');

        await React.act(async () => {
            screen.findByTestId('teams-directory-search')?.props.onChangeText('beta');
        });

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain(`teams-row:${homeB}:beta`);
        expect(ids).not.toContain(`teams-row:${homeA}:alpha`);

        await React.act(async () => {
            screen.findByTestId('teams-directory-search')?.props.onChangeText('missing');
        });
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('teams-directory-search-empty');
    });

    it('retries a failed feature read for only the Home shown on the recovery row', async () => {
        const homeA = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', teamsEnabled: true });
        const homeB = await harness.addHome({ name: 'Home B', serverUrl: 'https://home-b.example' });
        await harness.selectHomes([homeA, homeB]);
        const featurePaths = ['/v1/features', '/v1/features/authenticated'];
        for (const path of featurePaths) harness.answer(homeB, path, { status: 503 });
        for (const [home, teamId] of [[homeA, 'alpha'], [homeB, 'beta']]) {
            harness.answer(home, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });
            harness.answer(home, TEAMS_LIST_PATH, { body: { items: [teamSummaryFixture({ id: teamId })], nextCursor: null } });
        }
        const screen = await renderDirectory();
        await vi.waitFor(() => expect(screen.findByTestId(`teams-row:${homeA}:alpha`)).not.toBeNull());
        await vi.waitFor(() => expect(screen.findByTestId(`teams-home-unavailable:${homeB}`)).not.toBeNull());
        const listReadsA = () => harness.requestsFor(TEAMS_LIST_PATH).filter(request => request.serverId === homeA).length;
        const before = listReadsA();
        const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
        for (const path of featurePaths) harness.answer(homeB, path, {
            body: createRootLayoutFeaturesResponse({ features: { teams: { enabled: true } } }),
        });
        await screen.pressByTestIdAsync('teams-directory-retry');
        await vi.waitFor(() => expect(screen.findByTestId(`teams-row:${homeB}:beta`)).not.toBeNull());
        expect(listReadsA()).toBe(before);
    });

    it('shows an update-required row for an unsupported Home without hiding a capable Home', async () => {
        const homeA = await harness.addHome({
            name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'member-a', teamsEnabled: true,
        });
        const homeB = await harness.addHome({
            name: 'Home B', serverUrl: 'https://home-b.example', accountId: 'member-b', teamsEnabled: true,
        });
        primeServerFeaturesSnapshot({
            serverId: homeB,
            snapshot: { status: 'unsupported', reason: 'invalid_payload', cause: 'schema' },
        });
        await harness.selectHomes([homeA, homeB]);
        harness.answer(homeA, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });
        harness.answer(homeA, TEAMS_LIST_PATH, {
            body: { items: [teamSummaryFixture({ id: 'alpha', name: 'Alpha' })], nextCursor: null },
        });

        const screen = await renderDirectory();
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(`teams-row:${homeA}:alpha`);
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(`teams-home-unavailable:${homeB}`);
        });

        expect(screen.getTextContent()).toContain('teams.unavailable.updateRequired');
        // Only the capable Home is read (its active and archived lists); the unsupported one never is.
        expect(new Set(harness.requestsFor(TEAMS_LIST_PATH).map((request) => request.serverId))).toEqual(new Set([homeA]));
    });

    it('offers ordinary creation only when a minimum Home projection currently permits it', async () => {
        const deniedHome = await harness.addHome({
            name: 'Managed Home',
            serverUrl: 'https://managed.example',
            accountId: 'member-a',
            teamsEnabled: true,
        });
        const allowedHome = await harness.addHome({
            name: 'Self-service Home',
            serverUrl: 'https://self-service.example',
            accountId: 'member-b',
            teamsEnabled: true,
        });
        await harness.selectHomes([deniedHome, allowedHome]);
        harness.answer(deniedHome, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(allowedHome, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(deniedHome, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });
        harness.answer(allowedHome, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: true, createTeamForChosenAccount: false } });

        const screen = await renderDirectory();
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('teams-directory-new');
        });

        screen.pressByTestId('teams-directory-new');
        expect(routerPush).toHaveBeenCalledWith('/settings/teams/new');
        expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(0);
        expect(new Set(harness.requestsFor(ELIGIBILITY_PATH).map((request) => request.serverId)))
            .toEqual(new Set([deniedHome, allowedHome]));
    });

    it('does not offer an ordinary create entry when every Home refuses it', async () => {
        const home = await harness.addHome({
            name: 'Managed Home',
            serverUrl: 'https://managed-only.example',
            accountId: 'member-a',
            teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });

        const screen = await renderDirectory();
        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('teams-directory-empty');
            expect(harness.requestsFor(ELIGIBILITY_PATH)).toHaveLength(1);
        });

        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('teams-directory-new');
        expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(0);
        // The page says why there is no way to create a Team, and who can.
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.directory.createDenied(homes=Managed Home)'));
    });

    it('names the administrators a member can ask when the one Home in view has them create Teams', async () => {
        const home = await harness.addHome({
            name: 'Studio', serverUrl: 'https://studio.example', accountId: 'member-a', teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, { body: {
            teamsEnabled: true,
            createTeam: false,
            createTeamForChosenAccount: false,
            teamCreationPolicy: 'managed_only',
            administratorNames: ['Ada Lovelace', 'grace'],
            showTeams: true,
        } });

        const screen = await renderDirectory();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.directory.createAdministered'));

        const text = screen.getTextContent();
        expect(text).toContain('Ada Lovelace');
        expect(text).toContain('grace');
        expect(text).not.toContain('teams.directory.createDenied');
        // No create action that could not succeed, and no policy link for a member.
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('teams-directory-new');
        expect(ids).not.toContain('teams-directory-empty-create');
        expect(ids).not.toContain('teams-directory-open-creation-policy');
    });

    it('shows the Home’s refusal even when its Team directory loaded', async () => {
        const home = await harness.addHome({
            name: 'Studio', serverUrl: 'https://studio.example', accountId: 'member-a', teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, { status: 404, body: { error: 'home_account_not_found' } });

        const screen = await renderDirectory();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('homeGovernance.errorAccountNotFound'));
        expect(screen.findByTestId('teams-directory-empty-create')).toBeNull();
        expect(screen.findByTestId('teams-directory-create-eligibility-retry')).toBeNull();
        expect(screen.getTextContent()).not.toContain('teams.directory.emptyStart');
    });

    it('tells a member that Team creation is off, with nothing to create', async () => {
        const home = await harness.addHome({
            name: 'Studio', serverUrl: 'https://studio.example', accountId: 'member-a', teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, { body: {
            teamsEnabled: true,
            createTeam: false,
            createTeamForChosenAccount: false,
            teamCreationPolicy: 'disabled',
            administratorNames: ['Ada Lovelace'],
            showTeams: true,
        } });

        const screen = await renderDirectory();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('teams.directory.createOff'));
        expect(screen.getTextContent()).not.toContain('Ada Lovelace');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('teams-directory-empty-create');
    });

    it('keeps a member\'s Teams under disabled creation and offers no create affordance', async () => {
        const home = await harness.addHome({
            name: 'Studio', serverUrl: 'https://studio.example', accountId: 'member-a', teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [teamSummaryFixture({ id: 'alpha', name: 'Alpha' })], nextCursor: null },
        });
        harness.answer(home, ELIGIBILITY_PATH, { body: {
            teamsEnabled: true,
            createTeam: false,
            createTeamForChosenAccount: false,
            teamCreationPolicy: 'disabled',
            administratorNames: [],
            showTeams: true,
        } });

        const screen = await renderDirectory();
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(`teams-row:${home}:alpha`));
        await vi.waitFor(() => expect(harness.requestsFor(ELIGIBILITY_PATH)).toHaveLength(1));
        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).not.toContain('teams-directory-new');
        expect(ids).not.toContain('teams-directory-empty-create');
    });

    it('offers an administrator of managed creation New Team and the policy that would let everyone create', async () => {
        const home = await harness.addHome({
            name: 'Studio', serverUrl: 'https://studio.example', accountId: 'admin-a', teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, { body: {
            teamsEnabled: true,
            createTeam: true,
            createTeamForChosenAccount: true,
            teamCreationPolicy: 'managed_only',
            administratorNames: ['Ada Lovelace'],
            showTeams: true,
        } });

        const screen = await renderDirectory();
        await vi.waitFor(() => {
            const ids = collectRenderedTestIds(screen.tree.toJSON());
            expect(ids).toContain('teams-directory-empty-create');
            expect(ids).toContain('teams-directory-open-creation-policy');
        });
        expect(screen.getTextContent()).not.toContain('teams.directory.createAdministered');

        await screen.pressByTestIdAsync('teams-directory-open-creation-policy');
        expect(routerPush).toHaveBeenCalledWith(
            `/settings/home/${encodeURIComponent(home)}/teams?setting=homeAdministration.teamsPolicy.teamCreationPolicy`,
        );
    });

    it('exposes pagination for the archived sequence after that section is opened', async () => {
        const home = await harness.addHome({
            name: 'Home A',
            serverUrl: 'https://home-a.example',
            accountId: 'member-a',
            teamsEnabled: true,
        });
        await harness.selectHomes([home]);
        harness.answer(home, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false } });
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [], nextCursor: null },
            select: (input) => (input as { archived?: unknown } | null)?.archived === 'archived'
                ? {
                    body: {
                        items: [teamSummaryFixture({ id: 'archived-1', archivedAt: 1_700_000_000_000 })],
                        nextCursor: 'archived-page-2',
                    },
                }
                : undefined,
        });

        const screen = await renderDirectory();
        await vi.waitFor(() => expect(collectRenderedTestIds(screen.tree.toJSON()))
            .toContain('teams-directory-toggle-archived'));
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('teams-directory-archived-load-more');

        await screen.pressByTestIdAsync('teams-directory-toggle-archived');

        await vi.waitFor(() => {
            expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('teams-directory-archived-load-more');
        });
    });
});
