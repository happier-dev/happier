import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { collapsedGroupsState } from '@/sync/domains/state/disclosureUiState';
import { nestSessionListReports } from '@/sync/domains/session/listing/nestSessionListReports';
import { storage } from '@/sync/domains/state/storageStore';

import { buildSessionFolderAssignmentKey } from '@/sync/domains/session/folders/assignmentKeys';
import { applySessionFolderTreeToSessionListIndex } from '@/sync/domains/session/folders/sessionListFolders';
import type { SessionFolderListItem } from '@/sync/domains/session/folders/types';
import { projectSessionsLibraryRows, useSessionsLibraryRows } from '../library/sessionsLibraryRows';

import { filterCollapsedSessionListItems } from './filterCollapsedSessionListItems';
import { useSessionListPresentedSelection } from './useSessionListPresentedSelection';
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
    it('shows eleven workflow steps only on request and keeps the Run choice when the list reopens', async () => {
        const run = { type: 'workflow_run', serverId: 'home-a', runId: 'run' } as const;
        const accounts = new Map([[run.serverId, 'account-a']]);
        const steps = Array.from({ length: 11 }, (_, i) => ({
            type: 'session' as const, serverId: run.serverId, sessionId: `step-${i}`,
        }));
        const items = nestSessionListReports([run, ...steps], () => ({ origin: { kind: 'run_step', runId: run.runId } }));
        const key = buildSessionListIndexNodeId(run);
        const opened = { sessionId: steps[0]!.sessionId, serverId: run.serverId };
        let current: ReturnType<typeof useSessionListBranches>;
        let selection: ReturnType<typeof useSessionListPresentedSelection>;
        function Presenter() {
            const branches = useSessionListBranches(items, accounts);
            const shown = React.useMemo(() => filterCollapsedSessionListItems(items, branches.collapsed), [branches.collapsed]);
            const presented = useSessionListPresentedSelection(opened, shown, items);
            React.useLayoutEffect(() => { current = branches; selection = presented; }, [branches, presented]);
            return null;
        }
        const shown = () => filterCollapsedSessionListItems(items, current.collapsed);
        const first = await renderScreen(<Presenter />);
        expect(shown().map(buildSessionListIndexNodeId)).toEqual([key]);
        expect(selection!).toMatchObject({ workflowRunNodeId: key, sessionId: null });
        await act(async () => current.onOpenChange(key, true));
        expect(shown().map(buildSessionListIndexNodeId)).toEqual([key, ...steps.map(buildSessionListIndexNodeId)]);
        expect(selection!).toMatchObject(opened);
        await first.unmount();

        const reopened = await renderScreen(<Presenter />);
        expect(shown()).toHaveLength(12);
        await act(async () => current.onOpenChange(key, false));
        expect(shown().map(buildSessionListIndexNodeId)).toEqual([key]);
        await reopened.unmount();
        const closed = await renderScreen(<Presenter />);
        expect(shown().map(buildSessionListIndexNodeId)).toEqual([key]);
        expect(selection!).toMatchObject({ workflowRunNodeId: key, sessionId: null });
        await closed.unmount();
    });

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
        const homeIds = [serverId];
        storage.getState().mergeSessionListRowsForServerScope(serverId, [reports]);
        const publications: ReturnType<typeof useSessionListBranches>[] = [];
        function Presenter({ items }: Readonly<{ items: readonly SessionListIndexItem[] }>) {
            const projection = useSessionsLibraryRows(items, homeIds, false, projectHeaders);
            const branches = useSessionListBranches(items, accounts, projection.parentKeysByRow);
            React.useLayoutEffect(() => { publications.push(branches); }, [branches]);
            return null;
        }
        const screen = await renderScreen(<Presenter items={initialItems} />);
        try {
            expect(Object.keys(publications.at(-1)!.collapsed)).toEqual([buildSessionListIndexNodeId(lead)]);
            const beforeLeaf = publications.length;
            await act(async () => {
                storage.getState().mergeSessionListRowsForServerScope(serverId, [{ ...reports, activeAt: 2 }]);
            });
            expect.soft(publications.length - beforeLeaf, 'branch result publications after leaf activity').toBe(0);
            const beforeMove = publications.length;
            await screen.update(<Presenter items={reparentedItems} />);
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

    it.each(['library', 'sidebar'] as const)('opens the folded Folder path on a new ask in the %s and respects a later fold', async presenter => {
        const serverId = 'home-a';
        const lead = item(serverId, 'lead');
        const report = { ...item(serverId, 'report', lead), reportsDepth: 1 };
        const root = { id: 'release', serverId, workspace: null, parentId: null,
            name: 'Release', createdAt: 1, updatedAt: 1 } satisfies SessionFolderListItem;
        const folder = { ...root, id: 'deploy', parentId: root.id, name: 'Deploy' };
        const unrelated = { ...folder, id: 'unrelated', name: 'Unrelated' };
        const folders = applySessionFolderTreeToSessionListIndex({
            source: [lead, report], folders: { v: 1, folders: [root, folder, unrelated] },
            assignmentsBySessionKey: {
                [buildSessionFolderAssignmentKey(serverId, lead.sessionId)]: folder.id,
                [buildSessionFolderAssignmentKey(serverId, report.sessionId)]: folder.id,
            },
            collapsedGroupKeys: {},
        });
        const projection = projectSessionsLibraryRows(folders.items, () => null, false,
            { projectHeaderViewModelByGroupKey: new Map(), projectDisplayByKey: new Map() }, folders, true);
        const leadKey = buildSessionListIndexNodeId(lead);
        const folderKey = (folderId: string) => {
            const header = folders.items.find(item => item.type === 'header' && item.folderId === folderId);
            if (!header?.groupKey) throw new Error(`Expected the projected Folder ${folderId}`);
            return presenter === 'library' ? buildSessionListIndexNodeId(header) : header.groupKey;
        };
        const path = [...(presenter === 'sidebar' ? [folderKey(root.id)] : []), folderKey(folder.id), leadKey];
        const unrelatedKey = folderKey(unrelated.id);
        const accounts = new Map([[serverId, 'account-a']]);
        let current: ReturnType<typeof useSessionListBranches>;
        function Presenter() {
            const branches = useSessionListBranches(folders.items, accounts, presenter === 'library' ? projection.parentKeysByRow : undefined);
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
            for (const key of [...path, unrelatedKey]) current.onOpenChange(key, false);
        });
        for (const key of [...path, unrelatedKey]) expect(current!.open.has(key)).toBe(false);

        const previous = collapsedGroupsState.readAll();
        const commits: string[] = [];
        const stops = Object.keys(previous).map(key => collapsedGroupsState.subscribeKey(key, () => commits.push(key)));
        try {
            await act(async () => { publishAttention(2); });
            for (const key of path) expect(current!.open.has(key), key).toBe(true);
            expect(current!.open.has(unrelatedKey)).toBe(false);
            expect(commits.sort()).toEqual(path.map(key => current!.storageKey(key)).sort());
            expect(commits).toHaveLength(path.length);
            if (presenter === 'sidebar') {
                expect(filterCollapsedSessionListItems(folders.items, current!.collapsed))
                    .toContainEqual(expect.objectContaining({ type: 'session', sessionId: report.sessionId }));
            }
            await act(async () => current.onOpenChange(path[0]!, false));
            commits.length = 0;
            await act(async () => { publishAttention(2); });
            expect(current!.open.has(path[0]!)).toBe(false);
            expect(commits).toEqual([]);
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
