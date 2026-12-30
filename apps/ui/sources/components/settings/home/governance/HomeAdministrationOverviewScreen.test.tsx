import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1 } from '@happier-dev/protocol/changes';

// Imported from their own testkit modules rather than the `@/dev/testkit` barrel: see
// `HomeAdministrationPeopleScreen.test.tsx` for why the barrel would bind the real transports first.
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeAccountRowFixture,
    homeGovernanceProjectionFixture,
    homeMailDeliveryReadinessFixture,
    homePlansFixture,
    homeReachabilityFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { teamCapabilitiesFixture, teamSummaryFixture } from '@/dev/testkit/fixtures/teamFixtures';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen, type RenderScreenResult } from '@/dev/testkit/render/renderScreen';
import { ModalChromeHost } from '@/dev/testkit/harness/modalChromeHost';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const route = vi.hoisted(() => ({ pathname: '/settings/home' }));
const windowState = vi.hoisted(() => ({ width: 1440, height: 1000 }));
const routerPush = vi.hoisted(() => vi.fn());
const modal = vi.hoisted(() => ({
    show: null as null | ((config: unknown) => string),
    prompt: null as null | { mockResolvedValueOnce: (value: string | null) => void },
}));

// The Team field's menu opens in place, so its choices are part of the rendered tree.
vi.mock('@/components/ui/popover', async (importOriginal) =>
    (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/components/ui/lists/virtualized', () => ({
    VirtualizedList: (props: Record<string, any>) => React.createElement(
        'VirtualizedList',
        props,
        props.ListHeaderComponent,
        ...(props.data ?? []).map((item: unknown, index: number) => props.renderItem({ item, index })),
    ),
}));

installSettingsViewCommonModuleMocks({
    storage: 'real',
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        const dimensions = () => ({ width: windowState.width, height: windowState.height, scale: 1, fontScale: 1 });
        return createReactNativeWebMock({ useWindowDimensions: dimensions, Dimensions: { get: dimensions } });
    },
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({
            pathname: () => route.pathname,
            params: () => ({ serverId: route.pathname.split('/')[3] ?? '' }),
            navigation: { setOptions: vi.fn() },
            router: { push: routerPush, replace: vi.fn(), dismissTo: vi.fn() },
        }).module;
    },
    modal: async () => {
        const { createModalModuleMock } = await import('@/dev/testkit/mocks/modal');
        const mock = createModalModuleMock({ confirmResult: true });
        modal.show = mock.spies.show as unknown as (config: unknown) => string;
        modal.prompt = mock.spies.prompt as unknown as { mockResolvedValueOnce: (value: string | null) => void };
        return mock.module;
    },
});

// Only the network and the device credential store are replaced; the Home binding, engine, stores,
// the Team section and the invitation form below them are the production ones.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } = await import("@/sync/api/capabilities/serverFeaturesClient");
const { createRootLayoutFeaturesResponse } = await import('@/dev/testkit/fixtures/featureFixtures');
// Load the production graph after installing boundaries, before individual interaction deadlines.
const { HomeConsoleShell } = await import('./HomeConsoleNavigation');
const { HomeAdministrationOverviewScreen } = await import('./HomeAdministrationOverviewScreen');
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
const { resetHomeAccountRosterEngineForTests } = await import('@/sync/engine/home/governance/homeAccountRosterEngine');
const { resetHomeAccountRosterSnapshotsForTests } = await import('@/sync/store/home/governance/homeAccountRosterSnapshots');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const ACCOUNTS_PATH = '/v1/home/accounts/list';
const SETTINGS_PATH = '/v1/home/settings/get';
const MAIL_PATH = '/v1/home/mail-delivery/get';
const REACH_PATH = '/v1/home/reachability/get';
const SETTINGS_SET_PATH = '/v1/home/settings/set';
const TEAMS_LIST_PATH = '/v1/teams/list';
const TEAM_GET_PATH = '/v1/teams/get';
const INVITATION_LIST_PATH = '/v1/teams/invitations/list';
const ELIGIBILITY_PATH = '/v1/home/governance/eligibility/get';
const ECONOMICS_PATH = '/v1/home/economics/overview';
const ECONOMICS_ANALYSIS_PATH = '/v1/home/economics/analysis';

const ids = (screen: RenderScreenResult) => collectRenderedTestIds(screen.tree.toJSON());
const inOrder = (screen: RenderScreenResult, prefix: string) => ids(screen)
    .filter((id) => id.startsWith(prefix) && !id.slice(prefix.length).includes('.'))
    .map((id) => id.slice(prefix.length))
    .filter((id, index, all) => all.indexOf(id) === index);

/** A Home whose owners answered everything; a case replaces what it is about. */
async function addHome(features: Readonly<{ plansEnabled?: boolean; paidPlansEnabled?: boolean }> = {}): Promise<string> {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', accountId: 'account-ada', teamsEnabled: true, ...features });
    await harness.selectHomes([home]);
    harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
    harness.answer(home, ACCOUNTS_PATH, {
        body: {
            items: [
                homeAccountRowFixture('account-ada', { homeRole: 'owner' }),
                homeAccountRowFixture('account-bo', { homeRole: 'owner' }),
                homeAccountRowFixture('account-cy', { homeRole: 'admin' }),
                homeAccountRowFixture('account-di'),
            ],
            nextCursor: null,
        },
    });
    harness.answer(home, SETTINGS_PATH, { body: homeSettingsProjectionFixture({ entries: [] }) });
    harness.answer(home, MAIL_PATH, { body: homeMailDeliveryReadinessFixture() });
    harness.answer(home, REACH_PATH, { body: homeReachabilityFixture() });
    return home;
}

async function resetEngines() {
    const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
    resetHomeGovernanceEngineForTests();
}

async function renderOverview(home: string): Promise<RenderScreenResult> {
    route.pathname = `/settings/home/${home}`;
    await resetEngines();
    return renderScreen(
        <HomeConsoleShell serverId={home} rail="console"><HomeAdministrationOverviewScreen serverId={home} /></HomeConsoleShell>,
    );
}

beforeEach(async () => {
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    resetHomeAccountRosterEngineForTests();
    resetHomeAccountRosterSnapshotsForTests();
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    const { resetTeamsSnapshotsForTests } = await import('@/sync/store/teams/teamsSnapshots');
    const { resetTeamsDirectoryEngineForTests } = await import('@/sync/engine/teams/teamsDirectoryEngine');
    resetHomeGovernanceSnapshotsForTests();
    resetTeamsSnapshotsForTests();
    resetTeamsDirectoryEngineForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
    await harness.selectHomes([]);
    windowState.width = 1440;
    windowState.height = 1000;
    routerPush.mockReset();
    (modal.show as unknown as { mockClear?: () => void } | null)?.mockClear?.();
});

afterEach(() => {
    standardCleanup();
});

describe('Home console Overview (A)', () => {
    it('says what needs the owner, who owns the Home and what it is, and does not list the pages its sidebar already shows', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_PATH, {
            body: homeSettingsProjectionFixture({
                entries: [
                    homeSettingEntryFixture('METRICS_PORT', {
                        source: 'home', value: 70000, apply: 'restart',
                        applied: { value: 9090, pending: false, ignoredReason: 'out_of_bounds' },
                    }),
                    homeSettingEntryFixture('HAPPIER_SERVER_UI_DIR', {
                        source: 'home', value: '/srv/ui', apply: 'restart',
                        applied: { value: null, pending: true },
                    }),
                    homeSettingEntryFixture('HAPPIER_API_TRUST_PROXY', { source: 'deployment', value: true, fixed: true }),
                    homeSettingEntryFixture('HAPPIER_API_CORS_MAX_AGE_SECONDS', { source: 'deployment', value: 60, fixed: true }),
                    // WorkOS with only its API key: a sign-in platform half set up is trouble.
                    homeSettingEntryFixture('WORKOS_API_KEY', {
                        source: 'home', secretSet: true, apply: 'restart',
                        declaration: { type: 'string', section: 'policies', group: 'workos' },
                    }),
                    homeSettingEntryFixture('WORKOS_CLIENT_ID', {
                        apply: 'restart', declaration: { type: 'string', section: 'policies', group: 'workos' },
                    }),
                ],
            }),
        });
        harness.answer(home, MAIL_PATH, {
            body: homeMailDeliveryReadinessFixture({ transportConfigured: false, ready: false }),
        });
        harness.answer(home, REACH_PATH, {
            body: homeReachabilityFixture({ publicAddress: { url: null, source: 'none' } }),
        });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-attention:pending'));

        // What needs the owner, most urgent first, each from its owner's answer (lab `hcOverview-R`):
        // a value the last start refused, then the restart that applies saved changes, then sign-in
        // set-up, then the rest. Values the deployment fixes are healthy facts, never attention (DR-14).
        expect(inOrder(screen, 'home-overview-attention:')).toEqual(['ignored', 'pending', 'platform:workos', 'email', 'address']);
        expect(screen.getTextContent()).not.toContain('homeGovernance.overviewPage.fixedTitle');
        expect(screen.getTextContent()).toContain('homeGovernance.runtime.pendingRestart(count=1)');
        // The pending row names what waits, through the restart banner's own summary.
        expect(screen.getTextContent()).toContain('homeSettings.banner.pendingNames(');
        expect(screen.getTextContent()).not.toContain('homeGovernance.overviewPage.pendingBody');
        // A half-set platform says what it needs and what that blocks.
        expect(screen.getTextContent()).toContain('homeGovernance.overviewPage.workosNeedsClientIdBody');
        // This device cannot restart this Home's runtime, so the row leads to Runtime, which says where.
        await act(async () => screen.pressByTestId('home-overview-attention:pending.action'));
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${home}/runtime`);
        // A half-set platform leads to its own row, opened.
        await act(async () => screen.pressByTestId('home-overview-attention:platform:workos.action'));
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${home}/sign-in-providers?setting=${encodeURIComponent(
            'homeAdministration.signInProviders.workos',
        )}`);
        // Who owns it: the two active owners, then the People summary.
        expect(inOrder(screen, 'home-overview-owner:')).toEqual(['account-ada', 'account-bo']);
        expect(screen.getTextContent())
            .toContain('homeGovernance.overviewPage.peopleSummary(people=4,more=false,owners=2,admins=1)');
        expect(ids(screen)).toEqual(expect.arrayContaining(['home-overview-version', 'home-overview-address', 'home-overview-sign-in']));
        // The console's sidebar lists the pages; Overview does not repeat them.
        expect(ids(screen).filter((id) => /^home-admin-[a-z-]+-link$/.test(id))).toEqual([]);

        await act(async () => screen.pressByTestId('home-overview-attention:email.action'));
        expect(routerPush).toHaveBeenCalledWith(`/settings/home/${home}/email`);
    });

    it('keeps settings attention after a failed refresh and retries only settings', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_PATH, {
            body: homeSettingsProjectionFixture({ entries: [], configurationWarning: 'server_sample_master_secret' }),
        });
        const screen = await renderOverview(home);
        const warning = 'home-overview-attention:sampleSecret';
        const failure = 'home-overview-attention-failed:settings';
        await waitForHomeGovernance(() => expect(ids(screen)).toContain(warning));

        harness.answer(home, SETTINGS_PATH, { status: 503, body: { error: 'unavailable' } });
        const { publishHomeAccountChange } = await import('@/sync/runtime/orchestration/homeAccountChange');
        await act(async () => publishHomeAccountChange(home, [HOME_GOVERNANCE_ACCOUNT_CHANGE_ENTITY_ID_V1]));
        await waitForHomeGovernance(() => expect(ids(screen)).toContain(failure));
        expect(ids(screen)).toContain(warning);
        const otherReads = () => [MAIL_PATH, REACH_PATH].map(path => harness.requestsFor(path).length);
        const beforeRetry = otherReads();

        harness.answer(home, SETTINGS_PATH, { body: homeSettingsProjectionFixture({ entries: [], revision: 8 }) });
        await screen.pressByTestIdAsync(`${failure}-retry`);
        await waitForHomeGovernance(() => {
            expect(ids(screen)).not.toContain(failure);
            expect(ids(screen)).not.toContain(warning);
        });
        expect(otherReads()).toEqual(beforeRetry);
    });

    it('revisits Overview, Email and Reach without reading settled snapshots or the People roster again', async () => {
        const home = await addHome();
        windowState.width = 390;
        const owner = homeAccountRowFixture('account-ada', { homeRole: 'owner' });
        harness.answer(home, GOVERNANCE_PATH, { body: {
            ...homeGovernanceProjectionFixture({ activeOwnerCount: 1 }),
            activeOwners: [{ accountId: owner.accountId, profile: owner.profile }],
            totalAccountCount: 40,
        } });
        const { HomeAdministrationEmailScreen } = await import('./HomeAdministrationEmailScreen');
        const { HomeAdministrationReachScreen } = await import('./HomeAdministrationReachScreen');
        const screen = await renderOverview(home);
        const revisit = (page: React.ReactNode) => screen.update(
            <HomeConsoleShell serverId={home} rail="console">{page}</HomeConsoleShell>,
        );
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-owner:account-ada'));
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-address'));
        await revisit(<HomeAdministrationEmailScreen serverId={home} />);
        await revisit(<HomeAdministrationReachScreen serverId={home} />);
        await revisit(<HomeAdministrationOverviewScreen serverId={home} />);
        expect(ids(screen)).toContain('home-overview-owner:account-ada');
        expect(screen.getTextContent()).toContain('people=40');
        for (const path of [GOVERNANCE_PATH, SETTINGS_PATH, MAIL_PATH, REACH_PATH]) {
            expect(harness.requestsFor(path), path).toHaveLength(1);
        }
        expect(harness.requestsFor(ACCOUNTS_PATH)).toHaveLength(0);
    });

    it.each([
        { paid: false, catalogue: false, owner: true },
        { paid: false, catalogue: true, owner: true },
        { paid: true, catalogue: true, owner: true },
        { paid: false, catalogue: false, owner: false },
        { paid: false, catalogue: true, owner: false },
        { paid: true, catalogue: true, owner: false },
    ])('offers the right phone destinations (paid=$paid, catalogue=$catalogue, owner=$owner)', async ({ paid, catalogue, owner }) => {
        const home = await addHome({ plansEnabled: true, paidPlansEnabled: paid });
        windowState.width = 390;
        if (!owner) {
            const projection = homeGovernanceProjectionFixture();
            harness.answer(home, GOVERNANCE_PATH, { body: {
                ...projection,
                viewer: { ...projection.viewer, homeRole: 'admin' },
                capabilities: { ...projection.capabilities, manageHomeSettings: false },
            } });
        }
        const plans = homePlansFixture({ planIds: catalogue ? ['pro'] : [] });
        harness.answer(home, '/v1/plans', {
            body: { ...plans, plans: plans.plans.map((plan) => paid ? plan : { ...plan, prices: [] }) },
        });
        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => {
            expect(ids(screen)).toContain('home-overview-address');
            if (owner && !paid) expect(harness.requestsFor('/v1/plans')).toHaveLength(1);
            expect(ids(screen).includes('home-overview-plans')).toBe(owner && catalogue);
        });
    });

    it.each([
        { home: 'a current Home', counted: { accountsWithPositiveRevenue: 4_812 }, shown: '4,812' },
        { home: 'a Home that does not count them yet', counted: {}, shown: '\u2014' },
    ])('shows the month and its paying accounts from one Economics read on $home', async ({ counted, shown }) => {
        // Only a Home that sells plans shows its money on Overview.
        const home = await addHome({ plansEnabled: true, paidPlansEnabled: true });
        const period = { revenue: [], costs: null, fixedCosts: [] };
        harness.answer(home, ECONOMICS_PATH, { body: { ...period, ...counted } });
        harness.answer(home, ECONOMICS_ANALYSIS_PATH, { body: { view: 'overview', accountsWithPositiveRevenue: 7 } });
        const screen = await renderOverview(home);
        const payingValue = () => screen.getTextContent()
            .split('homeGovernance.economics.colPaying')[1]?.split('homeGovernance.economics.')[0] ?? '';
        await waitForHomeGovernance(() => expect(payingValue()).toContain(shown));
        expect(harness.requestsFor(ECONOMICS_PATH)).toHaveLength(1);
        expect(harness.requestsFor(ECONOMICS_ANALYSIS_PATH)).toHaveLength(0);
    });

    it('shows net revenue without presenting the same figure as profit when costs are missing', async () => {
        const home = await addHome({ plansEnabled: true, paidPlansEnabled: true });
        harness.answer(home, ECONOMICS_PATH, { body: {
            revenue: [{ currency: 'usd', grossCents: 187_000, feeCents: 1_000, netCents: 186_000, feeEstimated: false }],
            costs: null,
            fixedCosts: [],
            accountsWithPositiveRevenue: 1,
        } });
        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => {
            expect(screen.getTextContent()).toContain('homeGovernance.economics.incompleteTitle');
        });
        expect(screen.getTextContent().match(/\$1,860\.00/g)).toHaveLength(1);
    });

    it('uses the legacy governance response and People roster after an older Home refuses the projection', async () => {
        const home = await addHome();
        harness.answer(home, GOVERNANCE_PATH, { select: input => (
            typeof input === 'object' && input !== null && 'projection' in input
                ? { status: 400, body: { error: 'invalid_home_input' } }
                : { body: homeGovernanceProjectionFixture() }
        ) });
        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-owner:account-ada'));
        expect(harness.requestsFor(GOVERNANCE_PATH).map(request => request.input)).toEqual([
            { projection: 'administration_with_ownership' }, {},
        ]);
        expect(harness.requestsFor(ACCOUNTS_PATH)).toHaveLength(1);
    });

    it('drops healthy rows, and states a failed read in its own section while the rest still render', async () => {
        const home = await addHome();
        harness.answer(home, MAIL_PATH, { status: 500, body: { error: 'internal' } });
        harness.answer(home, ACCOUNTS_PATH, { status: 500, body: { error: 'internal' } });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-attention-failed:email'));
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-ownership-failed'));

        // Reach answered: its address is a fact, not a problem; nothing healthy asks for attention.
        expect(inOrder(screen, 'home-overview-attention:')).toEqual([]);
        expect(ids(screen)).toContain('home-overview-address');
        expect(ids(screen)).not.toContain('home-overview-attention-failed:reach');
        expect(ids(screen)).not.toContain('home-overview-attention-loading');
    });

    it('puts the sample master secret first while the Home reports it, and drops it once a read no longer does', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_PATH, { body: homeSettingsProjectionFixture({
            entries: [homeSettingEntryFixture('HAPPIER_SERVER_UI_DIR', {
                source: 'home', value: '/srv/ui', apply: 'restart', applied: { value: null, pending: true },
            })],
            configurationWarning: 'server_sample_master_secret',
        }) });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-attention:sampleSecret'));
        expect(inOrder(screen, 'home-overview-attention:')).toEqual(['sampleSecret', 'pending']);
        // The rotation guidance lives on Runtime, beside the server it concerns.
        await act(async () => screen.pressByTestId('home-overview-attention:sampleSecret.action'));
        expect(routerPush).toHaveBeenLastCalledWith(`/settings/home/${home}/runtime`);

        // Overview's one settings read serves the row; a later read without the field drops it.
        expect(harness.requestsFor(SETTINGS_PATH)).toHaveLength(1);
        harness.answer(home, SETTINGS_PATH, { body: homeSettingsProjectionFixture({ entries: [] }) });
        const { refreshHomeSettings } = await import('@/sync/engine/home/governance/homeSettingsEngine');
        await act(async () => { await refreshHomeSettings({ serverId: home, accountId: 'account-ada' }); });
        await waitForHomeGovernance(() => expect(ids(screen)).not.toContain('home-overview-attention:sampleSecret'));
        expect(harness.requestsFor(SETTINGS_PATH)).toHaveLength(2);
        expect(inOrder(screen, 'home-overview-attention:')).toEqual([]);
    });

    it('names the viewer "Your account" when they have no name, never "Unnamed account"', async () => {
        const home = await addHome();
        const unnamed = { name: null, firstName: null, lastName: null, username: null, avatarUrl: null };
        harness.answer(home, ACCOUNTS_PATH, {
            body: {
                items: [
                    homeAccountRowFixture('account-ada', { homeRole: 'owner', profile: unnamed }),
                    homeAccountRowFixture('account-bo', { homeRole: 'owner', profile: unnamed }),
                ],
                nextCursor: null,
            },
        });
        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-owner:account-ada'));
        const row = (id: string) => screen.root.findAll((node) => node.props.testID === `home-overview-owner:${id}` && node.props.title !== undefined)[0];
        // The viewer (account-ada) is "Your account", and the name already says it is them.
        expect(row('account-ada')?.props.title).toBe('accountDisplay.yours');
        expect(row('account-ada')?.props.subtitle).toBe('homeGovernance.roleOwner');
        // Anyone else unnamed stays "Unnamed account".
        expect(row('account-bo')?.props.title).toBe('accountDisplay.unnamed');
    });

    it('reads on through the roster until every active owner is listed', async () => {
        const home = await addHome();
        harness.answer(home, ACCOUNTS_PATH, {
            body: { items: [homeAccountRowFixture('account-di', { homeRole: 'admin' }), homeAccountRowFixture('account-bo', { homeRole: 'owner' })], nextCursor: 'page-2' },
            select: (input) => ((input as { cursor?: string } | null)?.cursor === 'page-2'
                ? { body: { items: [homeAccountRowFixture('account-ada', { homeRole: 'owner' })], nextCursor: 'page-3' } }
                : undefined),
        });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(inOrder(screen, 'home-overview-owner:')).toEqual(['account-bo', 'account-ada']));
        // Both owners found: the third page is never asked for.
        expect(harness.requestsFor(ACCOUNTS_PATH).map((request) => (request.input as { cursor?: string } | null)?.cursor ?? null))
            .toEqual([null, 'page-2']);
        expect(screen.getTextContent())
            .toContain('homeGovernance.overviewPage.peopleSummary(people=3,more=true,owners=2,admins=null)');
    });

    it('counts the admins of a long roster once a member row proves the ranked admins are all listed', async () => {
        const home = await addHome();
        // The Home pages owners, then admins, then members: a member on the first page means no admin is left behind.
        harness.answer(home, ACCOUNTS_PATH, {
            body: {
                items: [
                    homeAccountRowFixture('account-ada', { homeRole: 'owner' }),
                    homeAccountRowFixture('account-bo', { homeRole: 'owner' }),
                    homeAccountRowFixture('account-cy', { homeRole: 'admin' }),
                    homeAccountRowFixture('account-di'),
                ],
                nextCursor: 'page-2',
            },
        });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-people'));
        expect(screen.getTextContent())
            .toContain('homeGovernance.overviewPage.peopleSummary(people=4,more=true,owners=2,admins=1)');
    });

    it('shows the exact Home people total even when only the first roster page is loaded', async () => {
        const home = await addHome();
        harness.answer(home, ACCOUNTS_PATH, {
            body: {
                items: [
                    homeAccountRowFixture('account-ada', { homeRole: 'owner' }),
                    homeAccountRowFixture('account-bo', { homeRole: 'owner' }),
                    homeAccountRowFixture('account-cy', { homeRole: 'admin' }),
                    homeAccountRowFixture('account-di'),
                ],
                nextCursor: 'page-2',
                total: 73,
            },
        });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen).some((id) =>
            id === 'home-overview-people' || id === 'home-overview-ownership-failed')).toBe(true));
        expect(screen.getTextContent())
            .toContain('homeGovernance.overviewPage.peopleSummary(people=73,more=false,owners=2,admins=1)');
    });

    it('does not count admins while a long roster has shown only owners and admins', async () => {
        const home = await addHome();
        harness.answer(home, ACCOUNTS_PATH, {
            body: {
                items: [
                    homeAccountRowFixture('account-ada', { homeRole: 'owner' }),
                    homeAccountRowFixture('account-bo', { homeRole: 'owner' }),
                    homeAccountRowFixture('account-cy', { homeRole: 'admin' }),
                ],
                nextCursor: 'page-2',
            },
        });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-people'));
        expect(screen.getTextContent())
            .toContain('homeGovernance.overviewPage.peopleSummary(people=3,more=true,owners=2,admins=null)');
    });

    it('renames the Home where its name is shown, through the one settings writer (DR-08)', async () => {
        const home = await addHome();
        const name = (value: string) => homeSettingEntryFixture('HAPPIER_HOME_DISPLAY_NAME', {
            value, source: 'home', declaration: { type: 'string', section: 'reach', group: 'identity' },
        });
        const { primeServerFeaturesSnapshot } = await import('@/sync/api/capabilities/serverFeaturesClient');
        primeServerFeaturesSnapshot({ serverId: home, snapshot: { status: 'ready', features: {
            ...createRootLayoutFeaturesResponse(), homePresentation: { v: 1, displayName: 'Acme' },
        } } });
        harness.answer(home, SETTINGS_PATH, { body: homeSettingsProjectionFixture({ revision: 3, entries: [name('Acme')] }) });
        harness.answer(home, SETTINGS_SET_PATH, { body: homeSettingsProjectionFixture({ revision: 4, entries: [name('Studio')] }) });
        // A signed-in Home reads its authenticated feature projection after the rename.
        harness.answer(home, '/v1/features/authenticated', { body: {
            ...createRootLayoutFeaturesResponse(), homePresentation: { v: 1, displayName: 'Studio' },
        } });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-name.rename'));
        const header = () => screen.tree.root.findAllByProps({ testID: 'home-admin-header' }).find((node) => typeof node.props.title === 'string');
        expect(header()?.props.title).toBe('Acme');
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(MAIL_PATH)).toHaveLength(1);
            expect(harness.requestsFor(REACH_PATH)).toHaveLength(1);
        });
        await act(async () => screen.pressByTestId('home-overview-name.rename'));
        expect(harness.requestsFor(SETTINGS_SET_PATH)).toHaveLength(0);
        await act(async () => screen.changeTextByTestId('home-overview-name.input', 'Studio'));
        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        const leave = vi.fn();
        await act(async () => { await runGuardedNavigation(leave); });
        expect(leave).not.toHaveBeenCalled();
        await screen.pressByTestIdAsync('home-overview-name.save');

        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET_PATH).map((request) => request.input)).toEqual([
                { expectedRevision: 3, values: { HAPPIER_HOME_DISPLAY_NAME: 'Studio' } },
            ]);
            expect(header()?.props.title).toBe('Studio');
        });
        await screen.pressByTestIdAsync('home-overview-name.rename');
        expect(screen.findByTestId('home-overview-name.input')?.props.value).toBe('Studio');
        expect(harness.requestsFor(MAIL_PATH)).toHaveLength(1);
        expect(harness.requestsFor(REACH_PATH)).toHaveLength(1);
    });

    it('keeps a refused rename in the inline draft rather than opening an error dialog', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_PATH, { body: homeSettingsProjectionFixture({ entries: [homeSettingEntryFixture('HAPPIER_HOME_DISPLAY_NAME', { value: 'Acme', source: 'home' })] }) });
        harness.answer(home, SETTINGS_SET_PATH, { status: 403, body: { error: 'home_forbidden' } });
        const { Modal } = await import('@/modal');
        const alert = vi.spyOn(Modal, 'alertAsync');
        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-name.rename'));
        await screen.pressByTestIdAsync('home-overview-name.rename');
        await act(async () => screen.changeTextByTestId('home-overview-name.input', 'Studio'));
        await screen.pressByTestIdAsync('home-overview-name.save');
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_SET_PATH)).toHaveLength(1);
            expect(alert.mock.calls.length > 0 || screen.findByTestId('home-overview-name.input.error') !== null).toBe(true);
        });
        expect(alert).not.toHaveBeenCalled();
        expect(screen.findHostByTestId('home-overview-name.input.error')?.props.accessibilityRole).toBe('alert');
        expect(screen.findByTestId('home-overview-name.input')?.props.value).toBe('Studio');
        await screen.pressByTestIdAsync('home-overview-name.cancel');
        expect(ids(screen)).not.toContain('home-overview-name.input');
        expect(harness.requestsFor(SETTINGS_SET_PATH)).toHaveLength(1);
    });

    it('lists the pages under what needs attention on a phone, where there is no sidebar', async () => {
        windowState.width = 390;
        windowState.height = 844;
        const home = await addHome();
        harness.answer(home, MAIL_PATH, { body: homeMailDeliveryReadinessFixture({ transportConfigured: false, ready: false }) });

        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-admin-people-link'));
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-attention:email'));
        const all = ids(screen);
        expect(all.indexOf('home-overview-attention:email')).toBeLessThan(all.indexOf('home-admin-people-link'));
    });
});

describe('Invite people', () => {
    async function pressInvite(render: () => Promise<RenderScreenResult>, testID: string) {
        const screen = await render();
        await waitForHomeGovernance(() => expect(ids(screen)).toContain(testID));
        await act(async () => screen.pressByTestId(testID));
        return screen;
    }

    it('opens the one dialog from Overview, People and Teams', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        const { HomeInvitePeopleDialog } = await import('./HomeInvitePeopleDialog');
        const { HomeAdministrationPeopleScreen } = await import('./HomeAdministrationPeopleScreen');
        const { HomeAdministrationTeamsScreen } = await import('./HomeAdministrationTeamsScreen');

        await pressInvite(() => renderOverview(home), 'home-overview-invite');
        await pressInvite(async () => { await resetEngines(); return renderScreen(<HomeAdministrationPeopleScreen serverId={home} />); }, 'home-people-invite');
        await pressInvite(async () => { await resetEngines(); return renderScreen(<HomeAdministrationTeamsScreen serverId={home} />); }, 'home-teams-invite');

        const shown = vi.mocked(modal.show!).mock.calls.map(([config]) => config as { component: unknown; props: unknown });
        expect(shown).toHaveLength(3);
        for (const config of shown) {
            expect(config.component).toBe(HomeInvitePeopleDialog);
            expect(config.props).toEqual({ serverId: home });
        }
    });

    it('offers no invitation to a viewer who does not govern the Home\'s Teams', async () => {
        const home = await addHome();
        const projection = homeGovernanceProjectionFixture();
        harness.answer(home, GOVERNANCE_PATH, {
            body: { ...projection, capabilities: { ...projection.capabilities, manageAllTeams: false } },
        });
        const screen = await renderOverview(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-overview-version'));
        expect(ids(screen)).not.toContain('home-overview-invite');
    });

    // The dialog names the Team it invites to in its own title, through the modal card chrome.
    const chromeTitles: unknown[] = [];
    async function renderDialog(home: string) {
        chromeTitles.length = 0;
        const { HomeInvitePeopleDialog } = await import('./HomeInvitePeopleDialog');
        return renderScreen(<ModalChromeHost onChrome={(chrome) => { chromeTitles.push(chrome?.title); }}>{(setChrome) => <HomeInvitePeopleDialog serverId={home} onClose={vi.fn()} setChrome={setChrome} />}</ModalChromeHost>);
    }

    function answerTeam(home: string, teamId: string, name: string) {
        return teamSummaryFixture({
            id: teamId,
            name,
            capabilities: teamCapabilitiesFixture({ manageInvitations: true }),
        });
    }

    it('shows the Home’s Team invitation listing refusal without Retry', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, { status: 403, body: { error: 'team_forbidden' } });

        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(screen.getTextContent().split('errors.permissionDenied')).toHaveLength(2));
        expect(ids(screen)).not.toContain('home-invite-people-teams-failed-retry');
        expect(ids(screen)).not.toContain('home-invite-people-no-teams');
    });

    it('goes straight to the invitation form when the viewer can invite to one Team (a Personal Home)', async () => {
        const home = await addHome();
        const team = answerTeam(home, 'team-1', 'Personal');
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [team, teamSummaryFixture({ id: 'team-ro', name: 'Read only' })], nextCursor: null },
        });
        harness.answer(home, TEAM_GET_PATH, { body: team });
        harness.answer(home, INVITATION_LIST_PATH, {
            body: { items: [], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });

        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('team-invite-submit'));
        expect(ids(screen).filter((id) => id.startsWith('home-invite-people-team:'))).toEqual([]);
        expect(chromeTitles.at(-1)).toBe('teams.invitations.inviteTitle(team=Personal)');
    });

    it('asks which Team first when there are several, then shows that Team\'s form', async () => {
        const home = await addHome();
        const platform = answerTeam(home, 'team-1', 'Platform');
        const design = answerTeam(home, 'team-2', 'Design');
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [platform, design], nextCursor: null } });
        harness.answer(home, TEAM_GET_PATH, { body: design, select: (input) => (
            (input as { teamId?: string } | undefined)?.teamId === 'team-1' ? { body: platform } : undefined
        ) });
        harness.answer(home, INVITATION_LIST_PATH, {
            body: { items: [], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });

        const screen = await renderDialog(home);
        // The Team is one field, whatever the count: the Teams stay in its menu until it opens (D-B).
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-team.trigger'));
        expect(ids(screen)).not.toContain('home-invite-people-team:team-2');
        expect(ids(screen)).not.toContain('team-invite-submit');

        await screen.pressByTestIdAsync('home-invite-people-team.trigger');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-team:team-2'));
        await screen.pressByTestIdAsync('home-invite-people-team:team-2');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('team-invite-submit'));
        expect(chromeTitles.at(-1)).toBe('teams.invitations.inviteTitle(team=Design)');
    });

    it('finds a later-page invitation Team through an empty local search without losing the current selection', async () => {
        const home = await addHome();
        const platform = answerTeam(home, 'team-platform', 'Platform');
        const design = answerTeam(home, 'team-design', 'Design');
        const later = answerTeam(home, 'team-later', 'TH177 API renamed');
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [platform, design], nextCursor: 'next-teams-page' },
            select: (input) => (input as { cursor?: string } | undefined)?.cursor === 'next-teams-page'
                ? { body: { items: [later], nextCursor: null } } : undefined,
        });
        harness.answer(home, TEAM_GET_PATH, {
            body: platform,
            select: (input) => (input as { teamId?: string } | undefined)?.teamId === later.id ? { body: later } : undefined,
        });
        harness.answer(home, INVITATION_LIST_PATH, {
            body: { items: [], nextCursor: null, emailDelivery: 'available', linkDelivery: 'available' },
        });
        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-team.trigger'));
        await screen.pressByTestIdAsync('home-invite-people-team.trigger');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-team:team-platform'));
        await screen.pressByTestIdAsync('home-invite-people-team:team-platform');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('team-invite-submit'));
        expect(chromeTitles.at(-1)).toBe('teams.invitations.inviteTitle(team=Platform)');

        await screen.pressByTestIdAsync('home-invite-people-team.trigger');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-team:team-design'));
        const search = screen.root.find((node) => typeof node.type === 'string'
            && node.props.placeholder === 'homeGovernance.invite.teamSearch'
            && typeof node.props.onChangeText === 'function');
        await act(async () => search.props.onChangeText('TH177 API renamed'));
        expect(ids(screen)).not.toContain('home-invite-people-team:team-platform');
        expect(ids(screen)).not.toContain('home-invite-people-team:team-later');
        expect(ids(screen)).toContain('home-invite-people-teams-load-more');
        await screen.pressByTestIdAsync('home-invite-people-teams-load-more');
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-team:team-later'));
        expect(chromeTitles.at(-1)).toBe('teams.invitations.inviteTitle(team=Platform)');
        expect(search.props.value).toBe('TH177 API renamed');
        expect(ids(screen)).not.toContain('home-invite-people-teams-load-more');
        await screen.pressByTestIdAsync('home-invite-people-team:team-later');
        await waitForHomeGovernance(() => expect(chromeTitles.at(-1)).toBe('teams.invitations.inviteTitle(team=TH177 API renamed)'));
    });

    it('says who invites when the Home has Teams but the viewer administers none of them', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [teamSummaryFixture({ id: 'team-ro', name: 'Platform', viewerRole: null })], nextCursor: null },
        });
        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-not-administered'));
        expect(ids(screen)).not.toContain('home-invite-people-no-teams');
        expect(ids(screen)).not.toContain('team-invite-submit');
    });

    it('offers Create a Team, the Team creation page, when the viewer administers no Team but may create one', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, {
            body: { items: [teamSummaryFixture({ id: 'team-ro', name: 'Platform', viewerRole: null })], nextCursor: null },
        });
        harness.answer(home, ELIGIBILITY_PATH, { body: { teamsEnabled: true, createTeam: true, createTeamForChosenAccount: true, teamCreationPolicy: 'managed_only' } });
        const onClose = vi.fn();
        const { HomeInvitePeopleDialog } = await import('./HomeInvitePeopleDialog');
        const screen = await renderScreen(<ModalChromeHost>{(setChrome) => <HomeInvitePeopleDialog serverId={home} onClose={onClose} setChrome={setChrome} />}</ModalChromeHost>);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-create-team'));
        expect(ids(screen)).toContain('home-invite-people-not-administered');

        await act(async () => screen.pressByTestId('home-invite-people-create-team'));
        expect(onClose).toHaveBeenCalled();
        expect(routerPush).toHaveBeenCalledWith(`/settings/teams/new?administrationServerId=${encodeURIComponent(home)}`);
    });

    it('says who creates Teams instead of offering an action that cannot succeed', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, {
            body: { teamsEnabled: true, createTeam: false, createTeamForChosenAccount: false, teamCreationPolicy: 'managed_only', administratorNames: ['Ada'] },
        });
        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('teams.directory.createAdministered(names=Ada)'));
        expect(ids(screen)).not.toContain('home-invite-people-create-team');
    });

    it('shows the Home’s Team creation refusal in the empty invitations chooser', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        harness.answer(home, ELIGIBILITY_PATH, { status: 404, body: { error: 'home_account_not_found' } });
        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.errorAccountNotFound'));
        expect(ids(screen)).not.toContain('home-invite-people-create-team');
        expect(ids(screen)).not.toContain('home-invite-people-eligibility-retry');
    });

    it('says there is no Team to invite to rather than offering a form', async () => {
        const home = await addHome();
        harness.answer(home, TEAMS_LIST_PATH, { body: { items: [], nextCursor: null } });
        const screen = await renderDialog(home);
        await waitForHomeGovernance(() => expect(ids(screen)).toContain('home-invite-people-no-teams'));
        expect(ids(screen)).not.toContain('team-invite-submit');
    });
});
