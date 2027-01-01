// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { View } from 'react-native';
import { afterEach, expect, it, vi } from 'vitest';

import { installWebLayoutBridge, measureWebLayout } from '@/dev/testkit/render/measureWebLayout';
import '@/components/sessions/transcript/structured/structuredMessageRegistry';
import { createHappierListMultiSelectionStore } from '@happier-dev/plugin-ui/presentation';
import { CollectionNavigationRow } from '@/components/ui/lists/collection/CollectionList';
import { CollectionRowSelectionScope } from '@/components/ui/lists/collection/CollectionRowSelectionScope';
import { InboxRowSelectionScope } from './InboxRowSelection';
import { InboxListFocusReturn, useInboxSelection } from './InboxSelection';
import type { InboxItem } from './inboxItems';
import { InboxWorkRow } from './InboxWorkRow';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());
vi.mock('@/text', async () => (await import('@/dev/testkit/mocks/text')).createTextModuleMock());

installWebLayoutBridge();

let root: Root | null = null;
let host: HTMLElement | null = null;

afterEach(async () => {
    await act(async () => root?.unmount());
    root = null;
    host?.remove();
    host = null;
});

const NAME = 'NODE4-5-40-40 is short on memory';

it.each([true, false])('returns focus on pane close only while the Inbox row remains visible (%s)', async (retained) => {
    const focus = { kind: 'approval', serverId: 'home', id: 'approval-a' } as const;
    const item = { key: 'approval-a', focus, source: focus } satisfies Pick<InboxItem, 'key' | 'focus' | 'source'>;
    const store = createHappierListMultiSelectionStore({ scopeKey: 'inbox', visibleOrderedKeys: [item.key] });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    function InboxPane(props: Readonly<{ open: boolean; visible: boolean }>) {
        return <CollectionRowSelectionScope store={store}>
            <InboxListFocusReturn focus={props.open ? focus : null} items={props.visible ? [item] : []} />
            {props.visible ? <InboxRowSelectionScope item={item} store={store}>
                <InboxWorkRow testID="approval-a" title="Approval A" onPress={() => {}} />
            </InboxRowSelectionScope> : null}
            {props.open ? <button data-testid="detail-close">Close</button> : null}
            <button data-testid="inbox-filter">Filter</button>
        </CollectionRowSelectionScope>;
    }

    await act(async () => root!.render(<InboxPane open visible />));
    host.querySelector<HTMLElement>('[data-testid="detail-close"]')!.focus();
    await act(async () => root!.render(<InboxPane open={false} visible={retained} />));
    if (retained) {
        expect(document.activeElement).toBe(host.querySelector('[data-testid="approval-a"]'));
    } else {
        const filter = host.querySelector<HTMLElement>('[data-testid="inbox-filter"]')!;
        filter.focus();
        await act(async () => root!.render(<InboxPane open={false} visible />));
        expect(document.activeElement).toBe(filter);
    }
});

// Answering takes the row out of the list together with the control that had focus.
it.each([
    ['b', 'c', 'the row that takes its place'],
    ['c', 'b', 'the row before it when it was the last'],
])('moves focus from answered row %s to %s, %s', async (answered, next) => {
    const rows = ['a', 'b', 'c'].map(key => ({ key, focus: { kind: 'approval', serverId: 'home', id: key },
        source: { kind: 'approval', serverId: 'home', id: key } }) as InboxItem);
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    function InboxList({ items }: Readonly<{ items: readonly InboxItem[] }>) {
        const store = useInboxSelection(items, items);
        return <CollectionRowSelectionScope store={store}>
            <InboxListFocusReturn focus={null} items={items} />
            {items.map(item => <InboxRowSelectionScope key={item.key} item={item} store={store}>
                <InboxWorkRow testID={`row-${item.key}`} title={item.key} onPress={() => {}}
                    belowAccessory={<button data-testid={`allow-${item.key}`}>Allow</button>} />
            </InboxRowSelectionScope>)}
            <button data-testid="inbox-filter">Filter</button>
        </CollectionRowSelectionScope>;
    }
    const find = (testID: string) => host!.querySelector<HTMLElement>(`[data-testid="${testID}"]`);
    await act(async () => root!.render(<InboxList items={rows} />));
    await act(async () => find(`allow-${answered}`)!.focus());
    await act(async () => root!.render(<InboxList items={rows.filter(row => row.key !== answered)} />));
    expect(document.activeElement).toBe(find(`row-${next}`));

    // Someone who has gone on to another control keeps it when a row leaves.
    await act(async () => find('inbox-filter')!.focus());
    await act(async () => root!.render(<InboxList items={rows.filter(row => row.key === 'a')} />));
    expect(document.activeElement).toBe(find('inbox-filter'));
});

/**
 * A narrow Inbox row in a phone sheet at a large text size (FIN-QA-LARGETEXT F9): beside its mark and ⋯ the
 * title had 42 px, so a Machine name broke inside the word and stopped at two lines.
 */
it.each([[161, true], [420, false]] as const)('gives a %spx row\'s title its readable width (stacked: %s)', async (width, stacked) => {
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(
        <View testID="sheet" style={{ width }}>
            <InboxWorkRow testID="row" title={NAME} facts={['Memory']} narrow onPress={() => {}}
                mark={<View testID="mark" style={{ width: 18, height: 18 }} />}
                trailingAccessory={<View testID="more" style={{ width: 28, height: 28 }} />} />
        </View>,
    ));
    const layout = await measureWebLayout(host, { viewport: { width: 480, height: 400 }, settle: replay => act(replay) });
    const sheet = layout.rect('sheet');
    const title = layout.rect('row.summary:title');
    const more = layout.rect('more');
    expect(title.clipped ?? false).toBe(false);
    expect(more.right).toBeLessThanOrEqual(sheet.right + 0.5);
    if (stacked) {
        // The name runs under the mark at the row's width, and the ⋯ closes the mark's line above it.
        expect(title.top).toBeGreaterThanOrEqual(layout.rect('mark').bottom - 0.5);
        expect(title.width).toBeGreaterThan(width / 2);
        expect(more.bottom).toBeLessThanOrEqual(title.top + 0.5);
    } else {
        // A row with room keeps the mark, the name and the ⋯ on one line.
        expect(title.left).toBeGreaterThanOrEqual(layout.rect('mark').right);
        expect(title.right).toBeLessThanOrEqual(more.left);
    }
});

it('keeps the focused Inbox row reachable when x changes its role before extending the selection', async () => {
    const store = createHappierListMultiSelectionStore({ scopeKey: 'inbox', visibleOrderedKeys: ['a', 'b'] });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<CollectionRowSelectionScope store={store}>
        {['a', 'b'].map(key => <InboxRowSelectionScope key={key} item={{ key } as Parameters<typeof InboxRowSelectionScope>[0]['item']} store={store}>
            <InboxWorkRow testID={`row-${key}`} title={key} onPress={() => {}} />
        </InboxRowSelectionScope>)}
    </CollectionRowSelectionScope>));
    await act(async () => host!.querySelector<HTMLElement>('[data-testid="row-a"]')!.focus());
    const key = async (value: string, shiftKey = false) => act(async () => {
        document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: value, shiftKey, bubbles: true, cancelable: true }));
    });
    await key('x');
    expect(document.activeElement).toBe(host.querySelector('[data-testid="row-a"]'));
    expect(store.getSnapshot().selectedKeys).toEqual(new Set(['a']));
    await key('ArrowDown', true);
    expect(document.activeElement).toBe(host.querySelector('[data-testid="row-b"]'));
    expect(store.getSnapshot().selectedKeys).toEqual(new Set(['a', 'b']));
});

it('keeps a Collection column row focused when selection changes its native role', async () => {
    const store = createHappierListMultiSelectionStore({ scopeKey: 'column', visibleOrderedKeys: ['a', 'b'] });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => root!.render(<CollectionRowSelectionScope store={store}>
        {['a', 'b'].map(key => <CollectionNavigationRow key={key} testID={`column-${key}`} title={key} selected={false}
            multiSelection={{ store, key }} onPress={() => {}} />)}
    </CollectionRowSelectionScope>));
    await act(async () => host!.querySelector<HTMLElement>('[data-testid="column-a"]')!.focus());
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(host.querySelector('[data-testid="column-a"]'));
    await act(async () => document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', shiftKey: true, bubbles: true, cancelable: true })));
    expect(document.activeElement).toBe(host.querySelector('[data-testid="column-b"]'));
    expect(store.getSnapshot().selectedKeys).toEqual(new Set(['a', 'b']));
});
