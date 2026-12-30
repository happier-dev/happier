import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { storage } from '@/sync/domains/state/storageStore';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { createPluginFileViewerProjectionFixture } from '@/dev/testkit/fixtures/pluginFileViewerProjectionFixture';
import { EMPTY_PLUGIN_UI_PROJECTION, normalizePluginUiProjection } from '@/sync/domains/plugins/ui/projection';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';
import { createWorkspaceFileDetailsTab } from '@/components/appShell/panes/details/fileDetailsTab';

installSessionDetailsPanelCommonModuleMocks();
const runtime = installSessionPaneRuntimeTestHarness();

describe('SessionDetailsPanel plugin runtime wiring', () => {
    it.each([
        { scopeSessionId: 's1', phase: 'establishing' as const, accepted: true },
        { scopeSessionId: 's2', phase: 'current' as const, accepted: false },
    ])('admits only the exact registered Session snapshot ($scopeSessionId)', async ({ scopeSessionId, phase, accepted }) => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { DetailsSurfaceHost, createDetailsSurfaceDescriptor } = await import('@/components/appShell/panes/details/surfaces');
        const projection = { ...EMPTY_PLUGIN_UI_PROJECTION, generation: 17 };
        const screen = await renderScreen(<runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1" paneSurfaceScope={{
                targetKind: 'session', sessionId: scopeSessionId, serverId: runtime.serverId,
                machineId: 'machine-from-pane-driver', pluginUiProjection: projection,
                projectionPhase: phase, interactionEnabled: true, platform: 'web',
            }} />
        </runtime.Wrapper>);
        await act(async () => runtime.pane.openDetailsTab({
            key: 'unsupported:runtime', kind: 'unsupported', title: 'Runtime probe',
            resource: { kind: 'unsupported' },
        }, { intent: 'pinned' }));
        const host = screen.tree.findByType(DetailsSurfaceHost);
        expect(host.props.scope).toEqual({
            kind: 'session', sessionId: 's1',
            machineId: accepted ? 'machine-from-pane-driver' : null,
            serverId: accepted ? runtime.serverId : null,
        });
        // Exercise the registered renderer's public file-view input. An establishing projection
        // keeps its snapshot but cannot launch; a wrong Session cannot borrow the focused Home.
        const tab = { ...createWorkspaceFileDetailsTab('README.md'), isPinned: true, isPreview: false };
        const descriptor = createDetailsSurfaceDescriptor({ tab, scope: host.props.scope, region: 'details' });
        const renderer = host.props.renderers.find((candidate: { id: string }) => candidate.id === 'session-file');
        expect(renderer).toBeDefined();
        const element = renderer.render({
            tab, descriptor, scope: host.props.scope, region: 'details', active: true, callbacks: host.props.callbacks,
        });
        expect(React.isValidElement(element)).toBe(true);
        if (!React.isValidElement<React.ComponentProps<typeof import('./SessionDetailsPanelDetailViews')['SessionFileDetailsViewForPanel']>>(element)) {
            throw new Error('Expected the real file-view adapter');
        }
        expect(element.props.openableContentViewer).toMatchObject({
            targetKind: 'session', projection: accepted ? projection : null,
            scopedLaunchFacts: {
                serverId: accepted ? runtime.serverId : null,
                machineId: accepted ? 'machine-from-pane-driver' : null,
                interactionEnabled: false,
            },
        });
    });

    it('shows a file through its plugin viewer when the file stands alone in its own tab', async () => {
        const { SessionDetailsPanel } = await import('./SessionDetailsPanel');
        const { PluginSurfacePlacementHost } = await import('@/components/plugins/surfaces');
        const { projection: described, placementId } = createPluginFileViewerProjectionFixture({ target: 'session',
            serverIdentityId: runtime.serverIdentityId, machineId: 'm1', relativePathPattern: 'shop/*/prices.xlsx' });
        // The daemon's answer is the boundary; matching, launching and mounting stay real.
        const projection = normalizePluginUiProjection(described, 'web');
        // The Session's own computer and folder: without them a file page has nowhere to read from.
        storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: runtime.serverId, active: true,
            metadata: { machineId: 'm1', path: '/repo', host: 'test-machine' } })]);
        const machine = createHydratedPlainMachineFixture({ id: 'm1', accountId: 'account-a',
            machine: { activeAt: Date.now(), presenceProtocolVersion: 1 } });
        storage.getState().applyMachines([machine], true, { sourceServerId: runtime.serverId });
        const accountScope = runtime.accountScope;
        if (!accountScope) throw new Error('Expected the pane Home');
        await publishMachineInventoryForTest(accountScope, [machine]);
        const openAddress = vi.fn();
        const page = (path: string) => <runtime.Wrapper>
            <SessionDetailsPanel sessionId="s1" routeServerId={runtime.serverId} scopeId="session:s1:alone" presentation="screen"
                destinationTab={{ ...createWorkspaceFileDetailsTab(path), isPinned: true, isPreview: false }} destinationActive
                onOpenDestinationTab={openAddress} paneSurfaceScope={{
                    targetKind: 'session', sessionId: 's1', serverId: runtime.serverId, machineId: 'm1',
                    pluginUiProjection: projection, projectionPhase: 'current', interactionEnabled: true, platform: 'web',
                    accountLifetime: captureActiveServerAccountScopeLifetime(),
                }} />
        </runtime.Wrapper>;
        const screen = await renderScreen(page('shop/suppliers/prices.xlsx'));
        const viewers = () => screen.tree.findAllByType(PluginSurfacePlacementHost).map(host => host.props.placement.id);
        await vi.waitFor(() => expect(viewers()).toEqual([placementId]));

        // The address is read again (same file): the viewer stays. Another file never inherits it.
        await act(async () => { screen.tree.update(page('shop/suppliers/prices.xlsx')); });
        expect(viewers()).toEqual([placementId]);
        await act(async () => { screen.tree.update(page('README.md')); });
        expect(viewers()).toEqual([]);
        expect(openAddress).not.toHaveBeenCalled();
    });
});
