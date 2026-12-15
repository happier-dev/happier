import * as React from 'react';
import { act } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { replacePersistentUiStateForTest } from '@/dev/testkit/harness/persistentUiState';
import { buildSessionListIndexNodeId, type SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';
import { collapsedGroupsState } from '@/sync/domains/state/disclosureUiState';
import { storage } from '@/sync/domains/state/storageStore';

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
    it('keeps a folder closed when switching between Collection and the sidebar', async () => {
        const folder = { type: 'header', headerKind: 'folder', serverId: 'home-a',
            folderId: 'folder', groupKey: '["section","home-a","folder"]', title: 'Folder' } as const;
        const items = [folder];
        const accounts = new Map([['home-a', 'account-a']]);
        const nodeId = buildSessionListIndexNodeId(folder);
        const collectionFolders = new Map([[nodeId, { item: folder, parentKey: null }]]);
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
