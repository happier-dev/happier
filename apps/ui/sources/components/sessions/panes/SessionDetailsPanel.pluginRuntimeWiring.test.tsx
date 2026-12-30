import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { createHydratedPlainMachineFixture } from '@/dev/testkit/fixtures/machineFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { storage } from '@/sync/domains/state/storageStore';
import { captureActiveServerAccountScopeLifetime } from '@/sync/domains/scope/activeServerAccountScope';
import { PluginProjectionV2Schema } from '@happier-dev/protocol/daemon/contributionRegistryProjection';
import { normalizePluginUiDestinationBindingV1 } from '@happier-dev/protocol/plugins/ui';
import { createPluginDeclarativeModelFixture } from '@/dev/testkit/fixtures/pluginDeclarativeModelFixture';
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
        const pluginId = 'com.external.prices';
        const occurrenceId = `${pluginId}#1`;
        const executionOrigin = { serverIdentityId: runtime.serverIdentityId,
            materializationRef: { machineId: 'm1', materializationId: `${pluginId}-installed`, pluginId } };
        const binding = normalizePluginUiDestinationBindingV1({ pluginId, destinationId: 'price-viewer',
            rendererId: 'price-renderer', container: 'detailsTab', target: { kind: 'session' }, instancePolicy: 'singleton' });
        if (!binding) throw new Error('The viewer fixture must have an admitted destination');
        const viewerId = `openableContentViewer:${pluginId}:prices`;
        const placementId = `surfacePlacement:${pluginId}:price-viewer`;
        // The daemon's answer is the boundary; matching, launching and mounting stay real.
        const projection = normalizePluginUiProjection(PluginProjectionV2Schema.parse({ v: 2, generation: 1,
            installedPackagesById: { [pluginId]: { id: pluginId, displayName: 'Prices', version: '1.0.0', enabled: true, occurrenceId,
                source: { kind: 'path', locator: `/plugins/${pluginId}` },
                sourceCustody: { kind: 'development', registeredRootId: `${pluginId}-root` }, declaresContributionPoints: false } },
            actionsById: {}, familiesById: { pluginUi: { family: 'pluginUi', entriesById: {
                [viewerId]: { id: viewerId, pluginId, occurrenceId, executionOrigin, contributionKind: 'openableContentViewer',
                    descriptorId: 'prices', identity: { pluginId, localId: 'prices' },
                    viewer: { contentClasses: ['binary'], relativePathPattern: 'shop/*/prices.xlsx' },
                    destination: { pluginId, localId: 'price-viewer' } },
                [placementId]: { id: placementId, pluginId, occurrenceId, executionOrigin, contributionKind: 'surfacePlacement',
                    descriptorId: 'price-viewer', binding, target: binding.target,
                    renderer: { kind: 'declarative', contributionId: 'price-renderer', model: createPluginDeclarativeModelFixture({
                        pluginId, localId: 'price-renderer', occurrenceId,
                        document: { version: 1, root: { kind: 'text', text: 'Prices viewer mounted' } } }) },
                    display: { developerFallback: 'Prices' }, availability: { state: 'available', reason: 'available', diagnostics: [] } },
            } } } }), 'web');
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
