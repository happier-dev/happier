import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it } from 'vitest';
import { tryWriteServerEnabledBitInPlace } from '@happier-dev/protocol/features/serverEnabledBit';
import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { createRootLayoutFeaturesResponse } from '@/dev/testkit/fixtures/featureFixtures';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { installSessionDetailsPanelCommonModuleMocks } from './sessionDetailsPanelTestHelpers';
import { installSessionPaneRuntimeTestHarness } from './sessionPaneRuntimeTestHarness';
import type { RightSidebarRailAction } from '@/components/appShell/rightSidebar/RightSidebarActionRail';
import { createSessionPaneScopeId } from './sessionPaneScopeId';

installSessionDetailsPanelCommonModuleMocks();

let boardItems = ['note', 'chart'];
let layoutReads = 0;
const layoutAddress = { owner: 'host', namespace: 'surface', kind: 'layout.v1', localId: 'layout' } as const;
const runtime = installSessionPaneRuntimeTestHarness({
    scopeId: ({ sessionId, serverId }) => createSessionPaneScopeId(sessionId, serverId),
    features: () => {
        const features = createRootLayoutFeaturesResponse();
        if (!tryWriteServerEnabledBitInPlace(features, 'sessions.board', true)) throw new Error('Board feature fixture unavailable');
        return features;
    },
    request: async (url) => {
        const parsed = new URL(String(url));
        if (parsed.pathname === '/v2/sessions/s1/system-records/record' && parsed.searchParams.get('kind') === 'layout.v1') {
            layoutReads++;
            return Response.json({ record: { id: 'layout-row', address: layoutAddress,
                revision: `ssr1.AAAACHN5c3JlY18xAAAAA${layoutReads === 1 ? 'Q' : 'g'}`,
                content: { t: 'plain', v: { v: 1, tabs: [{ id: 'overview', title: 'Overview',
                    items: boardItems.map(itemId => ({ itemId, width: 'full' })) }] } },
                createdAt: '2026-09-05T00:00:00.000Z', updatedAt: '2026-09-05T00:00:00.000Z' } });
        }
        return null;
    },
});

// Collect the renderer graph before the timed Account harness setup.
const { SessionActionRail, SessionRightSidebarProvider } = await import('./SessionRightPanel');

it('mounts numeric Services and Board badge leaves without rereading or rebuilding positive rail placement', async () => {
    const { RightSidebarActionRail } = await import('@/components/appShell/rightSidebar/RightSidebarActionRail');
    const { TabBadge } = await import('@/components/ui/navigation/tabBadge/TabBadge');
    const { storage } = await import('@/sync/domains/state/storage');
    const { getSyncSingleton } = await import('@/sync/runtime/getSyncSingleton');
    const machine = createMachineFixture({ id: 'machine-a', storageMode: 'plain', daemonStateVersion: 1,
        daemonState: { status: 'running', pid: 17, contributionRegistryProjectionRevision: 0,
            localServices: { v: 1, state: 'ready', runningCount: 3 } } });
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: runtime.serverId,
        metadata: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: machine.id } })]);
    storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
    await publishMachineInventoryForTest({ serverId: runtime.serverId, accountId: 'account-a' }, [machine]);
    const screen = await renderScreen(<runtime.Wrapper>
        <SessionRightSidebarProvider sessionId="s1" scopeId={createSessionPaneScopeId('s1', runtime.serverId)}><SessionActionRail /></SessionRightSidebarProvider>
    </runtime.Wrapper>);
    try {
        const actions = (): readonly RightSidebarRailAction[] => screen.tree.findByType(RightSidebarActionRail).props.actions;
        await expect.poll(() => actions().filter(action => action.hasContent === true).map(action => action.id)).toEqual(
            expect.arrayContaining(['services', 'board']),
        );
        const badgeCount = (id: string) => {
            const badge = screen.findAllByType(TabBadge)
                .find(candidate => candidate.props.testID === `session-action-rail:${id}:badge`);
            return badge?.props.variant === 'count' ? badge.props.value : undefined;
        };
        expect(badgeCount('services')).toBe(3);
        await expect.poll(() => badgeCount('board')).toBe(2);
        expect(layoutReads).toBe(1);
        const placed = actions();
        boardItems = Array.from({ length: 9 }, (_, index) => `item-${index}`);
        await act(async () => {
            await getSyncSingleton().withSessionSystemRecordRuntime({ serverId: runtime.serverId, sessionId: 's1' },
                async current => current.repository.invalidate({ serverId: runtime.serverId, sessionId: 's1' }, [layoutAddress]));
        });
        await expect.poll(() => badgeCount('board')).toBe(9);
        expect(actions()).toBe(placed);
        await act(async () => storage.getState().applyMachines([{ ...machine, daemonStateVersion: 2,
            daemonState: { ...machine.daemonState, localServices: { v: 1, state: 'ready', runningCount: 5 } } }], false,
        { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' }));
        expect(badgeCount('services')).toBe(5);
        expect(actions()).toBe(placed);
        await act(async () => storage.getState().applyLocalSettings({ navigationSurfacePlacementsV1: {
            sessionRail: { orderedIds: [], placements: { services: 'overflow', board: 'overflow' } },
        } }, { persist: false }));
        expect(screen.findByTestId('session-action-rail:more')?.props.accessibilityLabel).toContain('9');
        expect(layoutReads).toBe(2); // One open read, then the changed layout above; rail placement spends nothing.
    } finally { await screen.unmount(); }
});

// Lab session-resources r3 `tab-live`: the Resources pane's band ends in its ⋯ and a Close that closes the pane, as Info's does.
it('closes the Resources pane from its own header', async () => {
    const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
    const { SessionRightPanel } = await import('./SessionRightPanel');
    const { RightSidebarPaneHeader } = await import('@/components/appShell/rightSidebar/RightSidebarPaneHeader');
    const { storage } = await import('@/sync/domains/state/storage');
    const machine = createMachineFixture({ id: 'machine-a', storageMode: 'plain', daemonStateVersion: 1,
        daemonState: { status: 'running', pid: 17, contributionRegistryProjectionRevision: 0 } });
    storage.getState().applySessions([createSessionFixture({ id: 's1', serverId: runtime.serverId,
        metadata: { path: '/repo', host: 'test', homeDir: '/home/test', machineId: machine.id } })]);
    storage.getState().applyMachines([machine], false, { sourceServerId: runtime.serverId, sourceAccountId: 'account-a' });
    await publishMachineInventoryForTest({ serverId: runtime.serverId, accountId: 'account-a' }, [machine]);
    storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
    const scopeId = createSessionPaneScopeId('s1', runtime.serverId);
    const wrap = (content: React.ReactElement) => <SessionRightSidebarProvider sessionId="s1" scopeId={scopeId}>
        <SessionRightPanel sessionId="s1" scopeId={scopeId} presentation="pane" />{content}
    </SessionRightSidebarProvider>;
    const screen = await renderScreen(<runtime.Wrapper><AppPaneScopeHost scopeId={scopeId} arrangement="honour"
        main={<div>Chat</div>} wrapScopeContent={wrap} /></runtime.Wrapper>);
    try {
        await act(async () => { runtime.pane.openRight({ tabId: 'resources' }); });
        const header = () => screen.findAllByType(RightSidebarPaneHeader)
            .find(candidate => candidate.props.testID === 'session-rightpanel-header');
        await expect.poll(() => header()?.props.activeTabId).toBe('resources');
        expect(header()?.props.onClose).toEqual(expect.any(Function));
        await act(async () => { header()!.props.onClose!(); });
        await expect.poll(() => runtime.pane.scopeState?.right.isOpen).toBe(false);
    } finally { await screen.unmount(); }
});
