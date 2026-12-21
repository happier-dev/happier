import * as React from 'react';
import { WidgetPresentationProvider } from '@happier-dev/plugin-ui';
import { getWidgetSizeFootprintV1 } from '@happier-dev/protocol/widgets';
import { Text } from 'react-native';
import { act } from 'react-test-renderer';
import { afterAll, expect, it, vi } from 'vitest';

import { createMachineFixture, createMachineMetadataFixture, renderScreen } from '@/dev/testkit';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionOpsNetworkBoundary } from '@/dev/testkit/harness/sessionOpsNetworkBoundary';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/components/atmosphere/glyph/glyphAtlas.native', async () => ({
    glyphAtlas: (await import('@/dev/testkit/mocks/reactNativeSkia')).createGlyphAtlasRasterMock,
}));

const network = await installSessionOpsNetworkBoundary();
const { captureServerCredentialAccountScopeLifetime, resolveServerCredentialAccountScope } = await import('@/sync/domains/scope/serverCredentialAccountScope');
const { setActiveServerId } = await import('@/sync/domains/server/serverProfiles');
const { useHomeMachineReachability } = await import('@/sync/domains/machines/reachability/useHomeMachineReachability');
const { useBoundPluginSurfaceController } = await import('@/components/plugins/surfaces/boundPluginSurfaceController');
const { readPluginActionInputSelectionPresenceSnapshot } = await import('@/components/plugins/surfaces/pluginActionInputSelectionFacts');
const { WidgetFrameBodyMetaContext, WidgetFrameBodyNoticeContext } = await import('@/components/widgets/frame/widgetFrameBodyCaption');
const { AppLocalServicesGlance } = await import('@/components/sessions/companion/glances/LocalServicesGlance');
const { t } = await import('@/text');
const { YourHomeWidgetBody } = await import('./YourHomeWidgetBody');

afterAll(() => network.dispose());

function PullRequestNotice({ serverId, accountLifetime }: { serverId: string; accountLifetime: ServerAccountScopeLifetime }) {
    const { availability: homeMachineAvailability, outage: homeMachineOutage } = useHomeMachineReachability({ serverId });
    useBoundPluginSurfaceController({ facts: {
        pluginId: 'happier.triage', contributionId: 'latest', surfaceId: 'happier.triage/latest',
        placement: 'browserSurface', platform: 'web', serverId, machineId: null, occurrenceId: null,
        accountLifetime,
        interactionEnabled: true, daemonInteractionEnabled: false,
        actionInputSelectionFactsKey: readPluginActionInputSelectionPresenceSnapshot({ hasPluginProjection: false, hasTargetedContributions: false }),
        executionOriginSelectionKind: 'unavailable', homeMachineAvailability, homeMachineOutage,
    } });
    return null;
}

it('shows the same offline Machine reason in Your Home, PRs and Local services', async () => {
    const accountId = 'offline-home';
    const { id: serverId } = await network.addHome('https://offline-home.test', accountId);
    setActiveServerId(serverId);
    const resolution = await resolveServerCredentialAccountScope(serverId);
    if (resolution.kind !== 'bound') throw new Error(`Fixture Account is ${resolution.kind}`);
    const accountLifetime = captureServerCredentialAccountScopeLifetime(resolution);
    const machine = createMachineFixture({
        id: 'studio', active: false, presenceProtocolVersion: 1,
        metadata: createMachineMetadataFixture({ displayName: 'Studio Mac' }),
    });

    function Cards() {
        const [meta, setMeta] = React.useState<React.ReactNode>(null);
        const [notice, setNotice] = React.useState('');
        const lendNotice: React.ContextType<typeof WidgetFrameBodyNoticeContext> = React.useCallback(source => {
            setNotice(source?.()?.sentence ?? '');
        }, []);
        return <WidgetPresentationProvider value={{ size: 'full', footprint: getWidgetSizeFootprintV1('home', 'full')!,
            geometry: { width: 900, height: 360 } }}>
            <WidgetFrameBodyMetaContext.Provider value={setMeta}>
                <YourHomeWidgetBody testID="your-home" />
            </WidgetFrameBodyMetaContext.Provider>
            {meta}
            <WidgetFrameBodyNoticeContext.Provider value={lendNotice}>
                <PullRequestNotice serverId={serverId} accountLifetime={accountLifetime} />
            </WidgetFrameBodyNoticeContext.Provider>
            <Text testID="prs-notice">{notice}</Text>
            <AppLocalServicesGlance serverId={serverId} testID="local-services" />
        </WidgetPresentationProvider>;
    }

    const screen = await renderScreen(<Cards />);
    try {
        await act(async () => publishMachineInventoryForTest({ serverId, accountId }, [machine]));
        expect(screen.findByTestId('your-home.machine.studio')).toBeTruthy();
        const sentence = t('widgetGlances.appUnlistedOffline', { machine: 'Studio Mac' });
        expect(screen.findByTestId('your-home.outage')?.props.children).toBe(sentence);
        expect(screen.findByTestId('prs-notice')?.props.children).toBe(sentence);
        expect(screen.getTextContent().split(sentence)).toHaveLength(4);
    } finally { await screen.unmount(); }
});
