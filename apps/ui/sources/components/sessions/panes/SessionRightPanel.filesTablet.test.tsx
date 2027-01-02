import * as React from 'react';
import { act } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';

import { standardCleanup } from '@/dev/testkit';
import type { AppPaneScopeApi } from '@/components/appShell/panes/hooks/useAppPaneScope';
import {
    createSessionFilesViewFixture,
    fileViewSnapshot,
    installSessionFilesViewBoundaries,
    prepareSessionFilesViewTestkit,
} from '../files/views/sessionFilesViewTestkit';

installSessionFilesViewBoundaries({
    platformOS: 'android',
    reactNativeOverrides: { useWindowDimensions: () => ({ width: 1280, height: 800, scale: 2, fontScale: 1 }) },
});
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));

let routeParams: Record<string, string> = { id: 's1' };
vi.doMock('expo-router', async () => {
    const { createExpoRouterMock } = await import('@/dev/testkit/mocks/router');
    return createExpoRouterMock({ pathname: '/session/s1', params: () => routeParams, segments: ['(app)', 'session', '[id]'] }).module;
});

const { Modal } = await import('@/modal');
const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { WorkspaceAppShellProvider } = await import('@/components/appShell/workspace/WorkspaceAppShellProvider');
const { DestinationInstanceHost } = await import('@/components/appShell/workspace/DestinationInstanceHost');
const { useOptionalWorkspaceNavigation, useWorkspaceFileNavigationCapabilities } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
const { useOptionalAppPaneScopeLayout } = await import('@/components/appShell/panes/hooks/useAppPaneScopeLayout');
const { useDeviceType } = await import('@/utils/platform/responsive');
const { SessionRightSidebarProvider } = await import('./SessionRightPanel');
const { useRegisterSessionPaneDriver } = await import('./useRegisterSessionPaneDriver');
const { SessionPaneUrlSyncHost } = await import('../shell/view/SessionPaneUrlSyncHost');
await prepareSessionFilesViewTestkit();

it.each([
    { title: 'opens and refocuses files in the docked details pane', workspaceAvailable: true },
    { title: 'shows the existing unavailable notice when file navigation is refused', workspaceAvailable: false },
])('Android tablet Session Files $title', async ({ workspaceAvailable }) => {
    vi.mocked(Modal.alertAsync).mockClear();
    const rootPath = '/tablet-files';
    const files = ['test-letter.docx', 'test-slides.pptx'];
    const fixture = await createSessionFilesViewFixture({ rootPath, rpc: request => {
        if (request.method === RPC_METHODS.LIST_DIRECTORY) {
            return { success: true, truncated: false, entries: files.map(name => ({ name, type: 'file' })) };
        }
        if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) {
            return { success: true, snapshot: fileViewSnapshot({ rootPath, isRepo: false }) };
        }
        return { success: false, errorCode: 'FEATURE_UNSUPPORTED' };
    } });
    try {
        fixture.storage.getState().applyLocalSettings({ paneArrangement: 'editor', uiMultiPanePanelsEnabled: true }, { persist: false });
        routeParams = { id: fixture.session.id, serverId: fixture.scope.serverId };
        let pane!: AppPaneScopeApi;
        let canOpen: boolean;
        let activeTarget: Readonly<Record<string, string>>;
        function HostedSession() {
            const owner = useOptionalWorkspaceNavigation();
            if (!owner?.active) return null;
            const tab = owner.state.tabs[owner.state.groups[owner.state.focusedGroupId].activeTabId];
            activeTarget = tab.target.params;
            return <DestinationInstanceHost tabId={tab.id} ref={tab.target} pathname="/session/s1"
                focused visible navigation={owner.navigationForTab(tab.id)}><SessionPane /></DestinationInstanceHost>;
        }
        let docked: NonNullable<ReturnType<typeof useOptionalAppPaneScopeLayout>>['layout'] | undefined;
        function Chat() {
            docked = useOptionalAppPaneScopeLayout()?.layout;
            return <div data-testid="tablet-session-chat" />;
        }
        function SessionPane() {
            const scopeId = useRegisterSessionPaneDriver(fixture.session.id, fixture.scope.serverId);
            const deviceType = useDeviceType();
            canOpen = useWorkspaceFileNavigationCapabilities().canOpen;
            pane = useAppPaneScope(scopeId);
            return <>
                <SessionPaneUrlSyncHost paneScopeId={scopeId} multiPaneEnabled sessionsRightPaneDefaultOpen={false}
                    deviceType={deviceType} surfaceVisible paneUrlSyncRouteActive paneEffectsEnabled />
                <AppPaneScopeHost scopeId={scopeId} arrangement="honour"
                    main={<Chat />}
                    wrapScopeContent={content => (
                        <SessionRightSidebarProvider scopeId={scopeId} sessionId={fixture.session.id}>{content}</SessionRightSidebarProvider>
                    )} />
            </>;
        }
        const screen = await fixture.render(workspaceAvailable
            ? <WorkspaceAppShellProvider><HostedSession /></WorkspaceAppShellProvider>
            : <SessionPane />);
        await vi.waitFor(() => expect(screen.findByTestId('tablet-session-chat')).toBeTruthy());
        expect(canOpen!).toBe(workspaceAvailable);
        await act(async () => { pane.openRight({ tabId: 'files' }); });
        expect(docked?.right).toBe('docked');
        const tapRow = async (path: string) => {
            const row = `repository-tree-row-${path}`;
            await vi.waitFor(() => expect(screen.findByTestId(row)).toBeTruthy());
            await screen.pressByTestIdAsync(row);
        };

        if (!workspaceAvailable) {
            await tapRow(files[0]!);
            await vi.waitFor(() => expect(Modal.alertAsync).toHaveBeenCalledWith(
                'common.error', 'pluginSurfaces.state.namedUnavailable',
            ));
            expect(pane.scopeState?.details.isOpen).toBe(false);
            return;
        }

        const pressFile = async (path: string) => {
            await tapRow(path);
            await vi.waitFor(() => expect(activeTarget).toMatchObject({ details: 'file', path }));
            await vi.waitFor(() => expect(pane.scopeState?.details.activeTabKey).toBe(`file:${path}`));
        };

        await pressFile(files[0]!);
        expect(pane.scopeState?.details.isOpen).toBe(true);
        expect(docked?.details).toBe('docked');
        await act(async () => { pane.pinDetailsTab('file:test-letter.docx'); });
        await pressFile(files[1]!);
        await pressFile(files[0]!);
        expect(pane.scopeState?.details.tabs.map(tab => tab.key)).toEqual(['file:test-letter.docx', 'file:test-slides.pptx']);
    } finally {
        await standardCleanup();
        await fixture.dispose();
    }
});
