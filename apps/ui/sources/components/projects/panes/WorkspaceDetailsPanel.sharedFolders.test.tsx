import * as React from 'react';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { installRealActionExecutorModuleLoader } from '@/dev/testkit/harness/actionHomesHttpHarness';
import { installSessionDetailsPanelNonRnModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelNonRnModuleMocks';
import { installSessionPaneRuntimeTestHarness } from '@/components/sessions/panes/sessionPaneRuntimeTestHarness';

installSessionDetailsPanelNonRnModuleMocks();
vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
// The third-party virtualized renderer is a platform boundary; Project rows and Actions stay real.
vi.mock('@legendapp/list/react-native', async () =>
    (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
vi.mock('@/modal', async () =>
    (await import('@/dev/testkit/mocks/modal')).createModalModuleMock({ renderCustomModals: true }).module);

const folderReads: URL[] = [];
const grantReads: string[] = [];
function projectFolder(projectKey: string | null) {
    const otherProject = projectKey === 'other-project';
    return { id: otherProject ? 'planning-notes' : 'release-notes', name: otherProject ? 'Planning notes' : 'Release notes',
        parentId: null, projectKey, ownerAccountId: 'account-a', access: 'view' };
}
const runtime = installSessionPaneRuntimeTestHarness({ request: async (url) => {
    const address = new URL(String(url));
    const grantFolder = [projectFolder('canonical-project'), projectFolder('other-project')]
        .find(folder => address.pathname === `/v1/artifact-folders/${folder.id}/access/grants`);
    if (grantFolder) {
        grantReads.push(grantFolder.id);
        return Response.json({ folder: grantFolder, grants: [] });
    }
    if (address.pathname !== '/v1/artifact-folders') return null;
    folderReads.push(address);
    return Response.json({ folders: [{ ...projectFolder(address.searchParams.get('projectKey')),
        summary: { itemCount: 7, audience: [{ principal: { kind: 'account', accountId: 'bob' },
            display: { name: 'Bob Rivera' } }, { principal: { kind: 'team', teamId: 'design-team' },
            display: { name: 'Design team' } }] } }] });
} });
const { WorkspaceDetailsPanel } = await import('./WorkspaceDetailsPanel');
const { createProjectInfoDetailsTab } = await import('../detail/projectDetailsTabBuilders');
const { t } = await import('@/text');
const { Modal, ModalProvider } = await import('@/modal');
const disposeActionLoader = await installRealActionExecutorModuleLoader();
afterAll(disposeActionLoader);

describe('Project shared folder summary', () => {
    it('shows the Project folder item count and acknowledged audience only when Project info opens', async () => {
        folderReads.length = 0;
        const workspaceRef = { id: 'checkout-id', serverId: runtime.serverId, machineId: 'm1',
            rootPath: '/repo', projectKey: 'canonical-project', createdAtMs: 1 };
        const screen = await renderScreen(<runtime.Wrapper>
            <WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId="session:s1" destinationTab={null} />
        </runtime.Wrapper>);
        expect(folderReads).toHaveLength(0);
        await screen.update(<runtime.Wrapper>
            <WorkspaceDetailsPanel workspaceRef={workspaceRef} scopeId="session:s1"
                destinationTab={{ ...createProjectInfoDetailsTab(), isPinned: true, isPreview: false }} />
        </runtime.Wrapper>);
        // The existing Project facts are the control: this is its actual info surface.
        expect(screen.getTextContent()).toContain('/repo');
        expect(screen.findByTestId('project-shared-folders')).not.toBeNull();
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Release notes'));
        expect(screen.getTextContent()).toContain(t('promptLibrary.folderUsageCount', { count: 7 }));
        expect(screen.getTextContent()).toContain('Bob Rivera');
        expect(screen.getTextContent()).toContain('Design team');
        expect(folderReads).toHaveLength(1);
        expect(folderReads[0]?.searchParams.get('projectKey')).toBe('canonical-project');
        expect(folderReads[0]?.searchParams.get('includeSummary')).toBe('1');
        await screen.update(<runtime.Wrapper>
            <WorkspaceDetailsPanel workspaceRef={{ ...workspaceRef, id: 'other-checkout', projectKey: 'other-project' }}
                scopeId="session:s1" destinationTab={{ ...createProjectInfoDetailsTab(), isPinned: true, isPreview: false }} />
        </runtime.Wrapper>);
        expect(screen.getTextContent()).not.toContain('Release notes');
        await vi.waitFor(() => expect(screen.getTextContent()).toContain('Planning notes'));
        expect(folderReads).toHaveLength(2);
        expect(folderReads[1]?.searchParams.get('projectKey')).toBe('other-project');
    });

    it('offers no Add computer for a folder on a server, which cannot be linked to another computer', async () => {
        const checkout = { id: 'checkout-id', serverId: runtime.serverId, rootPath: '/repo', projectKey: 'canonical-project', createdAtMs: 1 };
        const destinationTab = { ...createProjectInfoDetailsTab(), isPinned: true, isPreview: false };
        const screen = await renderScreen(<runtime.Wrapper>
            <WorkspaceDetailsPanel workspaceRef={{ ...checkout, machineId: 'm1' }} scopeId="session:s1" destinationTab={destinationTab} />
        </runtime.Wrapper>);
        expect(screen.findByTestId('workspace-sync-add-machine')).not.toBeNull();
        await screen.update(<runtime.Wrapper>
            <WorkspaceDetailsPanel workspaceRef={{ ...checkout, v: 2, kind: 'managed', managedId: 'guest',
                controller: { machineId: 'm1', installationId: 'installation' } }} scopeId="session:s1" destinationTab={destinationTab} />
        </runtime.Wrapper>);
        expect(screen.findByTestId('workspace-sync-none')).not.toBeNull();
        expect(screen.findByTestId('workspace-sync-add-machine')).toBeNull();
    });

    it('opens the pressed folder on Home from either Project', async () => {
        grantReads.length = 0;
        const destinationTab = { ...createProjectInfoDetailsTab(), isPinned: true, isPreview: false };
        const mount = (projectKey: string) => <runtime.Wrapper>
            <WorkspaceDetailsPanel workspaceRef={{ id: projectKey, serverId: runtime.serverId, machineId: 'm1',
                rootPath: '/repo', projectKey, createdAtMs: 1 }} scopeId="session:s1" destinationTab={destinationTab} />
            <ModalProvider />
        </runtime.Wrapper>;
        const screen = await renderScreen(mount('canonical-project'));
        try {
            await vi.waitFor(() => expect(screen.findByTestId('project-shared-folder.release-notes')).not.toBeNull());
            await screen.pressByTestIdAsync('project-shared-folder.release-notes');
            await vi.waitFor(() => expect(grantReads).toEqual(['release-notes']));
            expect(screen.findByTestId('shared-folder-share')).not.toBeNull();
            Modal.hideAll();

            await screen.update(mount('other-project'));
            await vi.waitFor(() => expect(screen.findByTestId('project-shared-folder.planning-notes')).not.toBeNull());
            await screen.pressByTestIdAsync('project-shared-folder.planning-notes');
            await vi.waitFor(() => expect(grantReads).toEqual(['release-notes', 'planning-notes']));
            expect(screen.findByTestId('shared-folder-share')).not.toBeNull();
        } finally {
            Modal.hideAll();
            await screen.unmount();
        }
    });
});
