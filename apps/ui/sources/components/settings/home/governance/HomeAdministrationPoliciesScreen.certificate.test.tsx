import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { standardCleanup } from '@/dev/testkit/cleanup/standardCleanup';
import {
    homeGovernanceProjectionFixture,
    homeSettingEntryFixture,
    homeSettingsProjectionFixture,
} from '@/dev/testkit/fixtures/homeGovernanceFixtures';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { renderScreen } from '@/dev/testkit/render/renderScreen';
import { installSettingsViewCommonModuleMocks } from '../../settingsViewTestHelpers';

const routerPush = vi.hoisted(() => vi.fn());
installSettingsViewCommonModuleMocks({
    storage: 'real',
    router: async () => {
        const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
        return createExpoRouterMock({ params: () => ({}), navigation: { setOptions: () => undefined }, router: { push: routerPush, replace: vi.fn(), dismissTo: vi.fn() } }).module;
    },
});
const harness = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(harness);
const { HomeAdministrationPoliciesScreen } = await import('./HomeAdministrationPoliciesScreen');
const { resetHomeGovernanceEngineForTests } = await import('@/sync/engine/home/governance/homeGovernanceEngine');
const { resetHomeGovernanceSnapshotsForTests } = await import('@/sync/store/home/governance/homeGovernanceSnapshots');
const { resetHomeSettingsEngineForTests } = await import('@/sync/engine/home/governance/homeSettingsEngine');
const { resetHomeSettingsSnapshotsForTests } = await import('@/sync/store/home/governance/homeSettingsSnapshots');

const ROW = 'home-policy-certificate-create-account';

beforeEach(async () => {
    standardCleanup();
    routerPush.mockReset();
    resetHomeGovernanceEngineForTests();
    resetHomeGovernanceSnapshotsForTests();
    resetHomeSettingsEngineForTests();
    resetHomeSettingsSnapshotsForTests();
    await harness.reset();
});
afterEach(() => standardCleanup());

async function renderPolicies(url: string, withCertificate: boolean) {
    const serverId = await harness.addHome({ name: 'Harbor', serverUrl: url, accountId: 'owner-1' });
    const projection = homeGovernanceProjectionFixture();
    if (withCertificate) {
        projection.authenticationOptions = {
            ...projection.authenticationOptions,
            methods: [...projection.authenticationOptions.methods, { id: 'mtls', actions: [{ id: 'login', enabled: true, mode: 'either' }] }],
        };
    }
    harness.answer(serverId, '/v1/home/governance/get', { body: projection });
    harness.answer(serverId, '/v1/home/settings/get', {
        body: homeSettingsProjectionFixture({
            revision: 3,
            entries: [homeSettingEntryFixture('HAPPIER_FEATURE_AUTH_MTLS__AUTO_PROVISION', {
                value: true, source: 'home', declaration: { type: 'boolean', section: 'features', group: 'mtls' },
            })],
        }),
    });
    const screen = await renderScreen(<HomeAdministrationPoliciesScreen serverId={serverId} />);
    await waitForHomeGovernance(() => expect(screen.findByTestId('home-policy-auth-admission')).not.toBeNull());
    return { serverId, screen };
}

describe('Policies: Certificate account creation (HC4)', () => {
    it('shows whether a certificate creates an account, read once with the page, and leads to Certificate → New accounts', async () => {
        const { serverId, screen } = await renderPolicies('https://harbor-policies-certificate.example', true);
        await waitForHomeGovernance(() => expect(screen.getTextContent()).toContain('homeGovernance.certificate.policiesCreateAccountOn'));
        expect(harness.requestsFor('/v1/home/settings/get')).toHaveLength(1);
        // Policies only shows it: the one control is on Certificate → New accounts.
        expect(screen.findByTestId(`${ROW}-switch`)).toBeNull();
        await screen.pressByTestIdAsync(`${ROW}.link`);
        expect(routerPush).toHaveBeenCalledWith(`/settings/home/${encodeURIComponent(serverId)}/sign-in-providers/certificate/newAccounts`);
    });

    it('says nothing about certificates on a Home without certificate sign-in', async () => {
        const { screen } = await renderPolicies('https://harbor-policies-no-certificate.example', false);
        await waitForHomeGovernance(() => expect(harness.requestsFor('/v1/home/settings/get')).toHaveLength(1));
        expect(screen.findByTestId(ROW)).toBeNull();
    });
});
