import * as React from 'react';
import { HostCollection as Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { afterEach, expect, it } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import { storage } from '@/sync/domains/state/storageStore';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

import { useSessionsLibraryRowItem, useSessionsLibraryRows, type SessionsLibraryRow } from './sessionsLibraryRows';

afterEach(standardCleanup);

it('commits only the changed Collection row when one Session updates', async () => {
    const items: readonly SessionListIndexItem[] = [
        { type: 'header', headerKind: 'project', groupKey: 'work', title: 'Work' },
        { type: 'session', serverId: 'home', sessionId: 'changed', section: 'active' },
        { type: 'session', serverId: 'home', sessionId: 'quiet', section: 'active' },
    ];
    const projectHeaders = { projectHeaderViewModelByGroupKey: new Map(), projectDisplayByKey: new Map() };
    const quiet = createSessionListRenderableSessionFixture({ id: 'quiet', active: true });
    const initial = createSessionListRenderableSessionFixture({ id: 'changed', active: true });
    const commits: string[] = [];
    const serverIds = ['home'];
    function Glyph({ row }: Readonly<{ row: SessionsLibraryRow }>) {
        React.useLayoutEffect(() => { commits.push(row.session!.id); });
        return null;
    }
    const anatomy: CollectionAnatomy<SessionsLibraryRow> = {
        title: row => row.session?.id ?? '',
        accessibilityLabel: row => row.session?.id ?? '',
        glyph: row => <Glyph row={row} />,
        testID: row => `row:${row.session?.id}`,
        columnTitles: { title: 'Session' },
    };
    const keyOf = (row: SessionsLibraryRow) => row.key;
    const parentKey = (row: SessionsLibraryRow) => row.parentKey;
    const groupOf = (row: SessionsLibraryRow) => row.groupKey;
    const groupsSeen: Array<ReturnType<typeof useSessionsLibraryRows>['groups']> = [];
    function Rows() {
        const projection = useSessionsLibraryRows(items, serverIds, true, projectHeaders);
        React.useLayoutEffect(() => { groupsSeen.push(projection.groups); }, [projection.groups]);
        const groups = React.useMemo(() => ({ axis: projection.groups, groupOf }), [projection.groups]);
        const model = useHappierCollection({ items: projection.rows, keyOf, parentKey, groups, openKey: null, onOpenChange() {} });
        return <Collection model={model} anatomy={anatomy} useRowItem={useSessionsLibraryRowItem} accessibilityLabel="Sessions" presentation="table"
            detail="none" scroll="page" minListWidth={320} minDetailWidth={320} preferredListRatio={1} testID="session-commits" />;
    }

    const previousRows = storage.getState().sessionListRowsByServerId;
    storage.setState({ sessionListRowsByServerId: { ...previousRows, home: { changed: initial, quiet } } });
    const screen = await renderScreenWithHappierUi(<Rows />);
    try {
        await reportCollectionLayout(screen.root, 'session-commits', { width: 1200, height: 800 });
        expect(new Set(commits)).toEqual(new Set(['changed', 'quiet']));
        commits.length = 0;
        await act(async () => storage.getState().applyServerScopedSessionListRowPatches('home', [{
            sessionId: initial.id,
            patch: { metadataVersion: initial.metadataVersion + 1, metadata: { ...initial.metadata, path: '/renamed' } },
        }]));
        expect(commits).toEqual(['changed']);
        expect(groupsSeen).toHaveLength(1);
    } finally {
        await screen.unmount();
        storage.setState({ sessionListRowsByServerId: previousRows });
    }
});
