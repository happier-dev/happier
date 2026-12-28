import * as React from 'react';
import { act } from 'react-test-renderer';
import type { MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { connectedServicesModuleState, installConnectedServicesCommonModuleMocks } from './connectedServicesTestHelpers';

installConnectedServicesCommonModuleMocks();
installDisconnectedServerSocketBoundary();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

const [{ InjectedAuthProvider }, { ConnectedServicesMultiProviderPoolsView }, { storage }, { profileDefaults }] = await Promise.all([
    import('@/auth/context/AuthContext'),
    import('./ConnectedServicesMultiProviderPoolsView'),
    import('@/sync/domains/state/storage'),
    import('@/sync/domains/profiles/profile'),
]);

afterEach(async () => {
    connectedServicesModuleState.searchParams = {};
    await account.reset();
});

it('shows the selected weekly limit and only warns when the exhausted limit is included', async () => {
    const [{ quotaTestRef: ref, quotaTestResponse, quotaTestSnapshot }, { useConnectedServiceQuotaSnapshots }] = await Promise.all([
        import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness'),
        import('@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots'),
    ]);
    const group = { service: ref.service, groupId: 'claude-rotation' };
    const pool: MultiProviderPoolV1 = {
        id: 'work', label: 'Work pool', models: [],
        legs: [
            { group: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, groupId: 'codex-rotation' } },
            { group },
        ],
    };
    const profiles = [{ ref }];
    const now = Date.now();
    const meter = { status: 'ok' as const, unit: 'requests' as const, limit: 100, resetsAt: now + 600_000, details: { limitCategory: 'usage_limit' as const } };
    const snapshot = { ...quotaTestSnapshot, ref, fetchedAt: now, meters: [
        { ...meter, meterId: 'five-hour', label: 'Five hours', used: 100, utilizationPct: 100, remainingPct: 0 },
        { ...meter, meterId: 'weekly', label: 'Weekly', used: 25, utilizationPct: 25, remainingPct: 75 },
    ] };
    connectedServicesModuleState.searchParams = { poolId: pool.id };
    await account.restore({
        accountId: 'pool-limits',
        features: createRootLayoutFeaturesResponse({
            features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
            capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
        }),
        settings: { multiProviderPoolsV1: [pool], featureToggles: { connectedServices: true, 'connectedServices.quotas': true } },
        httpAnswers: {
            '/v1/account/profile': { body: { ...profileDefaults, id: 'pool-limits',
                connectedAccountsV4: [{ ref, status: 'connected', authenticationModeId: 'oauth',
                    revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationReady: true, configurationRevision: null }],
                connectedAccountGroupsV4: [{
                    v: 1, ref: group, incarnation: 'claude-rotation-incarnation', displayName: 'Claude rotation',
                    policy: { quotaLimitSelection: { mode: 'selected', providerLimitIds: ['weekly'] } },
                    activeConnectedAccountId: ref.accountId, generation: 1, runtimeStateRevision: 0, createdAt: 1, updatedAt: 1,
                    members: [{ v: 1, connectedAccountId: ref.accountId, enabled: true, priority: 0, state: {}, createdAt: 1, updatedAt: 1 }],
                }],
            } },
            '/v4/connect/qualified/quotas': { body: quotaTestResponse(snapshot) },
        },
    });

    // Warm the same snapshot owner that the leg reads with its cache-only policy.
    function LoadHeldQuota() {
        useConnectedServiceQuotaSnapshots(profiles, { fetchPolicy: 'once' });
        return null;
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
        <LoadHeldQuota />
        <ConnectedServicesMultiProviderPoolsView />
    </InjectedAuthProvider>);
    try {
        const meterId = 'multi-provider-pool:leg:1:account:work:meters';
        const hasQuotaWarning = () => Boolean(screen.findByTestId('multi-provider-pool:leg:1:quota-reached'));
        await vi.waitFor(() => expect(screen.findByTestId(meterId)).not.toBeNull());
        const displayedMeter = () => screen.getTextContent(screen.findByTestId(meterId)!);
        expect.soft(displayedMeter()).toContain('Weekly');
        expect.soft(hasQuotaWarning()).toBe(false);

        await act(async () => {
            const state = storage.getState();
            state.applyProfile({ ...state.profile, connectedAccountGroupsV4: state.profile.connectedAccountGroupsV4.map(accountPool => ({
                ...accountPool, policy: { ...accountPool.policy, quotaLimitSelection: { mode: 'all', providerLimitIds: [] } },
            })) });
        });
        expect(displayedMeter()).toContain('Five hours');
        expect(hasQuotaWarning()).toBe(true);
    } finally {
        await screen.unmount();
    }
});
