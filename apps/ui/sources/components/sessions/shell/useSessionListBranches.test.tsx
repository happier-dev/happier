import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { collapsedGroupsState } from '@/sync/domains/state/disclosureUiState';
import { storage } from '@/sync/domains/state/storageStore';

import { buildSessionFolderAssignmentKey } from '@/sync/domains/session/folders/assignmentKeys';
import { applySessionFolderTreeToSessionListIndex } from '@/sync/domains/session/folders/sessionListFolders';
import type { SessionFolderListItem } from '@/sync/domains/session/folders/types';
import { projectSessionsLibraryRows, useSessionsLibraryRows } from '../library/sessionsLibraryRows';

import { useSessionListBranches } from './useSessionListBranches';

vi.mock('react-native', async () =>
    (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock(),
);

afterEach(() => {
    standardCleanup();
    replacePersistentUiStateForTest(collapsedGroupsState, {});
    storage.getState().clearSessionListRowsForServerScope('home-a');
    storage.getState().clearSessionListRowsForServerScope('home-b');
});

type SessionItem = Extract<SessionListIndexItem, { type: 'session' }>;

function item(serverId: string, sessionId: string, parent?: SessionItem): SessionItem {
    return { type: 'session', serverId, sessionId, reportsDefaultCollapsed: true,
        reportsParentNodeId: parent && buildSessionListIndexNodeId(parent) };
}

describe('shared Session branch disclosure', () => {
    it('retains the Library branch result across a leaf activity update and publishes a new parent edge', async () => {
        const serverId = 'home-a';
        const lead = item(serverId, 'lead');
        const otherLead = item(serverId, 'other');
        const report = item(serverId, 'report', lead);
        const initialItems = [lead, otherLead, report];
        const reparentedItems = [lead, otherLead, item(serverId, report.sessionId, otherLead)];
        const accounts = new Map([[serverId, 'account-a']]);
        const projectHeaders = {
            projectHeaderViewModelByGroupKey: new Map(),
            projectDisplayByKey: new Map(),
        };
        const reports = createSessionListRenderableSessionFixture({ id: report.sessionId, active: true, activeAt: 1 });
        const publications: ReturnType<typeof useSessionListBranches>[] = [];
        function Presenter({ items, activeAt }: Readonly<{ items: readonly SessionListIndexItem[]; activeAt: number }>) {
            const readSession = React.useCallback((_home: string, id: string) =>
                id === report.sessionId ? { ...reports, activeAt } : null, [activeAt]);
            const projection = useSessionsLibraryRows(items, readSession, false, projectHeaders);
            const branches = useSessionListBranches(items, accounts, projection.parentKeysByRow);
            React.useLayoutEffect(() => { publications.push(branches); }, [branches]);
            return null;
        }
        const screen = await renderScreen(<Presenter items={initialItems} activeAt={1} />);
        try {
            expect(Object.keys(publications.at(-1)!.collapsed)).toEqual([buildSessionListIndexNodeId(lead)]);
            const beforeLeaf = publications.length;
            await screen.update(<Presenter items={initialItems} activeAt={2} />);
            expect.soft(publications.length - beforeLeaf, 'branch result publications after leaf activity').toBe(0);
            const beforeMove = publications.length;
            await screen.update(<Presenter items={reparentedItems} activeAt={2} />);
            expect(Object.keys(publications.at(-1)!.collapsed)).toEqual([buildSessionListIndexNodeId(otherLead)]);
            expect(publications.length - beforeMove).toBe(1);
        } finally {
            await screen.unmount();
        }
    });

    it('keeps a folder closed when switching between Collection and the sidebar', async () => {
        const folder = { type: 'header', headerKind: 'folder', serverId: 'home-a',
            folderId: 'folder', groupKey: '["section","home-a","folder"]', title: 'Folder' } as const;
        const items = [folder];
        const accounts = new Map([['home-a', 'account-a']]);
        const nodeId = buildSessionListIndexNodeId(folder);
        const collectionFolders = new Map([[nodeId, null]]);
        const views = new Map<boolean, ReturnType<typeof useSessionListBranches>>();
        function Presenter({ collection }: Readonly<{ collection: boolean }>) {
            const branches = useSessionListBranches(items, accounts,
                collection ? collectionFolders : undefined);
            React.useLayoutEffect(() => { views.set(collection, branches); }, [branches, collection]);
            return null;
        }
        const screen = await renderScreen(<Presenter collection />);
        await act(async () => views.get(true)!.onOpenChange(nodeId, false));
        await screen.update(<Presenter collection={false} />);
        expect(views.get(false)!.collapsed[folder.groupKey]).toBe(true);
    });

    it('opens the displayed Folder and lead after another report needs attention, with two changed device keys', async () => {
        const serverId = 'home-a';
        const lead = item(serverId, 'lead');
        const report = item(serverId, 'report', lead);
        const root = { id: 'release', serverId, workspace: null, parentId: null,
            name: 'Release', createdAt: 1, updatedAt: 1 } satisfies SessionFolderListItem;
        const folder = { ...root, id: 'deploy', parentId: root.id, name: 'Deploy' };
        const folders = applySessionFolderTreeToSessionListIndex({
            source: [lead, report], folders: { v: 1, folders: [root, folder] },
            assignmentsBySessionKey: { [buildSessionFolderAssignmentKey(serverId, lead.sessionId)]: folder.id },
            collapsedGroupKeys: {},
        });
        const projection = projectSessionsLibraryRows(folders.items, () => null, false,
            { projectHeaderViewModelByGroupKey: new Map(), projectDisplayByKey: new Map() }, folders, true);
        const leadKey = buildSessionListIndexNodeId(lead);
        const parentKey = projection.rowsByKey.get(leadKey)?.parentKey;
        if (!parentKey) throw new Error('Expected the projected lead inside Deploy');
        const accounts = new Map([[serverId, 'account-a']]);
        let current: ReturnType<typeof useSessionListBranches>;
        function Presenter() {
            const branches = useSessionListBranches(folders.items, accounts, projection.parentKeysByRow);
            React.useLayoutEffect(() => { current = branches; }, [branches]);
            return null;
        }
        const publishAttention = (needsYou: number) => storage.getState().mergeSessionListRowsForServerScope(serverId, [
            createSessionListRenderableSessionFixture({ id: lead.sessionId,
                managedSessions: { total: 2, working: 0, needsYou, stalled: 0, finished: 2 - needsYou, attentionPrimary: null },
            }),
        ]);
        publishAttention(1);
        const screen = await renderScreen(<Presenter />);
        await act(async () => {
            current.onOpenChange(parentKey, false);
            current.onOpenChange(leadKey, false);
        });
        expect(current!.open.has(parentKey)).toBe(false);
        expect(current!.open.has(leadKey)).toBe(false);

        const previous = collapsedGroupsState.readAll();
        const commits: string[] = [];
        const stops = Object.keys(previous).map(key => collapsedGroupsState.subscribeKey(key, () => commits.push(key)));
        try {
            await act(async () => { publishAttention(2); });
            expect(current!.open.has(leadKey)).toBe(true);
            expect(current!.open.has(parentKey)).toBe(true);
            expect(commits.sort()).toEqual(Object.keys(previous).filter(key => previous[key] === true).sort());
            expect(commits).toHaveLength(2);
            await act(async () => { publishAttention(2); });
            expect(commits).toHaveLength(2);
        } finally {
            stops.forEach(stop => stop());
            await screen.unmount();
        }
    });

    it('keeps a manual close across presenters and Homes until a new ask opens the branch and its ancestors', async () => {
        const outer = item('home-a', 'outer');
        const lead = item('home-a', 'lead', outer);
        const otherLead = item('home-b', 'lead');
        const items = [outer, lead, item('home-a', 'report', lead), otherLead, item('home-b', 'report', otherLead)];
        const accounts = new Map([['home-a', 'account-a'], ['home-b', 'account-b']]);
        const outerKey = buildSessionListIndexNodeId(outer);
        const leadKey = buildSessionListIndexNodeId(lead);
        const otherKey = buildSessionListIndexNodeId(otherLead);
        const views = new Map<string, ReturnType<typeof useSessionListBranches>>();

        const publishAttention = (needsYou: number, name = 'Lead') => {
                storage.getState().mergeSessionListRowsForServerScope('home-a', [
                    createSessionListRenderableSessionFixture({ id: lead.sessionId,
                    metadata: { path: '/repo', host: 'dev', homeDir: '/home/dev', name },
                    managedSessions: {
                        total: 2, working: 0, needsYou, stalled: 0, finished: 2 - needsYou, attentionPrimary: null,
                    } }),
                ]);
            };
            function Presenter({ name }: Readonly<{ name: string }>) {
                const branches = useSessionListBranches(items, accounts);
                React.useLayoutEffect(() => { views.set(name, branches); }, [branches, name]);
            return null;
        }

        const tree = (sidebar = true) => <>
            <Presenter name="library" />
            {sidebar ? <Presenter name="sidebar" /> : null}
        </>;
        publishAttention(1);
        const screen = await renderScreen(tree());
        expect(views.get('library')?.open.has(leadKey)).toBe(true);
        expect(views.get('library')?.open.has(otherKey)).toBe(false);

        await act(async () => {
            views.get('library')!.onOpenChange(leadKey, false);
            views.get('library')!.onOpenChange(outerKey, false);
        });
        expect(views.get('sidebar')?.open.has(leadKey)).toBe(false);
        await screen.update(tree(false));
        await screen.update(tree());
        expect(views.get('sidebar')?.open.has(leadKey)).toBe(false);

        await act(async () => publishAttention(2));
        expect([...views.get('library')!.open]).toEqual([outerKey, leadKey]);
        expect([...views.get('sidebar')!.open]).toEqual([outerKey, leadKey]);
        expect(views.get('library')?.title(lead)).toBe('Lead');
        const openBeforeRename = views.get('library')?.open;
        await act(async () => publishAttention(2, 'Renamed lead'));
        expect(views.get('library')?.title(lead)).toBe('Renamed lead');
        expect(views.get('library')?.open).toBe(openBeforeRename);
        await act(async () => publishAttention(0, 'Renamed lead'));
        expect([...views.get('library')!.open]).toEqual([outerKey, leadKey]);
    });
});
