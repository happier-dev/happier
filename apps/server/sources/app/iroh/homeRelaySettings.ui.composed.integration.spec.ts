import 'fake-indexeddb/auto';
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { createDisabledAuthEmailDelivery } from '@/app/auth/email/authEmailAdapters';
import { readHomeSettings, readStoredHomeSettingsForStartup } from '@/app/home/settings/startupHomeSettingsRead';
import { buildStartupHomeEnv } from '@/app/home/settings/startupHomeEnv';
import { SERVER_CONFIG_REGISTRY } from '@/config/serverConfigRegistry';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

import { installSettingsViewCommonModuleMocks } from '../../../../ui/sources/components/settings/settingsViewTestHelpers';
import { standardCleanup } from '../../../../ui/sources/dev/testkit/cleanup/standardCleanup';
import { homeGovernanceProjectionFixture, homeReachabilityFixture } from '../../../../ui/sources/dev/testkit/fixtures/homeGovernanceFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '../../../../ui/sources/dev/testkit/harness/homeGovernanceHarness';
import { loadSyncSingletonForTests } from '../../../../ui/sources/dev/testkit/harness/syncSingletonLoader';
import { renderScreen } from '../../../../ui/sources/dev/testkit/render/renderScreen';
import { getHomeSettingsSnapshot } from '../../../../ui/sources/sync/store/home/governance/homeSettingsSnapshots';
import { registerHomeSettingsRoutes } from '../api/routes/home/homeSettingsRoutes';
import { readHomeIrohEndpointConfigFromEnv } from './homeIrohEndpointConfig';

vi.mock('expo-router/build/react-navigation/native/index', async () => {
    const { createReactNavigationNativeMock } = await import('../../../../ui/sources/dev/testkit/mocks/reactNavigation');
    return createReactNavigationNativeMock();
});
vi.mock('expo-file-system', async () => {
    const { createExpoFileSystemFileMock } = await import('../../../../ui/sources/dev/testkit/mocks/expoFileSystem');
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

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
let sqlite: LightSqliteHarness;

beforeAll(async () => {
    sqlite = await createLightSqliteHarness({
        tempDirPrefix: 'home-relay-settings-', initAuth: false, initEncrypt: true,
        env: {
            HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home',
            HAPPIER_IROH_RELAY_URLS: undefined,
            HAPPIER_IROH_RELAY_POLICY: undefined,
        },
    });
    await loadSyncSingletonForTests();
}, 120_000);
afterAll(async () => {
    standardCleanup();
    vi.unstubAllGlobals();
    await sqlite?.close();
});

it('clears the last relay from Reach and reads the persisted choice at the next startup', async () => {
    const { HomeAdministrationReachScreen } = await import('../../../../ui/sources/components/settings/home/governance/HomeAdministrationReachScreen');
    const urls = 'HAPPIER_IROH_RELAY_URLS';
    const ownRelay = 'https://own.example.test';
    const releaseRelay = 'https://release.example.test';
    const operatorRelay = 'https://operator.example.test';
    const setPath = '/v1/home/settings/set';
    const getPath = '/v1/home/settings/get';
    const owner = await db.account.create({ data: { publicKey: 'relay-settings-owner', homeRole: 'owner' } });
    const serverId = await homes.addHome({
        name: 'Relay Home', serverUrl: 'https://home.example.test', accountId: owner.id, currentAccount: true,
    });
    const scope = { serverId, accountId: owner.id };
    homes.answer(serverId, '/v1/home/governance/get', { body: homeGovernanceProjectionFixture({
        viewer: { accountId: owner.id, homeRole: 'owner', status: 'active' },
    }) });
    homes.answer(serverId, '/v1/home/reachability/get', { body: homeReachabilityFixture() });
    vi.stubGlobal('__HAPPIER_PERSONAL_HOME_RELEASE_RELAY_ORIGIN__', releaseRelay);

    const restart = async (operatorUrls?: string) => {
        const { env } = buildStartupHomeEnv({
            env: { HAPPIER_MANAGED_RELAY_PURPOSE: 'personal-home', [urls]: operatorUrls },
            stored: await readStoredHomeSettingsForStartup(), registry: SERVER_CONFIG_REGISTRY, now: new Date(),
        });
        return readHomeIrohEndpointConfigFromEnv(env);
    };
    await withAuthenticatedTestApp(app => registerHomeSettingsRoutes(app, { authEmailDelivery: createDisabledAuthEmailDelivery() }), async app => {
        const inject = (url: string, payload: unknown) => app.inject({
            method: 'POST', url, headers: { 'x-test-user-id': owner.id, 'content-type': 'application/json' },
            payload: JSON.stringify(payload),
        });
        for (const path of [setPath, getPath]) {
            homes.answer(serverId, path, { select: async input => {
                const reply = await inject(path, input);
                return { status: reply.statusCode, body: reply.json() };
            } });
        }
        const seed = await inject(setPath, { expectedRevision: 0, values: { [urls]: [ownRelay] } });
        expect(seed.statusCode, seed.body).toBe(200);
        expect((await restart()).relayUrls).toEqual([ownRelay]);

        const renderReach = () => renderScreen(React.createElement(HomeAdministrationReachScreen, { serverId }));
        const screen = await renderReach();
        const remove = 'home-reach-relay-servers.list.remove.0';
        await waitForHomeGovernance(() => expect(screen.findByTestId(remove)).not.toBeNull());
        await screen.pressByTestIdAsync(remove);
        await waitForHomeGovernance(() => expect(homes.requestsFor(setPath)[0]?.input).toEqual({
            expectedRevision: 1, values: { [urls]: null },
        }));
        await vi.waitFor(async () => expect(await readHomeSettings()).toMatchObject({ revision: 2 }));
        expect((await readHomeSettings()).values).not.toHaveProperty(urls);
        expect((await restart()).relayUrls).toEqual([releaseRelay]);
        expect((await restart(operatorRelay)).relayUrls).toEqual([operatorRelay]);

        await waitForHomeGovernance(() => expect(getHomeSettingsSnapshot(scope)?.settings?.revision).toBe(2));
        await screen.unmount();
        const policyScreen = await renderReach();
        const off = 'home-reach-relay-policy:disabled';
        const automatic = 'home-reach-relay-policy:automatic';
        await waitForHomeGovernance(() => expect(policyScreen.findByTestId(off)).not.toBeNull());
        await act(async () => {
            policyScreen.pressByTestId(off);
            await waitForHomeGovernance(() => expect(getHomeSettingsSnapshot(scope)?.settings?.revision).toBe(3));
        });
        expect(homes.requestsFor(setPath)[1]?.input).toEqual({
            expectedRevision: 2, values: { HAPPIER_IROH_RELAY_POLICY: 'disabled' },
        });
        expect(await restart()).toMatchObject({ relayPolicy: 'disabled', relayUrls: [] });

        await act(async () => {
            policyScreen.pressByTestId(automatic);
            await waitForHomeGovernance(() => expect(getHomeSettingsSnapshot(scope)?.settings?.revision).toBe(4));
        });
        expect(homes.requestsFor(setPath)[2]?.input).toEqual({
            expectedRevision: 3, values: { HAPPIER_IROH_RELAY_POLICY: 'automatic' },
        });
        expect((await readHomeSettings()).values).not.toHaveProperty(urls);
        expect(await restart()).toMatchObject({ relayPolicy: 'automatic', relayUrls: [releaseRelay] });

        const savedEmpty = await inject(setPath, {
            expectedRevision: (await readHomeSettings()).revision, values: { [urls]: [] },
        });
        expect(savedEmpty.statusCode, savedEmpty.body).toBe(200);
        expect((await readHomeSettings()).values[urls]).toEqual([]);
        expect((await restart()).relayUrls).toEqual([]);
        expect((await restart('')).relayUrls).toEqual([]);
    });
});
