import * as React from 'react';
import { View } from 'react-native';
import { QualifiedConnectedAccountRefSchema } from '@happier-dev/protocol/connect/qualified-connected-account-persistence';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import { afterEach, expect, it, vi } from 'vitest';

import {
    PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent,
} from '@/components/appShell/panes/paneHeaderSlot';
import { TextLinkButton } from '@/components/ui/buttons/TextLinkButton';
import { Item } from '@/components/ui/lists/Item';
import { Text } from '@/components/ui/text/Text';
import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { createProviderSettingsAccountHarness } from '@/dev/testkit/harness/providerSettingsHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { loadSyncSingletonForTests } from '@/dev/testkit/harness/syncSingletonLoader';
import { t } from '@/text';
import { formatAsOfTime } from '@/utils/time/formatAsOfTime';

vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);
installDisconnectedServerSocketBoundary();
const account = createProviderSettingsAccountHarness();
await loadSyncSingletonForTests();

vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    return createUnistylesMock();
});

const { SessionConnectionAccounts, SessionConnectionAccountsContent } = await import('./SessionConnectionAccounts');
const { SessionConnectionsHeader, SessionConnectionsPaneContent } = await import('./SessionConnectionsPane');

afterEach(async () => {
    await standardCleanup();
    await account.reset();
});

function PublishedSummary() {
    const content = usePublishedPaneHeaderContent('connections');
    return <Text>{content?.line?.segments.map(segment => typeof segment === 'string' ? segment : segment.text).join(' · ')}</Text>;
}

it('keeps the live conversation and sign-in actions in the same pane as its account rows and summary', async () => {
    const openLink = vi.fn();
    const reconnect = vi.fn();
    const openProvider = vi.fn();
    const screen = await renderScreen(<PaneHeaderSlotProvider>
        <PaneHeaderSlotScope slotKey="connections">
            <PublishedSummary />
            <SessionConnectionsHeader conversations={[{ text: '1 needs you', attention: true }, '2 conversations']} mcpCount={null} />
            <SessionConnectionsPaneContent
                linkAction={<TextLinkButton testID="link-conversation" label="Link" onPress={openLink} />}
                conversations={<Item title="#releases" subtitle="Slack" mode="info" />}
                mcp={null}
                accounts={<SessionConnectionAccountsContent accounts={[
                    { key: 'github', title: 'GitHub', onSignIn: reconnect },
                    { key: 'provider', title: 'Claude', onOpen: openProvider },
                ]} />} />
        </PaneHeaderSlotScope>
    </PaneHeaderSlotProvider>);
    const labels = screen.getTextContent();
    expect(labels).toContain('1 needs you · 2 conversations');
    expect(labels).toContain('#releases');
    expect(labels).toContain('GitHub');
    await screen.pressByTestIdAsync('link-conversation');
    await screen.pressByTestIdAsync('session-connections.sign-in:github');
    await screen.pressByTestIdAsync('session-connections.account:provider');
    expect(openLink).toHaveBeenCalledOnce();
    expect(reconnect).toHaveBeenCalledOnce();
    expect(openProvider).toHaveBeenCalledOnce();
});

it('shows when the connected account usage was read in the Connections pane', async () => {
    const [{ InjectedAuthProvider }, { quotaTestRef, quotaTestResponse, quotaTestSnapshot },
        { useConnectedServiceQuotaSnapshots }, { storage }, { profileDefaults }] = await Promise.all([
        import('@/auth/context/AuthContext'),
        import('@/hooks/server/connectedServices/qualifiedConnectedAccountQuotaTestHarness'),
        import('@/hooks/server/connectedServices/useConnectedServiceQuotaSnapshots'),
        import('@/sync/domains/state/storage'),
        import('@/sync/domains/profiles/profile'),
    ]);
    const now = Date.now();
    const oldAt = now - 600_000;
    const accountId = 'connections-quota-owner';
    const serviceId = buildQualifiedPluginContributionKey(quotaTestRef.service);
    const readings = [
        { ref: { ...quotaTestRef, accountId: 'old' }, fetchedAt: oldAt },
        { ref: { ...quotaTestRef, accountId: 'fresh' }, fetchedAt: now },
    ];
    const { serverId } = await account.restore({
        accountId,
        features: createRootLayoutFeaturesResponse({
            features: { connectedServices: { enabled: true, quotas: { enabled: true } } },
            capabilities: { connectedServices: { credentialDelete: { revisionGuard: false }, qualifiedAccounts: { protocolVersion: 4 } } },
        }),
        settings: { featureToggles: { connectedServices: true, 'connectedServices.quotas': true } },
        httpAnswers: {
            '/v1/account/profile': { body: { ...profileDefaults, id: accountId,
                connectedAccountsV4: readings.map(({ ref }) => ({ ref, status: 'connected', authenticationModeId: 'oauth',
                    revisionSemantics: 'revisioned', credentialRevision: 'csr_0123456789ABCDEFGHJKMNPQRS',
                    configurationReady: true, configurationRevision: null })),
            } },
            '/v4/connect/qualified/quotas': { select: (_input, { url }) => {
                const ref = parseQualifiedConnectedAccountV4StructuredQueryValue(
                    QualifiedConnectedAccountRefSchema, new URL(url).searchParams.get('ref')!,
                );
                const reading = readings.find(item => item.ref.accountId === ref.accountId);
                if (!reading) return { status: 404 };
                return { body: quotaTestResponse({ ...quotaTestSnapshot, ref, fetchedAt: reading.fetchedAt, staleAfterMs: 300_000,
                    meters: [{ meterId: 'weekly', label: 'Weekly', status: 'ok', unit: 'requests',
                        limit: 100, used: 68, utilizationPct: 68, remainingPct: 32, resetsAt: now + 600_000,
                        details: { limitCategory: 'usage_limit' } }] }) };
            } },
        },
    });
    const sessions = readings.map(({ ref }) => createSessionFixture({
        id: ref.accountId, serverId, active: true, activeAt: now,
        metadata: { ...createSessionFixture().metadata, path: '/repo', host: 'test', flavor: 'claude',
            connectedServices: { v: 2, bindingsByServiceId: {
                [serviceId]: { source: 'connected', selection: 'profile', profileId: ref.accountId },
            } },
        },
    }));
    storage.getState().applySessions(sessions);

    function LoadHeldQuota() {
        useConnectedServiceQuotaSnapshots(readings, { fetchPolicy: 'once' });
        return null;
    }
    const screen = await renderScreen(<InjectedAuthProvider credentials={account.credentials}>
        <LoadHeldQuota />
        {sessions.map(({ id }) => <View key={id} testID={`pane:${id}`}>
            <SessionConnectionsPaneContent conversations={null} mcp={null}
                accounts={<SessionConnectionAccounts address={{ serverId, sessionId: id }} active />} />
        </View>)}
    </InjectedAuthProvider>);
    try {
        const rowText = (id: string) => {
            const pane = screen.findByTestId(`pane:${id}`);
            const row = pane?.findAllByProps({ testID: `session-connections.account:${serviceId}` })[0];
            return row ? screen.getTextContent(row) : '';
        };
        const usage = t('sessionWork.connections.usage', { meter: 'Weekly', percent: 68 });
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
