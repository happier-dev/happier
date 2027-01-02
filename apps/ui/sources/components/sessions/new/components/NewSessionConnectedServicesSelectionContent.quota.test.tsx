import * as React from 'react';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { afterEach, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({ Platform: { OS: 'ios' } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installDisconnectedServerSocketBoundary();

const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

const [{ InjectedAuthProvider }, { NewSessionConnectedServicesSelectionContent }, { createConnectedServiceOptionId }, { t }] = await Promise.all([
    import('@/auth/context/AuthContext'),
    import('./NewSessionConnectedServicesSelectionContent'),
    import('./buildNewSessionConnectedServicesSelectionListModel'),
    import('@/text'),
]);

afterEach(() => account.reset());

it('adds the reading time to the old single-account usage subtitle in the picker', async () => {
    const { quotaTestRef, quotaTestResponse, quotaTestSnapshot } = await import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness');
    const serviceId = buildQualifiedPluginContributionKey(quotaTestRef.service);
    const now = Date.now();
    const oldAt = now - 600_000;
    const readings = [
        { profileId: 'old', fetchedAt: oldAt },
        { profileId: 'fresh', fetchedAt: now },
    ];
    await account.restore({
        accountId: 'picker-quota-owner',
        features: createRootLayoutFeaturesResponse({
            features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
            capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
        }),
        settings: { featureToggles: { connectedServices: true, 'connectedServices.quotas': true } },
        httpAnswers: {
            '/v4/connect/qualified/quotas': { select: (_input, { url }) => {
                const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountRefSchema, new URL(url).searchParams.get('ref')!,
                );
                const reading = readings.find(item => item.profileId === ref.accountId);
                if (!reading) return { status: 404 };
                return { body: quotaTestResponse({ ...quotaTestSnapshot, ref, fetchedAt: reading.fetchedAt, staleAfterMs: 300_000,
                    meters: [{ meterId: 'weekly', label: 'Weekly', status: 'ok', unit: 'requests',
                        limit: 100, used: 68, utilizationPct: 68, remainingPct: 32, resetsAt: null,
                        details: { limitCategory: 'usage_limit' } }] }) };
            } },
        },
    });

    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
        <NewSessionConnectedServicesSelectionContent
            supportedServiceIds={[serviceId]}
            profileOptionsByServiceId={{ [serviceId]: readings.map(({ profileId }) => ({
                profileId, status: 'connected', providerEmail: `${profileId}@example.com`,
            })) }}
            groupOptionsByServiceId={{}}
            bindingsByServiceId={{}}
            setBindingForService={() => undefined}
            onOpenSettings={() => undefined}
            maxHeight={420}
        />
    </InjectedAuthProvider>);
    try {
        const prefix = 'new-session.connected-services.selection-list:new-session-connected-services-root';
        const rowText = (profileId: string) => {
            const row = screen.findByTestId(`${prefix}:option:${createConnectedServiceOptionId(serviceId, profileId)}`);
            return row ? screen.getTextContent(row) : '';
        };
        const usage = `Weekly · ${t('connectedServices.quota.remaining', { percent: '32%' })}`;
        await waitForHomeGovernance(() => {
            expect(rowText('old')).toContain(usage);
            expect(rowText('fresh')).toContain(usage);
        });
        const oldAsOf = t('settingsOverview.asOf', { time: formatAsOfTime(oldAt) });
        expect(rowText('fresh')).not.toContain(t('settingsOverview.asOf', { time: '' }).trim());
        expect(rowText('old').replaceAll('\u00a0', ' ')).toContain(`${usage} · ${oldAsOf}`);
    } finally {
        await screen.unmount();
    }
});
