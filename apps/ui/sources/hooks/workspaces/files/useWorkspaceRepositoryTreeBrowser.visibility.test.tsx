import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderScreen } from '@/dev/testkit';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { addFolderListingHomeForTests, type FolderListingForTests, type FolderListingRequestForTests } from '@/dev/testkit/harness/folderListingHome';
import { useWorkspaceRepositoryTreeBrowser } from './useWorkspaceRepositoryTreeBrowser';
import { useRepositoryTreeBrowserState } from './repositoryTreeBrowserState';

const directoryRpc = vi.hoisted(() => vi.fn<(machineId: string, request: FolderListingRequestForTests,
    options: Readonly<{ serverId?: string | null }>) => Promise<FolderListingForTests>>());
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
// Collect the real Action graph once, outside the timed cases.
await import('@/sync/ops/actions/defaultActionExecutor');

const scope = { serverId: 'srv_visibility_home', machineId: 'm1', rootPath: '/visibility-live' };

describe('Project workspace tree', () => {
    beforeEach(async () => {
        await homes.reset();
        directoryRpc.mockReset();
        // Only the Home's HTTP and the daemon's listing are the test's; the Action, facade, parser, cache and lazy tree stay real.
        await addFolderListingHomeForTests(homes, { serverIdentityId: scope.serverId, machineIds: [scope.machineId],
            list: ({ machineId, payload, serverId }) => directoryRpc(machineId, payload, { serverId }) });
    });
    it('shares visibility and reveal state between hosts of one qualified workspace', async () => {
        let first: ReturnType<typeof useRepositoryTreeBrowserState> | undefined;
        let second: ReturnType<typeof useRepositoryTreeBrowserState> | undefined;
        function Test() {
            first = useRepositoryTreeBrowserState('home-a:machine:/shared-browser');
            second = useRepositoryTreeBrowserState('home-a:machine:/shared-browser');
            return null;
        }
        await renderScreen(<Test />);
        await act(async () => { first?.setVisibilityMode('all'); first?.revealPath('hidden/file', { focus: true }); });
        expect(second?.visibilityMode).toBe('all');
        expect(second?.revealedPaths).toEqual(['hidden/file']);
        expect(second?.latestRequest?.path).toBe('hidden/file');
    });
    it('browses the exact requested folder without guessing entry kinds from extensions', async () => {
        directoryRpc.mockImplementation(async (_machine, request, options) => {
            expect(options?.serverId).toBe(scope.serverId);
            return { success: true, truncated: false, gitIgnoreAvailable: true,
                entries: request.path === `${scope.rootPath}/nested` ? [
                    { name: 'folder.ts', type: 'directory' },
                    { name: 'LICENSE', type: 'file' },
                    { name: 'ignored.log', type: 'file', gitIgnored: true },
                ] : [] };
        });
        let api: ReturnType<typeof useWorkspaceRepositoryTreeBrowser> | undefined;
        function Test() {
            const input = { scope, enabled: true, rootDirectoryPath: 'nested', visibilityMode: 'project' as const };
            api = useWorkspaceRepositoryTreeBrowser(input);
            return null;
        }
        await renderScreen(<Test />);
        await waitForHomeGovernance(() => expect(api?.nodes.map(node => [node.path, node.type])).toEqual([
            ['nested/folder.ts', 'directory'], ['nested/LICENSE', 'file'],
        ]));
        expect(api?.nodes.find(node => node.type === 'file')?.parentDirectoryPath).toBe('nested');
    });
    it('switches Project/All files locally and preserves revealed ignored targets', async () => {
        directoryRpc.mockImplementation(async (_machine, request) => ({
            success: true,
            truncated: false,
            gitIgnoreAvailable: true,
            entries: request.path !== '/visibility-live' ? [] : [
                { name: 'ignored.log', type: 'file', gitIgnored: true },
                { name: '.env.example', type: 'file', gitIgnored: false },
            ],
        }));
        let api: ReturnType<typeof useWorkspaceRepositoryTreeBrowser> | undefined;
        function Test({ mode, preservedPaths = [] }: { mode: 'project' | 'all'; preservedPaths?: string[] }) {
            api = useWorkspaceRepositoryTreeBrowser({ scope, enabled: true, visibilityMode: mode, preservedPaths });
            return null;
        }
        const screen = await renderScreen(<Test mode="project" />);
        await waitForHomeGovernance(() => expect(api?.nodes.map(n => n.path)).toEqual(['.env.example']));
        expect(api?.gitIgnoreAvailable).toBe(true);
        directoryRpc.mockClear();
        await act(async () => { screen.update(<Test mode="all" />); });
        expect(api?.nodes.map(n => n.path)).toEqual(['.env.example', 'ignored.log']);
        await act(async () => { screen.update(<Test mode="project" preservedPaths={['ignored.log']} />); });
        expect(api?.nodes.map(n => n.path)).toEqual(['.env.example', 'ignored.log']);
        expect(directoryRpc).not.toHaveBeenCalled();
    });
    it('refreshes Project visibility when the directory entries only change classification', async () => {
        const refreshScope = { ...scope, rootPath: '/ignore-refresh' };
        let gitIgnored = false;
        directoryRpc.mockImplementation(async () => ({ success: true, truncated: false, gitIgnoreAvailable: true,
            entries: [{ name: 'tracked.txt', type: 'file' }, { name: 'generated.log', type: 'file', gitIgnored }] }));
        let api: ReturnType<typeof useWorkspaceRepositoryTreeBrowser> | undefined;
        function Test() {
            api = useWorkspaceRepositoryTreeBrowser({ scope: refreshScope, enabled: true, visibilityMode: 'project' });
            return null;
        }
        const screen = await renderScreen(<Test />);
        try {
            await waitForHomeGovernance(() => expect(api?.nodes.map(node => node.path)).toEqual(['generated.log', 'tracked.txt']));
            gitIgnored = true;
            await act(async () => { await api?.retryRoot(); });
            expect(api?.nodes.map(node => node.path)).toEqual(['tracked.txt']);
        } finally { await screen.unmount(); }
    });

    it('keeps one row list when an opened file is revealed but the visible rows do not change', async () => {
        const revealScope = { ...scope, rootPath: '/reveal-identity' };
        directoryRpc.mockImplementation(async (_machine, request) => ({ success: true, truncated: false, gitIgnoreAvailable: true,
            entries: request.path !== revealScope.rootPath ? [] : [
                { name: 'ignored.log', type: 'file', gitIgnored: true },
                { name: 'a.ts', type: 'file', gitIgnored: false },
                { name: 'b.ts', type: 'file', gitIgnored: false },
            ] }));
        let api: ReturnType<typeof useWorkspaceRepositoryTreeBrowser> | undefined;
        function Test({ preservedPaths }: { preservedPaths: string[] }) {
            api = useWorkspaceRepositoryTreeBrowser({ scope: revealScope, enabled: true, visibilityMode: 'project', preservedPaths });
            return null;
        }
        const screen = await renderScreen(<Test preservedPaths={[]} />);
        await waitForHomeGovernance(() => expect(api?.nodes.map(node => node.path)).toEqual(['a.ts', 'b.ts']));
        const before = api?.nodes;
        // Opening a visible file reveals it (a new preserved-path list); the virtualized list keys its rows on this array.
        await act(async () => { screen.update(<Test preservedPaths={['a.ts']} />); });
        await act(async () => { screen.update(<Test preservedPaths={['a.ts', 'b.ts']} />); });
        expect(api?.nodes).toBe(before);
    });
    it('keeps classified rows through an offline transition and warm reopen', async () => {
        const offlineScope = { ...scope, rootPath: '/last-known-browser' };
        directoryRpc.mockResolvedValue({ success: true,
            truncated: false, gitIgnoreAvailable: true, entries: [
                { name: 'LICENSE', type: 'file', gitIgnored: false },
                { name: 'noise.log', type: 'file', gitIgnored: true },
            ] });
        let api: ReturnType<typeof useWorkspaceRepositoryTreeBrowser> | undefined;
        function Test({ enabled }: { enabled: boolean }) { api = useWorkspaceRepositoryTreeBrowser({ scope: offlineScope, enabled, visibilityMode: 'project' }); return null; }
        const screen = await renderScreen(<Test enabled />);
        await waitForHomeGovernance(() => expect(api?.nodes.map(node => node.path)).toEqual(['LICENSE']));
        directoryRpc.mockClear();
        await act(async () => screen.update(<Test enabled={false} />));
        expect(api?.nodes.map(node => node.path)).toEqual(['LICENSE']);
        await screen.unmount();
        await renderScreen(<Test enabled={false} />);
        expect(api?.nodes.map(node => node.path)).toEqual(['LICENSE']);
        expect(api?.gitIgnoreAvailable).toBe(true);
        expect(directoryRpc).not.toHaveBeenCalled();
    });
});
