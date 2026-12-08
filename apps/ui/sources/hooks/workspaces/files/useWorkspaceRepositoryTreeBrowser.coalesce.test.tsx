import { act } from 'react-test-renderer';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDeferred, renderHook, standardCleanup } from '@/dev/testkit';
import { answerExternalActionAccountForHome } from '@/dev/testkit/harness/externalActionAccountHttpBoundary';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries } from '@/dev/testkit/harness/homeGovernanceHarness';
import { clearCachedWorkspaceRepositoryDirectoryEntries } from '@/sync/domains/workspaces/files/workspaceRepositoryDirectory';
import { buildWorkspaceCacheKey } from '@/sync/domains/workspaces/workspaceScope';

import { useWorkspaceRepositoryTreeBrowser } from './useWorkspaceRepositoryTreeBrowser';

const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
const listDirectoryOnMachine = vi.fn();

describe('useWorkspaceRepositoryTreeBrowser root listDirectory coalescing (A4)', () => {
    let serverId = '';

    beforeEach(async () => {
        await homes.reset();
        listDirectoryOnMachine.mockReset();
        serverId = await homes.addHome({
            name: 'Coalesce Home',
            serverUrl: 'https://coalesce-tree.test',
            serverIdentityId: 'srv_coalesce_tree',
            accountId: 'coalesce-account',
            currentAccount: true,
        });
        await answerExternalActionAccountForHome(homes, serverId, {
            actionId: 'daemon.filesystem.listDirectory',
            machineId: 'coalesce-machine',
            tokenEpoch: 0,
            execute: (input) => listDirectoryOnMachine(input),
        });
    });

    afterEach(async () => {
        await standardCleanup();
        await homes.reset();
    });

    it('coalesces concurrent mounts and reuses cached root across Overview -> Code while honoring explicit invalidation', async () => {
        const scope = { serverId, machineId: 'coalesce-machine', rootPath: '/coalesce-repo' };
        const workspaceCacheKey = buildWorkspaceCacheKey(scope);
        clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });

        const firstReply = createDeferred<{
            success: true;
            truncated: false;
            entries: Array<{ name: string; type: 'file' | 'directory' }>;
        }>();
        listDirectoryOnMachine.mockImplementationOnce(() => firstReply.promise);

        // Concurrent mounts (e.g. Overview Code widget + Files pane) share ONE in-flight listDirectory RPC.
        const first = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        const second = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        await vi.waitFor(() => expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1));

        await act(async () => {
            firstReply.resolve({
                success: true,
                truncated: false,
                entries: [{ name: 'README.md', type: 'file' }],
            });
        });
        await vi.waitFor(() => {
            expect(first.getCurrent().nodes.map(node => node.path)).toEqual(['README.md']);
            expect(second.getCurrent().nodes.map(node => node.path)).toEqual(['README.md']);
        });
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1);

        // Sequential mount (e.g. switching to Code tab) reuses the cached root listing with 0 extra RPCs.
        const codeTab = await renderHook(() => useWorkspaceRepositoryTreeBrowser({ scope, enabled: true }));
        await new Promise(resolve => setTimeout(resolve, 10));
        expect(codeTab.getCurrent().nodes.map(node => node.path)).toEqual(['README.md']);
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(1);

        // Explicit cache invalidation (checkout change / Refresh / file write) triggers a fresh read.
        listDirectoryOnMachine.mockResolvedValueOnce({
            success: true,
            truncated: false,
            entries: [{ name: 'CHANGELOG.md', type: 'file' }],
        });
        await act(async () => {
            clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });
        });
        await vi.waitFor(() => expect(codeTab.getCurrent().nodes.map(node => node.path)).toEqual(['CHANGELOG.md']));
        expect(listDirectoryOnMachine).toHaveBeenCalledTimes(2);

        await codeTab.unmount();
        await second.unmount();
        await first.unmount();
        clearCachedWorkspaceRepositoryDirectoryEntries({ workspaceCacheKey });
    });
});
