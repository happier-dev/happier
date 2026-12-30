// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { standardCleanup } from '@/dev/testkit';
import { createRepositoryPickerInputHost } from '@/components/workspaces/files/repositoryTree/repositoryUploadBrowserTestFixture';
import { invokeRepositoryUploadPick } from '@/components/workspaces/files/repositoryTree/repositoryUploadActionRuntime';
import { createSessionFilesViewFixture, prepareSessionFilesViewTestkit } from './sessionFilesViewTestkit';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/sync/domains/state/browserRecordStorage', async () => (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: key => key }));
vi.mock('@/modal', async () => (await import('@/dev/testkit/mocks/modal')).createModalModuleMock().module);
vi.mock('@/components/ui/popover', async importOriginal => (await import('@/dev/testkit/mocks/popover')).createInlinePopoverModuleMock(importOriginal));
vi.mock('@/hooks/ui/useWebFileDropZone', () => import('@/hooks/ui/useWebFileDropZone.web'));
vi.mock('@/utils/files/webDroppedEntries', () => import('@/utils/files/webDroppedEntries.web'));

const { installWebLockManagerMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
const restoreLocks = installWebLockManagerMock().restore;
await prepareSessionFilesViewTestkit();
const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
afterAll(() => restoreLocks());

describe('Session shared browser DOM picker boundary', () => {
    let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
    let fixtureIndex = 0;
    beforeEach(async () => {
        vi.stubGlobal('SharedWorker', class SharedWorker {});
        const rootPath = `/folder-picker-${++fixtureIndex}`;
        fixture = await createSessionFilesViewFixture({ rootPath, rpc: request => {
            if (request.method === RPC_METHODS.LIST_DIRECTORY) return { success: true, entries: [], truncated: false };
            if (request.method === RPC_METHODS.STAT_FILE) return { success: true, exists: false };
            return { success: false, errorCode: 'FEATURE_UNSUPPORTED', error: 'Unavailable boundary operation' };
        } });
    });
    afterEach(async () => { standardCleanup(); await fixture.dispose(); vi.unstubAllGlobals(); });

    async function render() {
        const inputs: HTMLInputElement[] = [];
        let screen: Awaited<ReturnType<typeof fixture.render>> | undefined;
        const onOpenFile = () => {};
        const body = (searchQuery: string) => fixture.wrap(<SessionRepositoryTreeBrowserView sessionId="s1" serverId={fixture.scope.serverId} searchQuery={searchQuery} onOpenFile={onOpenFile} />);
        screen = await fixture.render(<SessionRepositoryTreeBrowserView sessionId="s1" serverId={fixture.scope.serverId} searchQuery="" onOpenFile={onOpenFile} />, {
            createNodeMock: element => {
                if (element.props.testID === 'repository-tree-drop-zone') return document.createElement('div');
                const testId = element.props['data-testid'];
                return createRepositoryPickerInputHost(element, inputs,
                    () => screen?.findAllByProps({ 'data-testid': testId })[0]?.props.onChange);
            },
        });
        return { screen, inputs, body };
    }

    it('acquires selected files only through the mounted qualified picker', async () => {
        const { screen, inputs } = await render();
        const input = inputs.find(candidate => !candidate.hasAttribute('webkitdirectory'));
        if (!input) throw new Error('Expected mounted file input');
        expect(await invokeRepositoryUploadPick({ scope: { serverId: fixture.scope.serverId, accountId: 'alice' },
            workspace: fixture.scope, kind: 'files', destinationDir: '' })).toEqual({ status: 'requested' });
        Object.defineProperty(input, 'files', { configurable: true, value: [new File(['source'], 'upload-source.txt')] });
        await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
        await vi.waitFor(() => expect(fixture.requests).toContainEqual(expect.objectContaining({
            targetId: fixture.scope.machineId, method: RPC_METHODS.STAT_FILE,
            // The filesystem Action carries its admitted root beside the path.
            payload: { path: `${fixture.scope.rootPath}/upload-source.txt`, rootPath: fixture.scope.rootPath },
        })));
        expect(screen.findAllByProps({ 'data-testid': 'repository-tree-upload-input-files' })).toHaveLength(1);
    });

    it('carries literal picked folder and file names into upload preflight', async () => {
        const { inputs } = await render();
        const input = inputs.find(candidate => candidate.hasAttribute('webkitdirectory'));
        if (!input) throw new Error('Expected mounted folder input');
        expect(await invokeRepositoryUploadPick({ scope: { serverId: fixture.scope.serverId, accountId: 'alice' },
            workspace: fixture.scope, kind: 'folder', destinationDir: '' })).toEqual({ status: 'requested' });
        const pickedPaths = ['picked/notes', 'picked/notes ', 'picked/ nested/entry '];
        const files = pickedPaths.map(path => {
            const file = new File(['picked'], path.slice(path.lastIndexOf('/') + 1));
            return Object.defineProperty(file, 'webkitRelativePath', { value: path });
        });
        Object.defineProperty(input, 'files', { configurable: true, value: files });
        await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
        await vi.waitFor(() => {
            const preflight = fixture.requests.filter(request => request.method === RPC_METHODS.STAT_FILE);
            expect(preflight.map(request => request.payload)).toEqual(expect.arrayContaining(pickedPaths.map(path => ({
                path: `${fixture.scope.rootPath}/${path}`, rootPath: fixture.scope.rootPath,
            }))));
        });
    });

    it('keeps directory-selection attributes on the same input across parent rerenders', async () => {
        const { screen, inputs, body } = await render();
        const input = inputs.find(candidate => candidate.hasAttribute('webkitdirectory'));
        if (!input) throw new Error('Expected mounted folder input');
        expect(input.hasAttribute('directory')).toBe(true);
        expect(input.multiple).toBe(true);
        await act(async () => screen.update(body('next')));
        expect(inputs.find(candidate => candidate.hasAttribute('webkitdirectory'))).toBe(input);
        expect(input.hasAttribute('webkitdirectory')).toBe(true);
        expect(input.hasAttribute('directory')).toBe(true);
        expect(input.multiple).toBe(true);
    });
});
