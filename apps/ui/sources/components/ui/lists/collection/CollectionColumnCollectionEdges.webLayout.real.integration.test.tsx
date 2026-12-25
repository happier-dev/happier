// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import type { CollectionAnatomy } from '@happier-dev/plugin-ui';
import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
// Reanimated draws real react-native-web views, so Chromium measures what the column draws.
vi.mock('react-native-reanimated', async () => {
    const { createReanimatedModuleMock } = await import('@/dev/testkit/mocks/reanimated');
    const { View, ScrollView, Text } = await import('react-native');
    return createReanimatedModuleMock({ hostComponents: { View, ScrollView, Text } });
});
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('expo-router', async () => (await import('@/dev/testkit/mocks/router')).createExpoRouterMock().module);

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

type Row = Readonly<{ id: string; title: string; group: string }>;
const ROWS: readonly Row[] = [
    { id: 'a', title: 'main @ 4f2a91c', group: 'none' },
    { id: 'b', title: 'Fix settings modal remount', group: 'none' },
    { id: 'c', title: 'Dark mode toggle', group: 'web' },
];

/**
 * L2 (design acceptance 12-15): a column that lists through the shared Collection (the Reviews column) put its title,
 * group labels and row text on three edges (20, 4, 12). A column has one text edge: the Sessions column's 20.
 */
it('stands a Collection listed in a column on the column title\'s text edge: group labels and row titles alike', async () => {
    const { CollectionList } = await import('./CollectionList');
    const { CoreCollectionScope } = await import('./CoreCollectionScope');
    const { HostCollection, useHappierCollection } = await import('@happier-dev/plugin-ui');
    function Column() {
        const groups = React.useMemo(() => ({
            axis: [{ key: 'none', title: 'Without a project' }, { key: 'web', title: 'happier-web' }],
            groupOf: (row: Row) => row.group,
        }), []);
        const model = useHappierCollection<Row>({ items: ROWS, keyOf: row => row.id, groups, window: { kind: 'complete' },
            openKey: 'b', onOpenChange: () => {} });
        const anatomy = React.useMemo((): CollectionAnatomy<Row> => ({ glyph: () => null, title: (row: Row) => row.title,
            accessibilityLabel: (row: Row) => row.title, titleTruncates: true, columnTitles: { title: 'Review' },
            testID: (row: Row) => `row:${row.id}` }), []);
        return <CoreCollectionScope>
            <CollectionList testID="column" title="All reviews" surface="plane"
                scrollContent={<HostCollection model={model} anatomy={anatomy} presentation="list" detail="none" scroll="collection"
                    minListWidth={0} minDetailWidth={0} preferredListRatio={1} accessibilityLabel="Reviews" testID="collection" />} />
        </CoreCollectionScope>;
    }
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<Column />));
    const texts = ['All reviews', 'Without a project', 'happier-web', ...ROWS.map(row => row.title)];
    const layout = await measureWebLayout(host, { viewport: { width: 280, height: 600 }, texts, settle: replay => act(replay) });
    const left = (text: string) => {
        const rects = layout.textRects(text);
        expect(rects.length, text).toBeGreaterThan(0);
        return Math.round(rects[0]!.left);
    };
    const edges = Object.fromEntries(texts.map(text => [text, left(text)]));
    const title = edges['All reviews']!;
    for (const text of texts) expect(edges[text], JSON.stringify(edges)).toBe(title);
});
