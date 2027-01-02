import * as React from 'react';
import { act } from 'react-test-renderer';
import { buildProviderAccountUsageRecordId } from '@happier-dev/protocol/connect/account-usage-primitives';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import type { MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';
import { connectedServicesModuleState, installConnectedServicesCommonModuleMocks } from './connectedServicesTestHelpers';

installConnectedServicesCommonModuleMocks({ text: () => vi.importActual('@/text') });
installDisconnectedServerSocketBoundary();
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

const [{ InjectedAuthProvider }, { ConnectedServicesMultiProviderPoolsView }, { storage }, { profileDefaults }, { t }] = await Promise.all([
    import('@/auth/context/AuthContext'),
    import('./ConnectedServicesMultiProviderPoolsView'),
    import('@/sync/domains/state/storage'),
    import('@/sync/domains/profiles/profile'),
    import('@/text'),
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

it('dates the old weekly reading once in its provider row', async () => {
    const [{ quotaTestRef, quotaTestResponse, quotaTestSnapshot }, { useConnectedServiceQuotaSnapshots }] = await Promise.all([
        import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness'),
        import('@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots'),
    ]);
    const now = Date.now();
    const oldAt = now - 600_000;
    const readings = [
        { ref: quotaTestRef, fetchedAt: oldAt, groupId: 'claude-rotation', title: 'Claude rotation' },
        { ref: { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'fresh' },
            fetchedAt: now, groupId: 'codex-rotation', title: 'Codex rotation' },
    ];
    const pool: MultiProviderPoolV1 = {
        id: 'quota-age', label: 'Work pool', models: [],
        legs: readings.map(({ ref, groupId }) => ({ group: { service: ref.service, groupId } })),
    };
    const accountId = 'pool-quota-age';
    connectedServicesModuleState.searchParams = { poolId: pool.id };
    await account.restore({
        accountId,
        features: createRootLayoutFeaturesResponse({
            features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
            capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
        }),
        settings: { multiProviderPoolsV1: [pool], featureToggles: { connectedServices: true, 'connectedServices.quotas': true } },
        httpAnswers: {
            '/v1/account/profile': { body: { ...profileDefaults, id: accountId,
                connectedAccountsV4: readings.map(({ ref }) => ({ ref, status: 'connected', authenticationModeId: 'oauth',
                    revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationReady: true, configurationRevision: null })),
                connectedAccountGroupsV4: readings.map(({ ref, groupId, title }) => ({
                    v: 1, ref: { service: ref.service, groupId }, incarnation: `${groupId}-incarnation`, displayName: title,
                    policy: { quotaLimitSelection: { mode: 'selected', providerLimitIds: ['weekly'] } },
                    activeConnectedAccountId: ref.accountId, generation: 1, runtimeStateRevision: 0, createdAt: 1, updatedAt: 1,
                    members: [{ v: 1, connectedAccountId: ref.accountId, enabled: true, priority: 0, state: {}, createdAt: 1, updatedAt: 1 }],
                })),
            } },
            '/v4/connect/qualified/quotas': { select: (_input, { url }) => {
                const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountRefSchema, new URL(url).searchParams.get('ref')!,
                );
                const reading = readings.find(item => item.ref.accountId === ref.accountId);
                if (!reading) return { status: 404 };
                const activeAccountId = `provider-${ref.accountId}`;
                const response = quotaTestResponse({ ...quotaTestSnapshot, ref, activeAccountId,
                    fetchedAt: reading.fetchedAt, staleAfterMs: 300_000,
                    meters: [{ meterId: 'weekly', label: 'Weekly', status: 'ok', unit: 'requests',
                        limit: 100, used: 68, utilizationPct: 68, remainingPct: 32, resetsAt: now + 600_000,
                        details: { limitCategory: 'usage_limit' } }] });
                return { body: { ...response, sourceResolution: { ...response.sourceResolution,
                    recordId: buildProviderAccountUsageRecordId({ providerId: ref.service.localId,
                        accountSubjectId: activeAccountId, subjectKind: 'account', quotaScope: 'account' }),
                } } };
            } },
        },
    });

    function LoadHeldQuota() {
        useConnectedServiceQuotaSnapshots(readings, { fetchPolicy: 'once' });
        return null;
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
        <LoadHeldQuota />
        <ConnectedServicesMultiProviderPoolsView />
    </InjectedAuthProvider>);
    try {
        const text = (testID: string) => {
            const row = screen.findByTestId(testID);
            return row ? screen.getTextContent(row) : '';
        };
        const oldLeg = 'multi-provider-pool:leg:0';
        const freshLeg = 'multi-provider-pool:leg:1';
        const oldMember = `${oldLeg}:account:work:meters`;
        const freshMember = `${freshLeg}:account:fresh:meters`;
        await vi.waitFor(() => {
            expect(text(oldMember)).toContain('32%');
            expect(text(freshMember)).toContain('32%');
        });
        const count = t('connectedServicesSettings.accountCount', { count: 1 });
        const asOfLabel = t('settingsOverview.asOf', { time: '' }).trim();
        const oldAsOf = t('settingsOverview.asOf', { time: formatAsOfTime(oldAt) });
        expect(text(freshLeg)).toContain(count);
        expect(text(freshLeg)).not.toContain(asOfLabel);
        expect(text(oldMember)).not.toContain(asOfLabel);
        expect(text(freshMember)).not.toContain(asOfLabel);
        expect(text(oldLeg).replaceAll('\u00a0', ' ')).toContain(`${count} · ${oldAsOf}`);
        expect(screen.getTextContent().split(asOfLabel)).toHaveLength(2);
    } finally {
        await screen.unmount();
    }
});
