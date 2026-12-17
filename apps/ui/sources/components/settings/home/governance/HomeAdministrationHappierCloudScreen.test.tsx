import * as React from 'react';

import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FeatureId } from '@happier-dev/protocol/features/catalog';
import type { HomeSettingsProjectionV1 } from '@happier-dev/protocol/home/governance';

// Imported from their own testkit modules rather than the barrel, as the Features screen test explains.
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    featureDecisionFixture,
    homeFeatureSwitchEntryFixture,
    homeFeatureSwitchKey,
    homeGovernanceProjectionFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import {
    createHomeGovernanceHarness,
    installHomeGovernanceBoundaries,
    waitForHomeGovernance,
} from '@/dev/testkit/harness/homeGovernanceHarness';
import { collectRenderedTestIds } from '@/dev/testkit/render/collectRenderedTestIds';
import { renderScreen } from '@/dev/testkit/render/renderScreen';

import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('@/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: vi.fn(), back: vi.fn(), setParams: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn() }),
        useLocalSearchParams: () => ({}),
    }),
});

// Only the network and the device credential store are replaced; the Action executor, strict schemas,
// the settings write and the page's row logic are the production ones.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { HomeAdministrationHappierCloudScreen } = await import('./HomeAdministrationHappierCloudScreen');
const { HomeAdministrationFeaturesScreen } = await import('./HomeAdministrationFeaturesScreen');
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const SETTINGS_GET = '/v1/home/settings/get';
const SETTINGS_SET = '/v1/home/settings/set';

const CLOUD: readonly FeatureId[] = [
    'happierCloud.recommendSignIn',
    'happierCloud.publishToCommunity',
    'happierCloud.hostLinks',
    'happierCloud.suggest',
    'happierCloud.builtInContentServices',
];

/** A self-hosted Home that allows every Happier Cloud feature but Suggest, and runs Workflows. */
function cloudProjection(overrides?: Readonly<{ revision?: number; off?: readonly FeatureId[] }>): HomeSettingsProjectionV1 {
    const off = new Set(overrides?.off ?? ['happierCloud.suggest']);
    return homeSettingsProjectionFixture({
        revision: overrides?.revision ?? 7,
        entries: [
            homeFeatureSwitchEntryFixture('workflows'),
            ...CLOUD.map((id) => homeFeatureSwitchEntryFixture(id, off.has(id) ? { value: false, source: 'home' } : {})),
        ],
        featureDecisions: [
            featureDecisionFixture('workflows'),
            ...CLOUD.map((id) => off.has(id)
                ? featureDecisionFixture(id, { state: 'disabled', blockedBy: 'server', blockerCode: 'feature_disabled' })
                : featureDecisionFixture(id)),
        ],
    });
}

async function addHome(options?: Readonly<{ admin?: boolean }>): Promise<string> {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example' });
    const projection = homeGovernanceProjectionFixture();
    harness.answer(home, GOVERNANCE_PATH, {
        body: options?.admin
            ? {
                ...projection,
                viewer: { ...projection.viewer, homeRole: 'admin' },
                capabilities: { ...projection.capabilities, manageHomeSettings: false },
            }
            : projection,
    });
    return home;
}

async function render(element: React.ReactElement, readyId: string) {
    const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
    resetHomeGovernanceEngineForTests();
    const screen = await renderScreen(element);
    await waitForHomeGovernance(() => {
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(readyId);
    });
    return screen;
}

beforeEach(async () => {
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

describe('HomeAdministrationHappierCloudScreen', () => {
    it('commits each Cloud switch as it flips, one write per change against the revision it read, with no Save', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: cloudProjection() });
        harness.answer(home, SETTINGS_SET, { body: cloudProjection({ revision: 8, off: [] }) });
        const screen = await render(<HomeAdministrationHappierCloudScreen serverId={home} />, 'home-feature:happierCloud.suggest');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        // The lab's order: the sign-in fact, the five switches, Keys and servers, then who can use a Cloud feature.
        expect(ids.filter((id) => /^home-cloud-(sign-in|keys|both-needed)$|^home-feature:[^.]+\.[a-zA-Z]+$/.test(id))).toEqual([
            'home-cloud-sign-in',
            ...CLOUD.map((id) => `home-feature:${id}`),
            'home-cloud-keys',
            'home-cloud-both-needed',
        ]);
        // Only the Cloud family is here, and nothing waits for a Save.
        expect(ids).not.toContain('home-feature:workflows');
        expect(ids.some((id) => /save|discard/i.test(id))).toBe(false);
        expect(screen.findByTestId('home-feature:happierCloud.suggest.switch')?.props.value).toBe(false);

        await act(async () => {
            screen.findByTestId('home-feature:happierCloud.suggest.switch')?.props.onValueChange(true);
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(1));
        // Suggest was off by the Home's own override; turning it back on clears that override to the declared default.
        expect(harness.requestsFor(SETTINGS_SET)[0]?.input).toEqual({
            expectedRevision: 7,
            values: { [homeFeatureSwitchKey('happierCloud.suggest')]: null },
        });
        // The Home's answer is adopted, so the next flip writes against the revision it returned.
        await waitForHomeGovernance(() => {
            expect(screen.findByTestId('home-feature:happierCloud.suggest.switch')?.props.value).toBe(true);
        });

        harness.answer(home, SETTINGS_SET, { body: cloudProjection({ revision: 9, off: ['happierCloud.hostLinks'] }) });
        await act(async () => {
            screen.findByTestId('home-feature:happierCloud.hostLinks.switch')?.props.onValueChange(false);
        });
        await waitForHomeGovernance(() => expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(2));
        expect(harness.requestsFor(SETTINGS_SET)[1]?.input).toEqual({
            expectedRevision: 8,
            values: { [homeFeatureSwitchKey('happierCloud.hostLinks')]: false },
        });
        expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(1);
    });

    it.each([
        { endpoint: 'https://api.happier.dev', unreadable: false, allowed: true },
        { endpoint: 'https://other.example', unreadable: false, allowed: false },
        { endpoint: 'https://api.happier.dev', unreadable: false, disabled: true, allowed: false },
        { endpoint: 'https://api.happier.dev', unreadable: true, allowed: undefined },
    ])('shows whether this Home allows Happier Cloud sign-in ($endpoint, unreadable=$unreadable, disabled=$disabled)', async ({ endpoint, unreadable, disabled, allowed }) => {
        const home = await addHome();
        const projection = homeGovernanceProjectionFixture();
        harness.answer(home, GOVERNANCE_PATH, { body: {
            ...projection,
            authenticationOptions: { ...projection.authenticationOptions, signInService: { deploymentMode: 'external', canDisable: true } },
            policy: { ...projection.policy, authentication: disabled ? {
                status: 'narrowed', enabledMethodIds: null, permittedAccountModes: null,
                recommendedProvisioningMode: null, admission: null, signInServiceDisabled: true,
            } : { status: unreadable ? 'unreadable' : 'inherited' } },
        } });
        const settings = cloudProjection();
        harness.answer(home, SETTINGS_GET, { body: { ...settings, entries: [
            ...settings.entries,
            { key: 'HAPPIER_AUTH_SIGN_IN_SERVICE_URL', value: endpoint, source: 'home', fixed: false, editable: 'home', apply: 'live' },
        ] } });
        const screen = await render(<HomeAdministrationHappierCloudScreen serverId={home} />, 'home-cloud-sign-in');
        const { Item } = await import('@/components/ui/lists/Item');
        const row = screen.findAllByType(Item).find(node => node.props.testID === 'home-cloud-sign-in');
        expect(row?.props.detail).toBe(allowed === undefined ? undefined : allowed ? 'homeGovernance.cloud.signInAllowed' : 'common.off');
        expect(screen.getTextContent().includes('homeGovernance.cloud.recommendInactive')).toBe(allowed === false);
    });

    it('shows an administrator who is not an owner the switches as words, with no control and no write', async () => {
        const home = await addHome({ admin: true });
        harness.answer(home, SETTINGS_GET, { body: cloudProjection() });
        const screen = await render(<HomeAdministrationHappierCloudScreen serverId={home} />, 'home-feature:happierCloud.suggest');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids).toContain('home-cloud-admin-read-only');
        expect(ids.filter((id) => id.endsWith('.switch'))).toEqual([]);
        expect(harness.requestsFor(SETTINGS_SET)).toHaveLength(0);
    });

    it('opens the page, by link or by search, only on a self-hosted Home: Happier Cloud itself has no Cloud switches', async () => {
        const { HOME_CLOUD_SETTINGS } = await import('./homeCloudSettings');
        const { buildSettingHref } = await import('@/components/settings/catalog/settingDeclarations');
        const { homeAdministrationHappierCloudPath, homeAdministrationOverviewPath } = await import('./homeAdministrationRoutes');
        const route = HOME_CLOUD_SETTINGS.subpage?.route;
        if (!route) throw new Error('Expected the Happier Cloud subpage route');
        const searchHref = (serverId: string) => buildSettingHref(route, HOME_CLOUD_SETTINGS.settings['happierCloud.suggest'],
            { pathname: homeAdministrationOverviewPath(serverId), params: { serverId } });

        // Happier Cloud's own Home: a direct link reads no settings and offers no switch, and search has no row for it.
        const cloud = await harness.addHome({ name: 'Happier Cloud', serverUrl: 'https://api.happier.dev' });
        harness.answer(cloud, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
        harness.answer(cloud, SETTINGS_GET, { body: cloudProjection() });
        const onCloud = await render(<HomeAdministrationHappierCloudScreen serverId={cloud} />, 'home-cloud-not-here');
        const cloudIds = collectRenderedTestIds(onCloud.tree.toJSON());
        expect(cloudIds.some((id) => id.startsWith('home-feature:'))).toBe(false);
        expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(0);
        expect(searchHref(cloud)).toBeNull();
        await onCloud.unmount();

        // A self-hosted Home: the same link shows its switches and search lands on the page.
        const selfHosted = await addHome();
        harness.answer(selfHosted, SETTINGS_GET, { body: cloudProjection() });
        await render(<HomeAdministrationHappierCloudScreen serverId={selfHosted} />, 'home-feature:happierCloud.suggest');
        expect(searchHref(selfHosted)).toContain(homeAdministrationHappierCloudPath(selfHosted));
    });

    it('leaves the Cloud switches off Features, so each switch has one place', async () => {
        const home = await addHome();
        harness.answer(home, SETTINGS_GET, { body: cloudProjection() });
        const screen = await render(<HomeAdministrationFeaturesScreen serverId={home} />, 'home-feature:workflows');

        const ids = collectRenderedTestIds(screen.tree.toJSON());
        expect(ids.filter((id) => id.includes('happierCloud'))).toEqual([]);
    });
});
