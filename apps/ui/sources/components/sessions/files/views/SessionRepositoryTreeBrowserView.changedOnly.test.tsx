// @vitest-environment jsdom
import * as React from 'react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSessionListRenderableSessionFixture, flushHookEffects, standardCleanup } from '@/dev/testkit';
import { RPC_METHODS } from '@happier-dev/protocol/rpc';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';
import { createSessionFilesViewFixture, fileViewSnapshot, installSessionFilesViewBoundaries, prepareSessionFilesViewTestkit } from './sessionFilesViewTestkit';

installSessionFilesViewBoundaries({ platformOS: 'web', confirmResult: true });
vi.mock('@expo/vector-icons', async () => (await import('@/dev/testkit/mocks/icons')).createExpoVectorIconsMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock({ translate: (key, params) => params ? `${key}:${JSON.stringify(params)}` : key }));
vi.mock('@/hooks/ui/useWebFileDropZone', () => import('@/hooks/ui/useWebFileDropZone.web'));
vi.mock('@/utils/files/webDroppedEntries', () => import('@/utils/files/webDroppedEntries.web'));
vi.mock('@/sync/domains/state/browserRecordStorage', async () => (await import('@/dev/testkit/mocks/browserRecordStorage')).createBrowserRecordStorageModuleMock());
const { installWebLockManagerMock } = await import('@/auth/storage/tokenStorage.web.testHelpers');
const restoreLocks = installWebLockManagerMock().restore;
afterAll(() => restoreLocks());
const discardedPaths = vi.hoisted(() => [] as string[]);
vi.mock('@/scm/operations/applyFileDiscardAction', () => ({
    applyFileDiscardAction: async (input: { file: { fullPath: string } }) => { discardedPaths.push(input.file.fullPath); },
}));
await prepareSessionFilesViewTestkit();

const changedEntries = ['src/a.ts', 'src/b.ts', 'README.md', 'scratch/'].map(path => ({
    path, previousPath: null, kind: path.endsWith('/') ? 'untracked' as const : 'modified' as const,
    includeStatus: '', pendingStatus: '', hasIncludedDelta: false, hasPendingDelta: true,
    stats: { includedAdded: 0, includedRemoved: 0, pendingAdded: 1, pendingRemoved: 0, isBinary: false },
}));

describe('Session shared browser changed-only, header and View menu', () => {
    let fixture: Awaited<ReturnType<typeof createSessionFilesViewFixture>>;
    const secondary: Array<Awaited<ReturnType<typeof createSessionFilesViewFixture>>> = [];
    let fixtureIndex = 0;
    beforeEach(async () => {
        const rootPath = `/changed-browser-${++fixtureIndex}`;
        const snapshot = fileViewSnapshot({ rootPath, entries: changedEntries });
        fixture = await createSessionFilesViewFixture({ rootPath, rpc: request => request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT
            ? { success: true, snapshot } : request.method === RPC_METHODS.LIST_DIRECTORY
                ? { success: true, truncated: false, gitIgnoreAvailable: true, entries: [] } : { success: false, error: 'Unavailable boundary operation' } });
        fixture.setSnapshot(snapshot);
        fixture.storage.getState().setSessionRepositoryTreeExpandedPaths('s1', ['src']);
    });
    afterEach(async () => {
        standardCleanup();
        vi.unstubAllGlobals();
        for (const item of secondary.reverse()) await item.dispose();
        secondary.length = 0;
        await fixture.dispose();
    });

    async function render(serverId = fixture.scope.serverId) {
        const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
        const screen = await fixture.render(<SessionRepositoryTreeBrowserView sessionId="s1" serverId={serverId} onOpenFile={() => {}} />);
        await vi.waitFor(() => expect(screen.findByTestId('repository-tree-show-changed')).not.toBeNull());
        return screen;
    }
    const rowId = (path: string) => `repository-tree-row-${toTestIdSafeValue(path)}`;

    it('shows each listed name once without opening a non-file entry as a file', async () => {
        const nested = await createSessionFilesViewFixture({
            rootPath: '/files-with-links',
            serverUrl: 'https://files-with-links.test',
            rpc: request => request.method === RPC_METHODS.LIST_DIRECTORY
                ? { success: true, entries: [{ name: 'target.txt', type: 'file' }, { name: 'alias.txt', type: 'other' }] }
                : { success: false, error: 'Unavailable boundary operation' },
        });
        secondary.push(nested);
        const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
        const open = vi.fn();
        const screen = await nested.render(
            <SessionRepositoryTreeBrowserView sessionId="s1" serverId={nested.scope.serverId} onOpenFile={open} />,
        );

        await vi.waitFor(() => {
            expect(screen.findAllHostsByTestId(rowId('target.txt'))).toHaveLength(1);
            expect(screen.findAllHostsByTestId(rowId('alias.txt'))).toHaveLength(1);
        });
        expect(screen.findByTestId(`${rowId('alias.txt')}-drop-target`)).toBeTruthy();
        expect(screen.findByTestId(`repository-tree-row-menu-${toTestIdSafeValue('alias.txt')}`)).toBeNull();
        await screen.pressByTestIdAsync(rowId('target.txt'));
        expect(open).toHaveBeenCalledExactlyOnceWith('target.txt');
    });

    it('prunes the same tree in place under Changed and restores all files under All', async () => {
        const { WorkspaceRepositoryTreeList } = await import('@/components/projects/files/WorkspaceRepositoryTreeList');
        const screen = await render();
        const original = screen.findAllByType(WorkspaceRepositoryTreeList)[0];
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        expect(screen.findAllByType(WorkspaceRepositoryTreeList)[0]).toBe(original);
        for (const path of ['src/a.ts', 'src/b.ts', 'README.md']) expect(screen.findByTestId(rowId(path))).toBeTruthy();
        expect(screen.findByTestId(rowId('scratch/'))).toBeNull();
        // All | Changed is one segmented view switch (lab FB1); All restores every file in place.
        await screen.pressByTestIdAsync('repository-tree-show-all');
        expect(screen.findByTestId(rowId('src/a.ts'))).toBeNull();
    });

    it('discards the row\'s own file when the Session works in a subfolder with a file of the same name', async () => {
        const repoRoot = `/nested-${fixtureIndex}`;
        const nested = await createSessionFilesViewFixture({ rootPath: `${repoRoot}/packages/app`, serverUrl: 'https://nested-session-files.test',
            rpc: request => request.method === RPC_METHODS.LIST_DIRECTORY
                ? { success: true, truncated: false, gitIgnoreAvailable: true, entries: ['package.json', 'README.md'].map(name => ({ name, type: 'file' })) }
                : { success: false, error: 'Unavailable boundary operation' } });
        secondary.push(nested);
        nested.setSnapshot(fileViewSnapshot({ rootPath: repoRoot, entries: ['package.json', 'packages/app/package.json', 'README.md']
            .map(path => ({ ...changedEntries[0]!, path })) }));
        const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
        const { WorkspaceRepositoryTreeList } = await import('@/components/projects/files/WorkspaceRepositoryTreeList');
        const screen = await nested.render(<SessionRepositoryTreeBrowserView sessionId="s1" serverId={nested.scope.serverId} onOpenFile={() => {}} />);
        // A row builds its menu when it is opened; ask the list's own builder for the row that is shown.
        const discardOf = (path: string) => {
            expect(screen.findByTestId(rowId(path))).toBeTruthy();
            return screen.findAllByType(WorkspaceRepositoryTreeList)[0]!.props.renderRowActions({ type: 'file', path, name: path }, { open: true })
                .props.fileMenuContext?.changes?.discardAll;
        };
        await vi.waitFor(() => expect(screen.findByTestId(rowId('package.json'))).toBeTruthy());
        discardedPaths.length = 0;
        await discardOf('package.json')?.();
        expect(discardedPaths).toEqual(['packages/app/package.json']);
        // Only the root's README.md changed; the Session's own one has nothing to discard.
        expect(discardOf('README.md')).toBeUndefined();

        await screen.pressByTestIdAsync('repository-tree-show-changed');
        await discardOf('package.json')?.();
        await discardOf('packages/app/package.json')?.();
        expect(discardedPaths).toEqual(['packages/app/package.json', 'package.json', 'packages/app/package.json']);
    });

    async function renderNestedFiles(sessionFolder?: string, wrap?: (element: React.ReactElement) => React.ReactElement) {
        vi.stubGlobal('SharedWorker', class SharedWorker {});
        const repoRoot = `/workspace-${fixtureIndex}`;
        const rootPath = sessionFolder ?? `${repoRoot}/packages/app`;
        const snapshot = fileViewSnapshot({ rootPath: repoRoot, entries: [
            { ...changedEntries[0]!, path: 'package.json', kind: 'deleted' },
            { ...changedEntries[0]!, path: 'packages/app/package.json' },
            { ...changedEntries[0]!, path: 'packages/app/src/feature.ts', previousPath: 'packages/app/previous.log', kind: 'renamed' },
            { ...changedEntries[0]!, path: 'ignored.log' },
        ] });
        const nested = await createSessionFilesViewFixture({ rootPath, serverUrl: 'https://nested-tree.test', rpc: request => {
            if (request.method === RPC_METHODS.SCM_STATUS_SNAPSHOT) return { success: true, snapshot };
            if (request.method === RPC_METHODS.LIST_DIRECTORY) return { success: true, truncated: false, gitIgnoreAvailable: true,
                entries: [
                    { name: 'package.json', type: 'file' },
                    { name: 'src', type: 'directory', gitIgnored: true },
                    { name: 'previous.log', type: 'file', gitIgnored: true },
                    { name: 'ignored.log', type: 'file', gitIgnored: true },
                ] };
            if (request.method === RPC_METHODS.DAEMON_FILESYSTEM_DELETE || request.method === RPC_METHODS.DAEMON_FILESYSTEM_RENAME
                || request.method === RPC_METHODS.DAEMON_FILESYSTEM_CREATE_DIRECTORY) return { success: true };
            if (request.method === RPC_METHODS.STAT_FILE) return { success: true, exists: false };
            return undefined;
        } });
        secondary.push(nested);
        nested.setSnapshot(snapshot);
        const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
        const open = vi.fn();
        const pinned = vi.fn();
        const dropZone = document.createElement('div');
        const dropRows = new Map<string, HTMLElement>();
        const uploadInput = document.createElement('input');
        const element = <SessionRepositoryTreeBrowserView sessionId="s1" serverId={nested.scope.serverId} onOpenFile={open} onOpenFilePinned={pinned} />;
        const screen = await nested.render(
            wrap?.(element) ?? element,
            { createNodeMock: element => {
                if (element.props['data-testid'] === 'repository-tree-upload-input-files') return uploadInput;
                if (element.props.testID === 'repository-tree-drop-zone') return dropZone;
                const id = element.props.testID;
                if (typeof id !== 'string' || !id.endsWith('-drop-target')) return null;
                const row = document.createElement('div');
                dropZone.appendChild(row);
                dropRows.set(id, row);
                return row;
            } },
        );
        await vi.waitFor(() => expect(screen.findByTestId(rowId('package.json'))).toBeTruthy());
        return { nested, screen, repoRoot, rootPath, open, pinned, dropRows, uploadInput };
    }

    async function openRowMenu(screen: Awaited<ReturnType<typeof render>>, path: string) {
        const row = screen.findAll(node => node.props.testID === rowId(path) && typeof node.props.onContextMenu === 'function').at(-1);
        expect(row).toBeDefined();
        await React.act(async () => row!.props.onContextMenu({ preventDefault() {} }));
    }

    it.each([
        { menuItem: 'delete', method: RPC_METHODS.DAEMON_FILESYSTEM_DELETE, source: 'path' },
        { menuItem: 'rename', method: RPC_METHODS.DAEMON_FILESYSTEM_RENAME, source: 'from' },
    ])('addresses the nested file for $menuItem and omits the action on the repository root file', async ({ menuItem, method, source }) => {
        const { nested, screen, rootPath } = await renderNestedFiles();
        const { Modal } = await import('@/modal');
        if (menuItem === 'rename') vi.mocked(Modal.prompt).mockResolvedValueOnce('renamed.json');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        const menuId = `repository-tree-menuitem-${menuItem}`;

        await openRowMenu(screen, 'packages/app/package.json');
        await screen.pressByTestIdAsync(menuId);
        const requests = () => nested.requests.filter(request => request.method === method);
        await vi.waitFor(() => expect(requests()).toHaveLength(1));

        await openRowMenu(screen, 'package.json');
        const outOfScopeItem = screen.findByTestId(menuId);
        if (outOfScopeItem) {
            if (menuItem === 'rename') vi.mocked(Modal.prompt).mockResolvedValueOnce('other.json');
            await screen.pressByTestIdAsync(menuId);
            await vi.waitFor(() => expect(requests()).toHaveLength(2));
        }
        expect(requests()).toEqual([
            expect.objectContaining({ payload: expect.objectContaining({
                rootPath, [source]: `${rootPath}/package.json`,
                ...(menuItem === 'rename' ? { to: `${rootPath}/renamed.json` } : {}),
            }) }),
        ]);
        expect(outOfScopeItem).toBeNull();
        expect(screen.findByTestId('repository-tree-menuitem-copy-path')).toBeTruthy();
        expect(screen.findByTestId('repository-tree-menuitem-discard')).toBeTruthy();
    });

    it('opens, links to, and downloads the changed file from the Session folder', async () => {
        const { FilesystemBrowserRow } = await import('@/components/ui/filesystemBrowser/FilesystemBrowserRow');
        const { WorkspaceDestinationRow } = await import('@/components/appShell/workspace/WorkspaceDestinationRow');
        const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { nested, screen, repoRoot, rootPath, open, pinned } = await renderNestedFiles();
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        await screen.pressByTestIdAsync(rowId('packages/app/package.json'));
        expect(open).toHaveBeenLastCalledWith('package.json');
        open.mockClear();
        await screen.pressByTestIdAsync(rowId('package.json'));
        expect(open).not.toHaveBeenCalled();

        const rows = screen.findAllByType(FilesystemBrowserRow);
        const insideRow = rows.find(row => row.props.node.path === 'packages/app/package.json');
        await React.act(async () => insideRow!.props.onDoublePress());
        expect(pinned).toHaveBeenLastCalledWith('package.json');
        expect(rows.find(row => row.props.node.path === 'package.json')?.props.onDoublePress).toBeTypeOf('function');
        const destinations = screen.findAllByType(WorkspaceDestinationRow).filter(row => row.props.entityTitle === 'package.json');
        const outsideDestination = destinations.find(row => row.props.entityItem === null);
        const outsideHref = outsideDestination?.props.href;
        expect(outsideHref).toBeTruthy();
        expect(parseSessionPaneUrlState(Object.fromEntries(new URL(outsideHref, window.location.origin).searchParams))?.details)
            .toMatchObject({ kind: 'file', path: 'package.json', rootPath: repoRoot, view: 'changes', changes: { kind: 'workingTree' } });
        const nestedDestination = destinations.find(row => row.props.entityItem !== null);
        expect(nestedDestination?.props.entityItem).toMatchObject({ rootPath, path: `${rootPath}/package.json` });
        const href = nestedDestination?.props.href;
        expect(parseSessionPaneUrlState(Object.fromEntries(new URL(href, window.location.origin).searchParams))?.details)
            .toMatchObject({ kind: 'file', path: 'package.json' });

        await openRowMenu(screen, 'packages/app/package.json');
        await screen.pressByTestIdAsync('repository-tree-menuitem-download');
        await vi.waitFor(() => expect(nested.requests).toContainEqual(expect.objectContaining({
            method: 'daemon.filesystem.download',
            payload: expect.objectContaining({ rootPath, path: `${rootPath}/package.json` }),
        })));
    });

    it('opens the working-tree diff for the repository file outside the Session on press and double press', async () => {
        const { FilesystemBrowserRow } = await import('@/components/ui/filesystemBrowser/FilesystemBrowserRow');
        const { WorkspaceNavigationProvider } = await import('@/components/appShell/workspace/WorkspaceNavigationContext');
        const { createWorkspaceState, createWorkspaceEmptyTab } = await import('@/components/appShell/workspace/workspaceState');
        const { registerMountedWorkspaceAction } = await import('@/components/appShell/workspace/workspaceActionRuntime');
        const admitted = vi.fn(async () => ({ ok: true as const }));
        const unregister = registerMountedWorkspaceAction(admitted);
        const navigation = {
            active: true, state: createWorkspaceState(createWorkspaceEmptyTab('session')),
            canGoBack: false, canGoForward: false, openHref: () => false,
            activateTab: () => {}, closeTab: () => {}, closeTabs: () => {}, dispatch: () => {},
            navigationForTab: () => ({ push: () => {}, replace: () => {}, back: () => {} }),
            registerBackStep: () => () => {}, back: () => {}, forward: () => {},
        };
        try {
            const { nested, screen, repoRoot } = await renderNestedFiles(undefined, element =>
                <WorkspaceNavigationProvider value={navigation}>{element}</WorkspaceNavigationProvider>);
            await screen.pressByTestIdAsync('repository-tree-show-changed');
            const outside = screen.findAllByType(FilesystemBrowserRow).find(row => row.props.node.path === 'package.json');
            await screen.pressByTestIdAsync(rowId('package.json'));
            await React.act(async () => outside?.props.onDoublePress?.());
            for (const mode of ['preview', 'newTab']) {
                await vi.waitFor(() => expect(admitted).toHaveBeenCalledWith(expect.objectContaining({
                    actionId: 'workspace.tabs.open',
                    input: { file: { target: { kind: 'session', sessionId: 's1', serverId: nested.scope.serverId },
                        path: 'package.json', rootPath: repoRoot, view: 'changes', changesScope: { kind: 'workingTree' } }, mode },
                })));
            }
        } finally {
            unregister();
        }
    });

    it('copies a scoped path for the nested row and an absolute path for the outside row', async () => {
        const { screen, repoRoot, rootPath } = await renderNestedFiles();
        const writeText = vi.fn(async (_text: string) => {});
        const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        try {
            await screen.pressByTestIdAsync('repository-tree-show-changed');
            await openRowMenu(screen, 'packages/app/package.json');
            await screen.pressByTestIdAsync('repository-tree-menuitem-copy-path');
            await openRowMenu(screen, 'package.json');
            expect(screen.findByTestId('repository-tree-menuitem-download')).toBeNull();
            await screen.pressByTestIdAsync('repository-tree-menuitem-copy-path');
            await openRowMenu(screen, 'packages/app');
            await screen.pressByTestIdAsync('repository-tree-menuitem-copy-path');
            await vi.waitFor(() => expect(writeText.mock.calls).toEqual([['package.json'], [`${repoRoot}/package.json`], [rootPath]]));
        } finally {
            if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
            else Reflect.deleteProperty(navigator, 'clipboard');
        }
    });

    it('sends the repository absolute path and the linked Session root to the Machine', async () => {
        const { WorkspaceDestinationRow } = await import('@/components/appShell/workspace/WorkspaceDestinationRow');
        const { nested, screen, repoRoot, rootPath } = await renderNestedFiles('/linked-workspace');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        const path = `${repoRoot}/package.json`;
        expect(screen.findAllByType(WorkspaceDestinationRow).find(row => row.props.entityItem?.path === path)?.props.entityItem)
            .toMatchObject({ rootPath, path });
        await openRowMenu(screen, 'package.json');
        await screen.pressByTestIdAsync('repository-tree-menuitem-download');
        await vi.waitFor(() => expect(nested.requests).toContainEqual(expect.objectContaining({
            method: RPC_METHODS.DAEMON_FILESYSTEM_DOWNLOAD,
            payload: expect.objectContaining({ rootPath, path }),
        })));
        await openRowMenu(screen, 'package.json');
        await screen.pressByTestIdAsync('repository-tree-menuitem-delete');
        await vi.waitFor(() => expect(nested.requests).toContainEqual(expect.objectContaining({
            method: RPC_METHODS.DAEMON_FILESYSTEM_DELETE,
            payload: { rootPath, path: `${repoRoot}/package.json`, recursive: false },
        })));
    });

    it('copies the working-tree link for a changed file in a linked Session', async () => {
        const { parseSessionPaneUrlState } = await import('@/components/sessions/panes/url/sessionPaneUrlState');
        const { screen, repoRoot } = await renderNestedFiles('/linked-workspace');
        const writeText = vi.fn(async (_text: string) => {});
        const clipboard = Object.getOwnPropertyDescriptor(navigator, 'clipboard');
        Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
        try {
            await screen.pressByTestIdAsync('repository-tree-show-changed');
            await openRowMenu(screen, 'package.json');
            await screen.pressByTestIdAsync('repository-tree-menuitem-copyLink');
            await vi.waitFor(() => expect(writeText).toHaveBeenCalledOnce());
            const href = new URL(writeText.mock.calls[0]![0], window.location.origin);
            expect(parseSessionPaneUrlState(Object.fromEntries(href.searchParams))?.details)
                .toMatchObject({ kind: 'file', path: 'package.json', rootPath: repoRoot, view: 'changes' });
        } finally {
            if (clipboard) Object.defineProperty(navigator, 'clipboard', clipboard);
            else Reflect.deleteProperty(navigator, 'clipboard');
        }
    });

    it('renames a changed file by absolute path in a linked Session', async () => {
        const { nested, screen, repoRoot, rootPath } = await renderNestedFiles('/linked-workspace');
        const { Modal } = await import('@/modal');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        await openRowMenu(screen, 'packages/app/package.json');
        expect(screen.findByTestId('repository-tree-menuitem-rename')).toBeTruthy();
        vi.mocked(Modal.prompt).mockImplementationOnce(async (_title, _message, options) => options?.defaultValue?.replace('package.json', 'renamed.json') ?? null);
        await screen.pressByTestIdAsync('repository-tree-menuitem-rename');
        await vi.waitFor(() => expect(nested.requests).toContainEqual(expect.objectContaining({
            method: RPC_METHODS.DAEMON_FILESYSTEM_RENAME,
            payload: expect.objectContaining({ rootPath, from: `${repoRoot}/packages/app/package.json`, to: `${repoRoot}/packages/app/renamed.json` }),
        })));
    });

    it('publishes the Session folder from its absolute path', async () => {
        const { screen, rootPath } = await renderNestedFiles();
        const { Modal } = await import('@/modal');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        await openRowMenu(screen, 'packages/app');
        await screen.pressByTestIdAsync('repository-tree-menuitem-saveAsArtifact');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ source: expect.objectContaining({ sourceSessionId: 's1', filePath: rootPath }) }),
        })));
    });

    it('saves one file of the tree as an Artifact, with its Project, as the open file does', async () => {
        const { nested, screen, rootPath } = await renderNestedFiles();
        const { Modal } = await import('@/modal');
        const { applyProjectAccountRowsFixture } = await import('@/dev/testkit');
        const { WorkspaceRepositoryTreeList } = await import('@/components/projects/files/WorkspaceRepositoryTreeList');
        const node = { type: 'file', path: 'package.json', name: 'package.json' };
        const { workspaceScope } = screen.findAllByType(WorkspaceRepositoryTreeList)[0]!.props.renderRowActions(node, { open: true }).props.share;
        applyProjectAccountRowsFixture(nested.storage, { workspaceRefs: [{ id: 'checkout-a', serverId: workspaceScope.serverId,
            machineId: workspaceScope.machineId, rootPath, createdAtMs: 1, lastOpenedAtMs: 1 }] });
        await openRowMenu(screen, 'package.json');
        await screen.pressByTestIdAsync('repository-tree-menuitem-saveAsArtifact');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ source: expect.objectContaining({ sourceSessionId: 's1', filePath: 'package.json',
                sourceProject: expect.objectContaining({ id: 'checkout-a' }) }) }),
        })));
        // One file: nothing asks which page it opens with.
        expect(vi.mocked(Modal.show).mock.lastCall![0].props).not.toHaveProperty('source.entrypoint');
    });

    it.each([{ sessionFolder: undefined }, { sessionFolder: '/linked-workspace' }])('creates, saves, and uploads from the changed folder with Session alias $sessionFolder', async ({ sessionFolder }) => {
        const { nested, screen, repoRoot, rootPath, uploadInput } = await renderNestedFiles(sessionFolder);
        const source = sessionFolder ? `${repoRoot}/packages/app/src` : 'src';
        const destination = sessionFolder ? source : `${rootPath}/src`;
        const { Modal } = await import('@/modal');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        const folder = 'packages/app/src';
        await openRowMenu(screen, folder);
        vi.mocked(Modal.prompt).mockImplementationOnce(async (_title, _message, options) => `${options?.defaultValue ?? ''}assets`);
        await screen.pressByTestIdAsync('repository-tree-menuitem-new-folder');
        await vi.waitFor(() => expect(nested.requests).toContainEqual(expect.objectContaining({
            method: RPC_METHODS.DAEMON_FILESYSTEM_CREATE_DIRECTORY,
            payload: expect.objectContaining({ rootPath, path: `${destination}/assets` }),
        })));

        await openRowMenu(screen, folder);
        await screen.pressByTestIdAsync('repository-tree-menuitem-saveAsArtifact');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ source: expect.objectContaining({ sourceSessionId: 's1', filePath: source }) }),
        })));

        const picked = vi.fn();
        uploadInput.addEventListener('click', picked);
        await openRowMenu(screen, folder);
        await screen.pressByTestIdAsync('repository-tree-menuitem-upload');
        await vi.waitFor(() => expect(picked).toHaveBeenCalledOnce());
        const input = screen.findAllByProps({ 'data-testid': 'repository-tree-upload-input-files' })[0]!;
        await React.act(async () => input.props.onChange({ target: { files: [new File(['hello'], 'upload.txt')], value: '' } }));
        await vi.waitFor(() => expect(nested.requests).toContainEqual(expect.objectContaining({
            method: RPC_METHODS.STAT_FILE, payload: { rootPath, path: `${destination}/upload.txt` },
        })));
    });

    it('stages the exact Session folder for a composer mention', async () => {
        const { useEntityDragDropRuntime } = await import('@/components/ui/treeDragDrop/entityDragDropHooks');
        const { screen, rootPath } = await renderNestedFiles();
        const { Modal } = await import('@/modal');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        await openRowMenu(screen, 'packages/app');
        await screen.pressByTestIdAsync('repository-tree-menuitem-mentionInComposer');
        await vi.waitFor(() => expect(Modal.show).toHaveBeenLastCalledWith(expect.objectContaining({
            props: expect.objectContaining({ composerOnly: true, sourceLabel: rootPath }),
        })));
        const chooser = vi.mocked(Modal.show).mock.lastCall![0];
        const source = chooser.props as { sourceId: string; runtime: ReturnType<typeof useEntityDragDropRuntime> };
        await React.act(async () => {
            const carry = source.runtime.begin(source.sourceId, 'keyboard');
            try {
                expect(source.runtime.getSnapshot().item).toMatchObject({ entryKind: 'directory', path: rootPath, rootPath });
            } finally {
                carry?.cancel();
                chooser.onRequestClose?.();
            }
        });
    });

    it('accepts a drop on the nested changed row and never falls through from the outside row', async () => {
        const { nested, screen, rootPath, dropRows } = await renderNestedFiles();
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        const drop = async (path: string, fileName: string) => {
            const row = dropRows.get(`${rowId(path)}-drop-target`);
            expect(row).toBeDefined();
            const event = new MouseEvent('drop', { bubbles: true, cancelable: true });
            Object.defineProperty(event, 'dataTransfer', { value: { types: ['Files'], files: [new File(['hello'], fileName)] } });
            await React.act(async () => { row!.dispatchEvent(event); });
        };
        await drop('package.json', 'outside.txt');
        await flushHookEffects();
        await drop('packages/app/src', 'inside.txt');
        await vi.waitFor(() => expect(nested.requests.filter(request => request.method === RPC_METHODS.STAT_FILE)).toEqual([
            expect.objectContaining({ payload: { rootPath, path: `${rootPath}/src/inside.txt` } }),
        ]));
    });

    it('shows All file and folder marks and keeps ignored entries with changes inside the Session folder', async () => {
        const { screen } = await renderNestedFiles();
        expect(screen.findByTestId(`${rowId('package.json')}-change`)?.props.children).toBe('M');
        expect(screen.findByTestId(`${rowId('src')}-changes`)?.props.children).toBe('1');
        expect(screen.findByTestId(rowId('previous.log'))).toBeTruthy();
        expect(screen.findByTestId(rowId('ignored.log'))).toBeNull();
    });

    it('reads the working tree of the Home named by the route, not the active Home', async () => {
        const selectedHomeMachines = fixture.storage.getState().machineListByServerId[fixture.scope.serverId] ?? [];
        const other = await createSessionFilesViewFixture({ rootPath: fixture.scope.rootPath, serverUrl: 'https://other-session-files.test' });
        secondary.push(other);
        other.setSnapshot(fileViewSnapshot({ rootPath: fixture.scope.rootPath, entries: [{ ...changedEntries[0], path: 'other-home.ts' }] }));
        // Each fixture restores a cold Account, so the second restore retires
        // the first private Session. Publish both Homes' qualified facts through
        // the real listing/Machine owners before opening the inactive Home.
        fixture.storage.getState().applyServerScopedSessionListRows(fixture.scope.serverId, [createSessionListRenderableSessionFixture({
            ...fixture.session,
        })], { source: 'rowOnly', mode: 'replace' });
        fixture.storage.getState().applyMachines(selectedHomeMachines, true, {
            sourceServerId: fixture.scope.serverId, sourceAccountId: 'alice',
        });
        fixture.storage.getState().markMachineListSettled(fixture.scope.serverId);
        fixture.setSnapshot(fileViewSnapshot({ rootPath: fixture.scope.rootPath, entries: changedEntries }));
        fixture.storage.getState().setSessionRepositoryTreeExpandedPaths('s1', ['src']);
        const screen = await render(fixture.scope.serverId);
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        expect(screen.findByTestId(rowId('src/a.ts'))).toBeTruthy();
        expect(screen.findByTestId(rowId('other-home.ts'))).toBeNull();
    });

    it('publishes the create action and the project context line to the pane header, both stable', async () => {
        const { PaneHeaderSlotProvider, PaneHeaderSlotScope, usePublishedPaneHeaderContent } = await import('@/components/appShell/panes/paneHeaderSlot');
        const { SessionRepositoryTreeBrowserView } = await import('./SessionRepositoryTreeBrowserView');
        let content: ReturnType<typeof usePublishedPaneHeaderContent>;
        function Reader() { content = usePublishedPaneHeaderContent('files'); return null; }
        const body = <PaneHeaderSlotProvider><Reader /><PaneHeaderSlotScope slotKey="files">
            <SessionRepositoryTreeBrowserView sessionId="s1" serverId={fixture.scope.serverId} onOpenFile={() => {}} />
        </PaneHeaderSlotScope></PaneHeaderSlotProvider>;
        const screen = await fixture.render(body);
        const action = content!.action;
        const line = content!.line;
        expect(action).toBeTruthy();
        // The folder this Session works in, then how many files changed (the Git pane's vocabulary).
        expect(line?.segments[0]).toContain(`changed-browser-${fixtureIndex}`);
        expect(line?.segments.at(-1)).toBe('sessionGitPane.header.changed:{"count":"3"}');
        await screen.pressByTestIdAsync('repository-tree-show-changed');
        expect(content!.action).toBe(action);
        expect(content!.line).toBe(line);
    });

    it('collapses the Session-owned expansion and keeps Size/date and Refresh in the View menu', async () => {
        const screen = await render();
        await screen.pressByTestIdAsync('repository-tree-view');
        await vi.waitFor(() => {
            for (const id of ['repository-tree-toggle-details', 'repository-tree-collapse-all', 'repository-tree-refresh']) {
                expect(screen.findByTestId(id)).toBeTruthy();
            }
        });
        await screen.pressByTestIdAsync('repository-tree-collapse-all');
        await vi.waitFor(() => expect(fixture.storage.getState().getSessionRepositoryTreeExpandedPaths('s1')).toEqual([]));
    });
});
