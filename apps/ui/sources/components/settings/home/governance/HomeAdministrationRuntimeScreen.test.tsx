import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Imported from their own testkit modules rather than the `@/dev/testkit` barrel, for the reason
 * `HomeAdministrationTeamsScreen.test.tsx` gives: the barrel binds the real transports before the
 * Home boundaries are installed.
 */
import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import { homeGovernanceProjectionFixture, homeSettingsProjectionFixture } from '@/dev/testkit/fixtures/homeGovernanceFixtures';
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
// Opening the guide leaves the app (the platform's browser hand-off): the one boundary the banner reaches.
vi.mock('@/utils/url/requestOpenExternalUrl', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/utils/url/requestOpenExternalUrl')>()), requestOpenExternalUrl: vi.fn(async () => true) }));

installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => ({
        useRouter: () => ({ push: vi.fn(), back: vi.fn(), setParams: vi.fn() }),
        useNavigation: () => ({ setOptions: vi.fn(), addListener: vi.fn(() => () => {}) }),
        useLocalSearchParams: () => ({}),
    }),
});

// Only the network and the device credential store are replaced; the Action executor, strict
// schemas, the settings engine and the page are the production ones.
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { resetServerFeaturesClientForTests } = await import('@/sync/api/capabilities/serverFeaturesClient');
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');
const { requestOpenExternalUrl } = await import('@/utils/url/requestOpenExternalUrl');

const GOVERNANCE_PATH = '/v1/home/governance/get';
const SETTINGS_GET = '/v1/home/settings/get';
const WARNING = 'home-runtime-configuration-warning';

const ACCOUNT_ID = 'account-1';

async function renderRuntime(settings: ReturnType<typeof homeSettingsProjectionFixture>) {
    return (await renderRuntimeFor(settings)).screen;
}

async function renderRuntimeFor(settings: ReturnType<typeof homeSettingsProjectionFixture>) {
    const home = await harness.addHome({ name: 'Home A', serverUrl: 'https://home-a.example', accountId: ACCOUNT_ID });
    harness.answer(home, GOVERNANCE_PATH, { body: homeGovernanceProjectionFixture() });
    harness.answer(home, SETTINGS_GET, { body: settings });
    const { HomeAdministrationRuntimeScreen } = await import('./HomeAdministrationRuntimeScreen');
    const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
    resetHomeGovernanceEngineForTests();
    const screen = await renderScreen(<HomeAdministrationRuntimeScreen serverId={home} />);
    await waitForHomeGovernance(() => {
        expect(harness.requestsFor(SETTINGS_GET).length).toBeGreaterThan(0);
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain('home-runtime-version');
        expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain('home-runtime-settings-unknown');
    });
    return { home, screen };
}

beforeEach(async () => {
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
    resetHomeGovernanceSnapshotsForTests();
    resetServerFeaturesClientForTests();
    vi.mocked(requestOpenExternalUrl).mockClear();
    await harness.reset();
});

afterEach(() => {
    standardCleanup();
});

describe('HomeAdministrationRuntimeScreen', { timeout: 180_000 }, () => {
    it('tells the owner their Home runs on the published sample secret and opens the rotation guide', async () => {
        const screen = await renderRuntime(homeSettingsProjectionFixture({ configurationWarning: 'server_sample_master_secret' }));
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(WARNING);
        // It says the warning lasts while the sample is configured, and what rotating keys does and does not cover.
        expect(screen.getTextContent()).toContain('homeGovernance.runtime.sampleSecretStays');
        expect(screen.getTextContent()).toContain('homeGovernance.runtime.sampleSecretRotationScope');
        await screen.tree.pressByTestIdAsync(`${WARNING}.action`);
        expect(requestOpenExternalUrl).toHaveBeenCalledTimes(1);
        expect(vi.mocked(requestOpenExternalUrl).mock.calls[0]?.[0]).toBe('https://docs.happier.dev/self-hosting/env#server-key-rotation');
        // The page's one settings read serves the warning too.
        expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(1);
    });

    it('clears the warning once a later read no longer reports it', async () => {
        const { home, screen } = await renderRuntimeFor(homeSettingsProjectionFixture({ configurationWarning: 'server_sample_master_secret' }));
        expect(collectRenderedTestIds(screen.tree.toJSON())).toContain(WARNING);
        harness.answer(home, SETTINGS_GET, { body: homeSettingsProjectionFixture() });
        const { refreshHomeSettings } = await import('@/sync/engine/home/governance/homeSettingsEngine');
        await act(async () => { await refreshHomeSettings({ serverId: home, accountId: ACCOUNT_ID }); });
        await waitForHomeGovernance(() => {
            expect(harness.requestsFor(SETTINGS_GET)).toHaveLength(2);
            expect(collectRenderedTestIds(screen.tree.toJSON())).not.toContain(WARNING);
        });
    });
});
