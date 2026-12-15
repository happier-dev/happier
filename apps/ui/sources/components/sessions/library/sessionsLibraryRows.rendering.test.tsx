import * as React from 'react';
import { HostCollection as Collection, useHappierCollection, type CollectionAnatomy } from '@happier-dev/plugin-ui';
import { afterEach, expect, it } from 'vitest';

import { renderScreenWithHappierUi, standardCleanup } from '@/dev/testkit';
import { createSessionListRenderableSessionFixture } from '@/dev/testkit/fixtures/sessionFixtures';
import { reportCollectionLayout } from '@/dev/testkit/harness/collectionLayoutHarness';
import type { SessionListRenderableSession } from '@/sync/domains/session/listing/sessionListRenderable';
import type { SessionListIndexItem } from '@/sync/domains/sessionList/sessionListIndex';

import { useSessionsLibraryRows, type SessionsLibraryRow } from './sessionsLibraryRows';

afterEach(standardCleanup);

it('commits only the changed Collection row when one Session updates', async () => {
    const items: readonly SessionListIndexItem[] = [
        { type: 'header', headerKind: 'project', groupKey: 'work', title: 'Work' },
        { type: 'session', serverId: 'home', sessionId: 'changed' },
        { type: 'session', serverId: 'home', sessionId: 'quiet' },
    ];
    const projectHeaders = { projectHeaderViewModelByGroupKey: new Map(), projectDisplayByKey: new Map() };
    const quiet = createSessionListRenderableSessionFixture({ id: 'quiet', active: true });
    const initial = createSessionListRenderableSessionFixture({ id: 'changed', active: true });
    const commits: string[] = [];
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
    function Rows({ session }: Readonly<{ session: SessionListRenderableSession }>) {
        const readSession = React.useCallback((_home: string, id: string) => id === session.id ? session : quiet, [session]);
        const projection = useSessionsLibraryRows(items, readSession, true, projectHeaders);
        React.useLayoutEffect(() => { groupsSeen.push(projection.groups); }, [projection.groups]);
        const groups = React.useMemo(() => ({ axis: projection.groups, groupOf }), [projection.groups]);
        const model = useHappierCollection({ items: projection.rows, keyOf, parentKey, groups, openKey: null, onOpenChange() {} });
        return <Collection model={model} anatomy={anatomy} accessibilityLabel="Sessions" presentation="table"
            detail="none" scroll="page" minListWidth={320} minDetailWidth={320} preferredListRatio={1} testID="session-commits" />;
    }

    const screen = await renderScreenWithHappierUi(<Rows session={initial} />);
    await reportCollectionLayout(screen.root, 'session-commits', { width: 1200, height: 800 });
    expect(new Set(commits)).toEqual(new Set(['changed', 'quiet']));
    commits.length = 0;
    await screen.update(<Rows session={{ ...initial, updatedAt: initial.updatedAt + 1 }} />);
    expect(commits).toEqual(['changed']);
    expect(groupsSeen).toHaveLength(1);
});
