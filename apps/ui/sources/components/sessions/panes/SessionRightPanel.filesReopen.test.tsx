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
import { createSessionPaneScopeId } from './sessionPaneScopeId';

installSessionFilesViewBoundaries({ platformOS: 'web' });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));

const { AppPaneScopeHost } = await import('@/components/appShell/panes/AppPaneScopeHost');
const { useAppPaneScope } = await import('@/components/appShell/panes/hooks/useAppPaneScope');
const { SessionRightSidebarProvider } = await import('./SessionRightPanel');
await prepareSessionFilesViewTestkit();

it('reads the retained Session Files root once when its sidebar reopens', async () => {
    const rootPath = '/session-files-reopen';
    let files = ['before.txt'];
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
        const scopeId = createSessionPaneScopeId(fixture.session.id, fixture.scope.serverId);
        let pane!: AppPaneScopeApi;
        function PaneControls() {
            pane = useAppPaneScope(scopeId);
            return null;
        }
        const screen = await fixture.render(<>
            <PaneControls />
            <AppPaneScopeHost scopeId={scopeId} arrangement="honour" main={<div>Chat</div>} wrapScopeContent={content => (
                <SessionRightSidebarProvider scopeId={scopeId} sessionId={fixture.session.id}>{content}</SessionRightSidebarProvider>
            )} />
        </>);
        const directoryReads = () => fixture.requests.filter(request => request.method === RPC_METHODS.LIST_DIRECTORY);
        await act(async () => { pane.openRight({ tabId: 'files' }); });
        await vi.waitFor(() => expect(screen.findByTestId('repository-tree-row-before.txt')).toBeTruthy());
        await act(async () => { pane.closeRight(); });
        const beforeReopen = directoryReads().length;
        files = ['before.txt', 'new.txt'];
        await act(async () => { pane.openRight({ tabId: 'files' }); });
        await vi.waitFor(() => expect(screen.findByTestId('repository-tree-row-new.txt')).toBeTruthy());
        expect(directoryReads()).toHaveLength(beforeReopen + 1);

        await act(async () => { pane.setRightTab('git'); });
        await act(async () => { pane.setRightTab('files'); });
        expect(screen.findByTestId('repository-tree-row-new.txt')).toBeTruthy();
        expect(directoryReads()).toHaveLength(beforeReopen + 1);
    } finally {
        await standardCleanup();
        await fixture.dispose();
    }
});
