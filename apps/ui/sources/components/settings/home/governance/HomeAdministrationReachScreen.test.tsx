import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { homeGovernanceErrorHttpStatusV1 } from '@happier-dev/protocol/home/governance/errors';

/** Imported from their own testkit modules, as `HomeAdministrationEmailScreen.test.tsx` explains. */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeGovernanceProjectionFixture,
    homeReachabilityFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { createDeferred } from '@/dev/testkit/hooks/createDeferred';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

// Native file APIs are a platform boundary, loaded by the Reach host controls.
vi.mock('expo-file-system', async () => {
    const { createExpoFileSystemFileMock } = await import('@/dev/testkit/mocks/expoFileSystem');
    return createExpoFileSystemFileMock().module;
});

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: vi.fn(), back: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

// Only the network and the device credential store are replaced; the Action executor, strict
// schemas, the registry codec and the page's decisions are the production ones.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
await (await import('@/dev/testkit/harness/syncSingletonLoader')).loadSyncSingletonForTests();
const { resetServerFeaturesClientForTests } = await import("@/sync/api/capabilities/serverFeaturesClient");
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
const { HomeAdministrationReachScreen } = await import('./HomeAdministrationReachScreen');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const SETTINGS_GET = '/v1/home/settings/get';
const SETTINGS_SET = '/v1/home/settings/set';
const REACH_GET = '/v1/home/reachability/get';
const IROH_SET = '/v1/home/reachability/iroh/set';
const PUBLIC_ADDRESS = 'HAPPIER_PUBLIC_SERVER_URL';
const SUBPATH_LINKS = 'HAPPIER_PUBLIC_SHARES_ALLOW_SUBPATH';
const RELAY_POLICY = 'HAPPIER_IROH_RELAY_POLICY';

function relaySettings(revision: number, policy: 'automatic' | 'disabled' = 'automatic') {
    const settings = reachSettings(revision);
    settings.entries.push(homeSettingEntryFixture(RELAY_POLICY, {
        value: policy,
        apply: 'restart',
        declaration: { type: 'enum', section: 'reach', group: 'iroh', default: 'automatic', bounds: { values: ['automatic', 'disabled'] } },
    }));
    return settings;
}

function reachSettings(revision = 2) {
    return homeSettingsProjectionFixture({
        revision,
        entries: [
            homeSettingEntryFixture(PUBLIC_ADDRESS),
            homeSettingEntryFixture('HAPPIER_WEBAPP_URL'),
            homeSettingEntryFixture(SUBPATH_LINKS, {
                value: false,
                declaration: { type: 'boolean', default: false, section: 'reach', group: 'publicLinks' },
            }),
        ],
    });
}

const configuredReach = () => homeReachabilityFixture({ publicAddress: { url: 'https://home-a.example', source: 'home' } });

async function addHome(projection = homeGovernanceProjectionFixture()): Promise<string> {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', currentAccount: true });
    harness.answer(home, GOVERNANCE_PATH, { body: projection });
    return home;
}

async function renderReach(serverId: string) {
    const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
    resetHomeGovernanceEngineForTests();
    const screen = await renderScreen(<HomeAdministrationReachScreen serverId={serverId} />);
    await waitForHomeGovernance(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-reach-iroh');
    });
    return screen;
}

beforeEach(async () => {
    const { Modal } = await import('@/modal');
    vi.mocked(Modal.confirm).mockReset().mockResolvedValue(false);
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
});

describe('HomeAdministrationReachScreen', () => {
    it('requires an explicit enrolled hosting Machine before showing Relay operations', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        const screen = await renderReach(home);
        expect(screen.findByTestId('home-relay-hosting-machine')).not.toBeNull();
        expect(screen.findByTestId('home-relay-selected-controls')).toBeNull();
    });

    // The app identity supplies the ring; alpha has no Relay runtime, so its controls start on Stable.
    it.each([['publicdev', 'dev'], ['alpha', 'stable']] as const)('opens Relay controls in a %s app on the %s channel', async (ring, channel) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        const [{ config }, { getStorage }, { createMachineFixture }, { MachineSelector }] = await Promise.all([
            import('@/config'), import('@/sync/domains/state/storageStore'), import('@/dev/testkit/fixtures/machineFixtures'),
            import('@/components/sessions/new/components/MachineSelector'),
        ]);
        const identityVariant = config.identityVariant;
        config.identityVariant = ring;
        try {
            const machine = createMachineFixture({ id: 'relay-host', activeAt: Date.now() });
            getStorage().setState({ machineListByServerId: { [home]: [machine] }, machineListStatusByServerId: { [home]: 'idle' } });
            const screen = await renderReach(home);
            await act(async () => { screen.root.findByType(MachineSelector).props.onSelect(machine); });
            expect(screen.findByTestId('home-relay-selected-controls')).not.toBeNull();
            expect(screen.root.findAll(node => node.props.testID === 'home-relay-channel' && 'selectedId' in node.props)[0]?.props.selectedId).toBe(channel);
        } finally {
            config.identityVariant = identityVariant;
        }
    });

    it.each(['owner', 'admin'] as const)('offers public-link configuration only to the Home %s', async (role) => {
        const projection = homeGovernanceProjectionFixture();
        const home = await addHome({
            ...projection,
            viewer: { ...projection.viewer, homeRole: role },
            capabilities: { ...projection.capabilities, manageHomeSettings: role === 'owner' },
        });
        const { SessionPublicLinkCard } = await import('@/components/sessions/collaboration/SessionPublicLinkSection');
        const { SessionAccessApiError } = await import('@/sync/api/session/sessionAccessApi');
        const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
        resetHomeGovernanceEngineForTests();
        const screen = await renderScreen(<SessionPublicLinkCard
            testID="public-link-card" configurationScope={{ serverId: home, accountId: `account-${home}` }}
            publicShare={null} serverUrl={null} loading={false} loaded failed={false} readOnly={false}
            pendingApproval={false} onRetry={() => {}} onOpenPendingApproval={() => {}}
            onCreate={async () => { throw new SessionAccessApiError('public_share_isolation_unavailable', 503); }}
            onDelete={async () => {}}
        />);
        await screen.pressByTestIdAsync('session-public-link-create');
        await screen.pressByTestIdAsync('session-public-link-options-create');
        await waitForHomeGovernance(() => expect(screen.findByTestId('session-public-link-mutation-error')).not.toBeNull());
        await waitForHomeGovernance(() => expect(harness.requestsFor(GOVERNANCE_PATH)).toHaveLength(1));
        const { getHomeGovernanceSnapshot } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
        await waitForHomeGovernance(() => expect(getHomeGovernanceSnapshot({ serverId: home, accountId: `account-${home}` })?.data)
            .toMatchObject({ capabilities: { manageHomeSettings: role === 'owner' } }));
        if (role === 'owner') {
            expect(screen.findByTestId('session-public-link-configure')).not.toBeNull();
        } else {
            expect(screen.findByTestId('session-public-link-configure')).toBeNull();
        }
    });

    it('lets the owner enable public hostname links through the revision-safe Home writer', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings(2) });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        const saved = reachSettings(3);
        saved.entries = saved.entries.map(entry => entry.key === SUBPATH_LINKS ? { ...entry, value: true, source: 'home' as const } : entry);
        harness.answer(home, SETTINGS_SET, { body: saved });
        const screen = await renderReach(home);
        expect(screen.findByTestId('home-reach-public-subpath.switch')?.props.value).toBe(false);
        await act(async () => {
            screen.findByTestId('home-reach-public-subpath.switch')?.props.onValueChange(true);
        });
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-public-subpath.switch')?.props.value).toBe(true));
        expect(harness.requestsFor(SETTINGS_SET)[0]?.input).toEqual({ expectedRevision: 2, values: { [SUBPATH_LINKS]: true } });
    });

    it.each(['admin', 'deployment'] as const)('shows public hostname permission read-only for %s', async (lock) => {
        const projection = homeGovernanceProjectionFixture();
        const home = await addHome(lock === 'admin' ? {
            ...projection,
            viewer: { ...projection.viewer, homeRole: 'admin' },
            capabilities: { ...projection.capabilities, manageHomeSettings: false },
        } : projection);
        const settings = reachSettings();
        if (lock === 'deployment') Object.assign(settings.entries.find(entry => entry.key === SUBPATH_LINKS)!, { fixed: true, source: 'deployment' });
        harness.answer(home, SETTINGS_GET, { body: settings });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        const screen = await renderReach(home);
        expect(screen.findByTestId('home-reach-public-subpath')).not.toBeNull();
        expect(screen.findByTestId('home-reach-public-subpath.switch')).toBeNull();
        if (lock === 'deployment') expect(screen.findByTestId('home-reach-public-subpath.fixed-key:0')?.children).toEqual([SUBPATH_LINKS]);
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
    });

    it('reloads a conflicting public hostname permission and keeps the refusal inline', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings(2) });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        harness.answer(home, SETTINGS_SET, { status: 409, body: { error: 'home_settings_revision_conflict' } });
        const screen = await renderReach(home);
        const current = reachSettings(3);
        harness.answer(home, SETTINGS_GET, { body: current });
        await act(async () => { screen.findByTestId('home-reach-public-subpath.switch')?.props.onValueChange(true); });
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-public-subpath-error')).not.toBeNull());
        expect(screen.findByTestId('home-reach-public-subpath.switch')?.props.value).toBe(false);
        expect(harness.requestsFor(SETTINGS_GET).length).toBeGreaterThan(1);
    });

    it('shows Retry when the companion read fails after settings succeed, and then renders the recovered reachability', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { status: 503, body: { error: 'temporarily_unavailable' } });
        const { HomeAdministrationReachScreen } = await import('./HomeAdministrationReachScreen');
        const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
        resetHomeGovernanceEngineForTests();
        const screen = await renderScreen(<HomeAdministrationReachScreen serverId={home} />);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-retry')).not.toBeNull());
        expect(screen.findByTestId('home-reach-loading')).toBeNull();
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        await screen.pressByTestIdAsync('home-reach-retry');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-iroh')).not.toBeNull());
        expect(screen.findByTestId('home-reach-retry')).toBeNull();
    });

    it.each([
        { code: 'home_governance_forbidden', status: 403, companionMessage: 'homeGovernance.forbiddenBody' },
        { code: 'temporarily_unavailable', status: 503, companionMessage: null },
    ])('presents the settings and reachability read refusals with one recovery ($code)', async ({ code, status, companionMessage }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { status: 503, body: { error: 'temporarily_unavailable' } });
        harness.answer(home, REACH_GET, { status, body: { error: code } });
        const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
        resetHomeGovernanceEngineForTests();
        const screen = await renderScreen(<HomeAdministrationReachScreen serverId={home} />);
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(1);
            expect(harness.requestsFor(REACH_GET)).toHaveLength(1);
            expect(screen.getTextContent()).toContain('homeGovernance.unavailableBody');
            if (companionMessage) expect(screen.getTextContent()).toContain(companionMessage);
        });
        expect(screen.getTextContent().split('homeGovernance.unavailableBody')).toHaveLength(2);
        expect(collectRenderedTestIds(screen.tree.toJSON()).filter(id => id.endsWith('-retry'))).toEqual(['home-reach-retry']);
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        await screen.pressByTestIdAsync('home-reach-retry');
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-iroh')).not.toBeNull());
    });

    it.each([
        { code: 'invalid_home_input', title: 'homeGovernance.changeFailedTitle', body: 'homeGovernance.invalidRead' },
        { code: 'home_governance_forbidden', title: 'homeGovernance.changeFailedTitle', body: 'homeGovernance.errorForbidden' },
        { code: 'home_iroh_not_available', title: 'homeGovernance.changeFailedTitle', body: 'homeGovernance.reach.irohChangeUnavailable' },
        { code: 'home_iroh_needs_public_address', title: 'homeGovernance.reach.irohNeedsAddressTitle', body: 'homeGovernance.reach.irohNeedsAddressBody' },
        { code: 'home_settings_revision_conflict', title: 'homeGovernance.changeFailedTitle', body: 'homeGovernance.reach.conflict' },
    ] as const)('presents the direct connection refusal $code without repeating the change', async ({ code, title, body }) => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: configuredReach() });
        harness.answer(home, IROH_SET, { status: homeGovernanceErrorHttpStatusV1(code), body: { error: code } });
        const screen = await renderReach(home);
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        vi.mocked(Modal.alertAsync).mockClear();

        await act(async () => {
            await screen.findByTestId('home-reach-iroh-switch')?.props.onValueChange(false);
        });
        await waitForHomeGovernance(() => expect(Modal.alertAsync).toHaveBeenCalledWith(title, body));
        expect(Modal.alertAsync).toHaveBeenCalledTimes(1);
        expect(harness.requestsFor(IROH_SET)).toHaveLength(1);
        expect(screen.findByTestId('home-reach-iroh-switch')?.props.value).toBe(true);
    });

    it.each(['inferred', 'home', 'deployment'] as const)('uses the %s address source to decide whether direct connections can be turned off', async (source) => {
        const home = await addHome();
        if (source !== 'inferred') await harness.setActionPolicy(home, 'home.reachability.iroh.set', 'ui', 'allowed');
        const reach = homeReachabilityFixture({ publicAddress: { url: 'https://home.example.com', source } });
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: reach });
        const screen = await renderReach(home);
        const control = screen.findByTestId('home-reach-iroh-switch');
        expect(control?.props.disabled).toBe(source === 'inferred');
        if (source !== 'inferred') {
            harness.answer(home, IROH_SET, { body: { ...reach, iroh: { ...reach.iroh, mode: 'disabled', state: 'retired', endpointId: null } } });
            await act(async () => { await control?.props.onValueChange(false); });
            await waitForHomeGovernance(() => expect(harness.requestsFor(IROH_SET).map(({ input }) => input)).toEqual([{ mode: 'disabled' }]));
            expect(screen.findByTestId('home-reach-iroh-switch')?.props.value).toBe(false);
        } else {
            expect(screen.getTextContent()).toContain('homeGovernance.reach.irohNeedsAddressHint');
            expect(harness.requestsFor(IROH_SET)).toHaveLength(0);
        }
    });

    it('shows a failed shutdown and can retry the saved off mode', async () => {
        const home = await addHome();
        const reach = homeReachabilityFixture();
        const retired = { ...reach.iroh, mode: 'disabled', state: 'retired', endpointId: null } as const;
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture({
            iroh: { ...retired, state: 'failed', failureReason: 'endpoint_cleanup_pending' },
        }) });
        harness.answer(home, IROH_SET, { body: homeReachabilityFixture({ iroh: retired }) });
        const screen = await renderReach(home);

        expect(screen.findByTestId('home-reach-iroh-switch')?.props.value).toBe(false);
        expect(screen.getTextContent()).not.toContain('homeGovernance.reach.irohOff');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await screen.pressByTestIdAsync('home-reach-iroh-retry');
        await waitForHomeGovernance(() => expect(harness.requestsFor(IROH_SET)).toHaveLength(1));
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.reach.irohOff'));
        expect(harness.requestsFor(IROH_SET).map(({ input }) => input)).toEqual([{ mode: 'disabled' }]);
    });

    it('names open sign-up as what keeps direct connections off and can start them again', async () => {
        const projection = homeGovernanceProjectionFixture();
        const home = await addHome({ ...projection, authenticationOptions: { ...projection.authenticationOptions, methods: [
            { id: 'key_challenge', actions: [{ id: 'provision', enabled: true, mode: 'keyed' }] },
        ] } });
        const reach = homeReachabilityFixture();
        const local = { publicAddress: { url: null, source: 'none' }, hostAccess: null } as const;
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture({ ...local,
            iroh: { ...reach.iroh, mode: 'enabled', state: 'unavailable', failureReason: 'exposure_proof_missing', endpointId: null },
        }) });
        harness.answer(home, IROH_SET, { body: homeReachabilityFixture({ ...local, iroh: { ...reach.iroh, mode: 'enabled', state: 'active' } }) });
        const screen = await renderReach(home);

        expect(screen.getTextContent()).toContain('homeGovernance.reach.exposureOpenSignup');
        await screen.pressByTestIdAsync('home-reach-iroh-retry');
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.reach.irohActive'));
        expect(screen.getTextContent()).not.toContain('homeGovernance.reach.exposureOpenSignup');
        expect(harness.requestsFor(IROH_SET).map(({ input }) => input)).toEqual([{ mode: 'enabled' }]);
    });

    it('confirms an explicit Ask policy locally before retiring direct connections', async () => {
        const home = await addHome();
        await harness.requireUiApproval(home, 'home.reachability.iroh.set');
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        const reach = configuredReach();
        harness.answer(home, REACH_GET, { body: reach });
        harness.answer(home, IROH_SET, {
            body: { ...reach, iroh: { ...reach.iroh, mode: 'disabled', state: 'retired', endpointId: null } },
        });
        const screen = await renderReach(home);
        const { Modal } = await import('@/modal');

        vi.mocked(Modal.confirm).mockResolvedValueOnce(false);
        await act(async () => {
            await screen.findByTestId('home-reach-iroh-switch')?.props.onValueChange(false);
        });
        expect(Modal.confirm).toHaveBeenCalledOnce();
        expect(harness.requestsFor(IROH_SET)).toHaveLength(0);
        expect(harness.artifacts(home).list()).toHaveLength(0);

        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await act(async () => {
            await screen.findByTestId('home-reach-iroh-switch')?.props.onValueChange(false);
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(IROH_SET)).toHaveLength(1));
        expect(harness.requestsFor(IROH_SET)[0]?.input).toEqual({ mode: 'disabled' });
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-iroh-switch')?.props.value).toBe(false));
    });

    it('keeps the current Reach snapshot when a write admitted by retired credentials answers late', async () => {
        const home = await addHome();
        const reach = configuredReach();
        const pending = createDeferred<void>();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, { body: reach });
        harness.answer(home, IROH_SET, {
            body: { ...reach, iroh: { ...reach.iroh, mode: 'disabled', state: 'retired', endpointId: null } },
            respondAfter: pending.promise,
        });
        const screen = await renderReach(home);
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.confirm).mockResolvedValueOnce(true);
        await act(async () => {
            screen.findByTestId('home-reach-iroh-switch')?.props.onValueChange(false);
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(IROH_SET)).toHaveLength(1));
        try {
            await act(async () => { await harness.switchAccount(home, 'another-account'); });
            await act(async () => { await harness.switchAccount(home, `account-${home}`, { currentAccount: true }); });
            await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-iroh-switch')?.props.value).toBe(true));
        } finally {
            await act(async () => { pending.resolve(); });
        }
        expect(screen.findByTestId('home-reach-iroh-switch')?.props.value).toBe(true);
    });

    it('names each deployment-fixed key once, as a code chip, never as caption text', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, {
            body: homeSettingsProjectionFixture({
                revision: 2,
                entries: [
                    homeSettingEntryFixture(PUBLIC_ADDRESS, { value: 'https://home.deploy.example', source: 'deployment', fixed: true }),
                    homeSettingEntryFixture('HAPPIER_WEBAPP_URL'),
                ],
            }),
        });
        harness.answer(home, REACH_GET, {
            body: homeReachabilityFixture({
                publicAddress: { url: 'https://home.deploy.example', source: 'deployment' },
                iroh: { ...homeReachabilityFixture().iroh, modeFixed: true },
            }),
        });
        const screen = await renderReach(home);

        expect(screen.findByTestId('home-reach-public-address.fixed-key:0')?.children).toEqual([PUBLIC_ADDRESS]);
        expect(screen.findByTestId('home-reach-iroh.fixed-key:0')?.children).toEqual(['HAPPIER_HOME_IROH_MODE']);
        expect(screen.getTextContent()).not.toMatch(/fixedBy(Deployment)?\(/);
    });

    it('keeps the switch locked while no HTTPS address would remain', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, {
            body: homeReachabilityFixture({ publicAddress: { url: null, source: 'none' }, hostAccess: null }),
        });
        const screen = await renderReach(home);
        expect(screen.findByTestId('home-reach-iroh-switch')?.props.disabled).toBe(true);
    });

    it('warns when the hosting computer publishes the Home to the internet', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings() });
        harness.answer(home, REACH_GET, {
            body: homeReachabilityFixture({
                publicAddress: { url: 'https://home.ts.net', source: 'inferred', inferredFrom: 'relay_access' },
                hostAccess: { method: 'tailscale_funnel', exposure: 'public', shareUrl: 'https://home.ts.net' },
            }),
        });
        const screen = await renderReach(home);
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-reach-exposure:internet');
    });

    it('keeps Automatic selected on a stale relay policy write, shows the conflict, and clears it on retry', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: relaySettings(2) });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        harness.answer(home, SETTINGS_SET, { status: 409, body: { error: 'home_settings_revision_conflict' } });
        const screen = await renderReach(home);
        const off = 'home-reach-relay-policy:disabled';
        const automatic = 'home-reach-relay-policy:automatic';
        const refreshed = relaySettings(3);
        refreshed.entries = refreshed.entries.map(entry => entry.key === SUBPATH_LINKS
            ? { ...entry, value: true, source: 'home' as const }
            : entry);
        harness.answer(home, SETTINGS_GET, { body: refreshed });

        await screen.pressByTestIdAsync(off);
        await waitForHomeGovernance(() => expect(screen.findByTestId('home-reach-public-subpath.switch')?.props.value).toBe(true));
        expect(screen.findByTestId(automatic)?.props.accessibilityState.checked).toBe(true);
        expect(screen.getTextContent()).toContain('homeGovernance.reach.conflict');

        const refusal = 'HAPPIER_IROH_RELAY_POLICY=disabled cannot be combined with HAPPIER_IROH_RELAY_URLS';
        harness.answer(home, SETTINGS_SET, {
            status: 400,
            body: { error: 'home_settings_invalid', key: RELAY_POLICY, reason: 'out_of_bounds', message: refusal },
        });
        await screen.pressByTestIdAsync(off);
        expect(screen.findByTestId(automatic)?.props.accessibilityState.checked).toBe(true);
        expect(screen.getTextContent()).toContain(refusal);

        harness.answer(home, SETTINGS_SET, { body: relaySettings(4, 'disabled') });
        await screen.pressByTestIdAsync(off);
        await waitForHomeGovernance(() => expect(screen.findByTestId(off)?.props.accessibilityState.checked).toBe(true));
        expect(screen.getTextContent()).not.toContain(refusal);
        expect(harness.requestsFor(SETTINGS_SET).map(request => request.input)).toEqual([
            { expectedRevision: 2, values: { [RELAY_POLICY]: 'disabled' } },
            { expectedRevision: 3, values: { [RELAY_POLICY]: 'disabled' } },
            { expectedRevision: 3, values: { [RELAY_POLICY]: 'disabled' } },
        ]);
    });

    it('edits custom relay servers entry by entry, naming a refused entry before asking the Home', async () => {
        const RELAY_URLS = 'HAPPIER_IROH_RELAY_URLS';
        const withRelays = (revision: number, urls: string[] | null) => {
            const settings = relaySettings(revision);
            settings.entries.push(homeSettingEntryFixture(RELAY_URLS, {
                value: urls,
                source: urls ? 'home' : 'default',
                apply: 'restart',
                declaration: { type: 'list', section: 'reach', group: 'iroh', bounds: { scheme: 'https' } },
            }));
            return settings;
        };
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: withRelays(2, null) });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture() });
        harness.answer(home, SETTINGS_SET, { body: withRelays(3, ['https://relay.northwind.example']) });
        const screen = await renderReach(home);

        await act(async () => { screen.pressByTestId('home-reach-relay-servers.list.add'); });
        await act(async () => { screen.changeTextByTestId('home-reach-relay-servers.list.item.0', 'relay.northwind.example'); });
        await act(async () => { screen.findByTestId('home-reach-relay-servers.list.item.0')?.props.onBlur?.(); });
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
        expect(screen.findByTestId('home-reach-relay-servers.list.item.0.error')).not.toBeNull();

        await act(async () => { screen.changeTextByTestId('home-reach-relay-servers.list.item.0', 'https://relay.northwind.example'); });
        await act(async () => { screen.findByTestId('home-reach-relay-servers.list.item.0')?.props.onBlur?.(); });
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1));
        expect(harness.requestsFor(SETTINGS_SET)[0]?.input).toEqual({
            expectedRevision: 2,
            values: { [RELAY_URLS]: ['https://relay.northwind.example'] },
        });
    });

    it('applies the same address rules to Enter as to Save', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings(2) });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture({ publicAddress: { url: null, source: 'none' } }) });
        harness.answer(home, SETTINGS_SET, { body: reachSettings(3) });
        const screen = await renderReach(home);
        await screen.pressByTestIdAsync('home-reach-public-address-change');

        const input = 'home-reach-public-address-input';
        const submit = () => act(async () => { screen.findByTestId(input)?.props.onSubmitEditing?.(); });

        await submit();
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
        await act(async () => { screen.changeTextByTestId(input, 'http://home.example.com'); });
        await submit();
        expect(screen.findByTestId(input + '.error')).not.toBeNull();
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);

        await act(async () => { screen.changeTextByTestId(input, 'https://home.example.com'); });
        await submit();
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET).map(({ input }) => input)).toEqual([
            { expectedRevision: 2, values: { [PUBLIC_ADDRESS]: 'https://home.example.com' } },
        ]));
    });

    it('refuses a plain http public address before asking the Home, and stores an https one', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: reachSettings(2) });
        harness.answer(home, REACH_GET, { body: homeReachabilityFixture({ publicAddress: { url: null, source: 'none' } }) });
        harness.answer(home, SETTINGS_SET, { body: reachSettings(3) });
        const screen = await renderReach(home);

        await act(async () => {
            screen.pressByTestId('home-reach-public-address-change');
        });
        await act(async () => {
            screen.changeTextByTestId('home-reach-public-address-input', 'http://home.example.com');
        });
        const { runGuardedNavigation } = await import('@/utils/navigation/runGuardedNavigation');
        const { Modal } = await import('@/modal');
        vi.mocked(Modal.alert).mockImplementationOnce((_title, _message, buttons) => {
            buttons?.find((button) => button.style === 'cancel')?.onPress?.();
        });
        const leave = vi.fn();
        await act(async () => { await runGuardedNavigation(leave); });
        expect(leave).not.toHaveBeenCalled();
        await act(async () => {
            await screen.pressByTestIdAsync('home-reach-public-address-save');
        });
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
        expect(screen.findByTestId('home-reach-public-address-input')).not.toBeNull();

        await act(async () => {
            screen.changeTextByTestId('home-reach-public-address-input', 'https://home.example.com');
        });
        await act(async () => {
            await screen.pressByTestIdAsync('home-reach-public-address-save');
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1));
        expect(harness.requestsFor(SETTINGS_SET)[0]?.input).toEqual({
            expectedRevision: 2,
            values: { [PUBLIC_ADDRESS]: 'https://home.example.com' },
        });
    });
});
