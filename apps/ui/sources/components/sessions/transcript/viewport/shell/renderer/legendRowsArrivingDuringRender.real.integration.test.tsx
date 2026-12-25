// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { LegendList } from '@legendapp/list/react-native';

import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

/**
 * React may render the list with new rows long before it commits that render: a page shown in a transition
 * renders in slices, and a suspended neighbour holds the commit back. Legend takes over the new rows while it
 * renders, so a measurement in between (a row's size, the viewport) already gives the new rows a container.
 * Those rows must be drawn; a container that once drew nothing is never asked again.
 */

type Row = Readonly<{ id: string }>;
const harness = createWebListDomHarness({ rowSelector: '[data-row]', rowHeight: 40, height: 400 });
const row = (id: string): Row => ({ id });
const extractKey = (item: Row) => item.id;
const renderRow = ({ item }: Readonly<{ item: Row }>) => <div data-row={item.id}>{item.id}</div>;
const drawnRows = () => [...harness.container.querySelectorAll('[data-row]')].map(element => element.getAttribute('data-row')).sort();

function Neighbour({ pending }: Readonly<{ pending: Promise<void> | null }>) {
    if (pending) React.use(pending);
    return null;
}

it.each([
    { name: 'newer rows below', settled: true, before: ['a', 'b', 'c'], after: ['a', 'b', 'c', 'd', 'e'], measured: 'a' },
    { name: 'older rows above a single row, before the first set-up has finished', settled: false, before: ['c'], after: ['a', 'b', 'c'], measured: 'c' },
])('draws rows that got their container before the render that brought them was committed: $name', async ({ settled, before, after, measured }) => {
    let show: (next: Readonly<{ rows: readonly Row[]; pending: Promise<void> | null }>) => void = () => undefined;
    let resize: (height: number) => void = () => undefined;
    function Page() {
        const [view, setView] = React.useState<Readonly<{ rows: readonly Row[]; pending: Promise<void> | null }>>({
            rows: before.map(row), pending: null,
        });
        show = setView;
        return <React.Suspense fallback={null}>
            <div id="virtualized-list-host" style={{ height: 400 }}>
                <LegendList data={view.rows} keyExtractor={extractKey} renderItem={renderRow} estimatedItemSize={90}
                    ref={(list) => { resize = (height) => { list?.setItemSize(measured, { height, width: 800 }); }; }}
                    style={{ flex: 1, minHeight: 0 }} />
            </div>
            <Neighbour pending={view.pending} />
        </React.Suspense>;
    }
    await act(async () => harness.root.render(<Page />));
    if (settled) {
        await harness.flush();
        expect(drawnRows()).toEqual(before);
    }

    let finish: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    await act(async () => React.startTransition(() => show({ rows: after.map(row), pending })));
    resize(60);
    await harness.flush();
    await act(async () => { finish(); await pending; });
    await harness.flush();

    expect(drawnRows()).toEqual(after);
});
