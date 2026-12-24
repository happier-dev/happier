import * as React from 'react';
import { act } from 'react-test-renderer';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createReducer } from '@happier-dev/session-core/reducer';

import { createMachineFixture, createSessionFixture, renderScreen } from '@/dev/testkit';
import { installSessionDetailsPanelCommonModuleMocks } from '@/components/sessions/panes/sessionDetailsPanelTestHelpers';
import { addFolderListingHomeForTests } from '@/dev/testkit/harness/folderListingHome';
import { createHomeGovernanceHarness, installHomeGovernanceBoundaries, waitForHomeGovernance } from '@/dev/testkit/harness/homeGovernanceHarness';
import { installDisconnectedServerSocketBoundary } from '@/dev/testkit/harness/serverAccountConnectionHarness';
import { storage } from '@/sync/domains/state/storageStore';
import { publishMachineInventoryForTest } from '@/dev/testkit/harness/machinePresence';
import { toTestIdSafeValue } from '@/utils/ui/toTestIdSafeValue';

installSessionDetailsPanelCommonModuleMocks();
const homes = createHomeGovernanceHarness();
installHomeGovernanceBoundaries(homes);
installDisconnectedServerSocketBoundary();
const listDirectory = vi.fn<Parameters<typeof addFolderListingHomeForTests>[1]['list']>();
// Virtualization is a native boundary; tree, settlement and search owners stay real.
vi.mock('@legendapp/list/react-native', async () => (await import('@/dev/testkit/mocks/legendList')).createLegendListModuleMock({ renderItems: true }));
// Collect the real Action graph once, outside the timed case.
await import('@/sync/ops/actions/defaultActionExecutor');
const { WorkspaceRepositoryTreeBrowserView } = await import('./WorkspaceRepositoryTreeBrowserView');

describe('WorkspaceRepositoryTreeBrowserView live filtering', () => {
    let filterServerId = '';
    beforeEach(async () => {
        await homes.reset();
        filterServerId = await addFolderListingHomeForTests(homes, { serverIdentityId: 'srv_filter_home', machineIds: ['filter-machine'],
            list: request => listDirectory(request) });
    });
    it('reconciles an ignored cached child directory while inline results replace the rows', async () => {
        const scope = { serverId: 'srv_filter_home', machineId: 'filter-machine', rootPath: '/filter-repo' };
        const machine = createMachineFixture({ id: scope.machineId, activeAt: Date.now() });
        storage.setState({
            sessions: { s1: createSessionFixture({ id: 's1', serverId: scope.serverId,
                active: true, activeAt: Date.now(), thinking: true, thinkingAt: Date.now(), latestTurnStatus: 'in_progress',
                metadata: { path: scope.rootPath, machineId: scope.machineId, host: 'test' } }) },
            sessionMessages: { s1: { messageIdsOldestFirst: [], messagesById: {}, messagesMap: {},
                reducerState: createReducer(), messagesVersion: 1, isLoaded: true,
                latestThinkingMessageId: null, latestThinkingMessageActivityAtMs: null } },
            sessionListRowsByServerId: {}, sessionListIndexByServerId: {}, ordinarySessionListMembershipByServerId: {},
        });
        await publishMachineInventoryForTest({ serverId: filterServerId, accountId: 'folder-reader' }, [machine]);
        let children = ['before.txt'];
        listDirectory.mockImplementation(async ({ payload }) => ({ success: true, truncated: false, gitIgnoreAvailable: true,
            entries: payload.path === scope.rootPath
                ? [{ name: 'tmp', type: 'directory', gitIgnored: true }]
                : children.map(name => ({ name, type: 'file' as const, gitIgnored: true })) }));
        const expandedPaths = ['tmp'];
        const onExpandedPathsChange = () => {};
        const render = (query: string) => <WorkspaceRepositoryTreeBrowserView
            scope={scope} searchQuery={query} onSearchQueryChange={() => {}} onOpenFile={() => {}}
            scmSnapshot={null} expandedPaths={expandedPaths} onExpandedPathsChange={onExpandedPathsChange}
            transferEffectsEnabled={false}
        />;
        const screen = await renderScreen(render(''));
        // All files admits the ignored directory, so SCM signatures cannot repair it incidentally.
        const { useRepositoryTreeBrowserState } = await import('@/hooks/workspaces/files/repositoryTreeBrowserState');
        const { renderHook } = await import('@/dev/testkit');
        const { buildWorkspaceCacheKey } = await import('@/sync/domains/workspaces/workspaceScope');
        const state = await renderHook(() => useRepositoryTreeBrowserState(buildWorkspaceCacheKey(scope)));
        await act(async () => state.getCurrent().setVisibilityMode('all'));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(`repository-tree-row-${toTestIdSafeValue('tmp/before.txt')}`) !== null).toBe(true));
        await screen.update(render('needle'));
        await act(async () => {
            storage.getState().applyMessages('s1', [{
                id: 'filter-write', localId: null, createdAt: Date.now(), role: 'agent', isSidechain: false,
                content: [{ type: 'tool-call', id: 'filter-write-tool', name: 'Write', input: { file_path: `${scope.rootPath}/tmp/new.txt`, content: 'new' },
                    description: null, uuid: 'filter-write-uuid', parentUUID: null }],
            }]);
        });
        children = ['before.txt', 'new.txt'];
        await act(async () => {
            storage.getState().applyMessages('s1', [{
                id: 'filter-write-result', localId: null, createdAt: Date.now() + 1, role: 'agent', isSidechain: false,
                content: [{ type: 'tool-result', tool_use_id: 'filter-write-tool', content: 'settled', is_error: false,
                    uuid: 'filter-result-uuid', parentUUID: null }],
            }]);
        });
        await screen.update(render(''));
        await waitForHomeGovernance(() => expect(screen.findHostByTestId(`repository-tree-row-${toTestIdSafeValue('tmp/new.txt')}`) !== null).toBe(true));
    });
});
