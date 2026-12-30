import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderHook, renderScreen, standardCleanup } from '@/dev/testkit';
import { addFolderListingHomeForTests } from '@/dev/testkit/harness/folderListingHome';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { clearCachedWorkspaceRepositoryDirectoryEntries } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';

import { useWorkspaceRepositoryTreeBrowser } from './useWorkspaceRepositoryTreeBrowser';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const listDirectoryOnMachine = vi.fn<Parameters<typeof addFolderListingHomeForTests>[1]['list']>();

describe('useWorkspaceRepositoryTreeBrowser root listDirectory coalescing', () => {
    let serverId = '';

    beforeEach(async () => {
        await homes.reset();
        listDirectoryOnMachine.mockReset();
        serverId = await addFolderListingHomeForTests(homes, {
            serverIdentityId: 'srv_coalesce_tree',
            machineIds: ['coalesce-machine'],
            list: request => listDirectoryOnMachine(request),
        });
    });

    afterEach(async () => {
        await standardCleanup();
        await homes.reset();
    });

    it('shows cached rows while one shared reopen read refreshes the root and leaves expanded listings alone', async () => {
        const scope = { serverId, machineId: 'coalesce-machine', rootPath: '/coalesce-repo' };
        const workspaceCacheKey = buildWorkspaceCacheKey(scope);
        clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });

        const expandedPaths = ['src'];
        const onExpandedPathsChange = () => {};
        const open = () => renderHook(() => useWorkspaceRepositoryTreeBrowser({
            scope, enabled: true, expandedPaths, onExpandedPathsChange,
        }));
        const paths = (tree: Awaited<ReturnType<typeof open>>) => tree.getCurrent().nodes.map(node => node.path);
        const src = { name: 'src', type: 'directory' as const };
        const readme = { name: 'README.md', type: 'file' as const };
        let child = 'before.ts';
        listDirectoryOnMachine.mockImplementation(async ({ payload }) => ({
            success: true,
            truncated: false,
            entries: payload.path === scope.rootPath ? [src, readme] : [{ name: child, type: 'file' }],
        }));
        const first = await open();
        const cachedPaths = ['src', 'src/before.ts', 'README.md'];
        await vi.waitFor(() => expect(paths(first)).toEqual(cachedPaths));
        expect(listDirectoryOnMachine.mock.calls.map(([request]) => request.payload.path))
            .toEqual([scope.rootPath, `${scope.rootPath}/src`]);
        await first.unmount();

        child = 'after.ts';
        const reply = createDeferred<{
            success: true;
            truncated: false;
            entries: Array<{ name: string; type: 'file' | 'directory' }>;
        }>();
        listDirectoryOnMachine.mockClear();
        listDirectoryOnMachine.mockImplementationOnce(() => reply.promise);
        const reopened = await open();
        const beside = await open();
        expect(paths(reopened)).toEqual(cachedPaths);
        const cachedRootRow = reopened.getCurrent().nodes.find(node => node.path === 'README.md');
        expect(reopened.getCurrent().rootLoading).toBe(false);
        expect(beside.getCurrent().rootLoading).toBe(false);

        await act(async () => reply.resolve({
            success: true,
            truncated: false,
            entries: [src, readme, { name: 'CHANGELOG.md', type: 'file' }],
        }));
        const freshPaths = ['src', 'src/before.ts', 'CHANGELOG.md', 'README.md'];
        await vi.waitFor(() => {
            expect(paths(reopened)).toEqual(freshPaths);
            expect(paths(beside)).toEqual(freshPaths);
        });
        expect(reopened.getCurrent().nodes.find(node => node.path === 'README.md')).toBe(cachedRootRow);
        await reopened.rerender();
        // Reopening now checks disk once because it may have changed while closed. Cached expanded
        // folders and a simultaneous view still add no reads, and rerendering adds none.
        expect(listDirectoryOnMachine.mock.calls.map(([request]) => request.payload.path)).toEqual([scope.rootPath]);

        await beside.unmount();
        await reopened.unmount();
        clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });
    });

    it('quietly refreshes the same retained Code tree when the page reopens', async () => {
        const scope = { serverId, machineId: 'coalesce-machine', rootPath: '/retained-code' };
        let tree: ReturnType<typeof useWorkspaceRepositoryTreeBrowser>;
        function CodeTree() {
            tree = useWorkspaceRepositoryTreeBrowser({ scope, enabled: true });
            return null;
        }
        // Code stays mounted across Overview, with its effects paused by React Activity.
        const page = (visible: boolean) => <React.Activity mode={visible ? 'visible' : 'hidden'}><CodeTree /></React.Activity>;
        listDirectoryOnMachine.mockResolvedValue({
            success: true, truncated: false, entries: [{ name: 'before.txt', type: 'file' }],
        });
        const screen = await renderScreen(page(true));
        await vi.waitFor(() => expect(tree.nodes.map(row => row.path)).toEqual(['before.txt']));
        const cachedRow = tree!.nodes[0];
        await screen.update(page(false));

        const reply = createDeferred<{ success: true; truncated: false; entries: Array<{ name: string; type: 'file' }> }>();
        listDirectoryOnMachine.mockClear();
        listDirectoryOnMachine.mockReturnValue(reply.promise);
        await screen.update(page(true));
        await vi.waitFor(() => expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1));
        expect(tree!.nodes[0]).toBe(cachedRow);
        expect(tree!.rootLoading).toBe(false);

        await act(async () => reply.resolve({
            success: true, truncated: false, entries: [{ name: 'before.txt', type: 'file' }, { name: 'new.txt', type: 'file' }],
        }));
        await vi.waitFor(() => expect(tree.nodes.map(row => row.path)).toEqual(['before.txt', 'new.txt']));
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1);
    });

});
