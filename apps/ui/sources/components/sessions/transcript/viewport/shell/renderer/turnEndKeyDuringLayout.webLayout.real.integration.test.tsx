// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { LegendList, type LegendListRef } from '@legendapp/list/react-native';

import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

type Row = Readonly<{ id: string }>;
type View = Readonly<{ rows: readonly Row[]; pending: Promise<void> | null }>;
const harness = createWebListDomHarness({ rowSelector: '[data-row]', rowHeight: 40, height: 400 });
const extractKey = (item: Row) => item.id;
const draw = ({ item }: Readonly<{ item: Row }>) => <div data-row={item.id}>{item.id}</div>;
const marker = { id: 'transcript-marker:turn-end:turn-1' };
const initial = [{ id: 'prompt' }, { id: 'reply' }, marker];
const moved = [...initial.slice(0, -1), { id: 'run-report' }, marker];

function Neighbour({ pending }: Readonly<{ pending: Promise<void> | null }>) {
    if (pending) React.use(pending);
    return null;
}

it.each([false, true])('draws a turn end once when layout overlaps its move (cold: %s)', async (cold) => {
    const errors = vi.spyOn(console, 'error');
    const list = React.createRef<LegendListRef>();
    let show: (view: View) => void = () => undefined;
    function Page() {
        const [view, setView] = React.useState<View>({ rows: cold ? [] : initial, pending: null });
        show = setView;
        return (
            <React.Suspense fallback={null}>
                <div id="virtualized-list-host" style={{ height: 400 }}>
                    <LegendList data={view.rows} ref={list} keyExtractor={extractKey} renderItem={draw}
                        estimatedItemSize={40} initialScrollAtEnd style={{ flex: 1, minHeight: 0, height: 200 }} />
                </div>
                <Neighbour pending={view.pending} />
            </React.Suspense>
        );
    }

    await act(async () => harness.root.render(<Page />));
    await harness.flush();
    let finish: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    if (cold) await act(async () => React.startTransition(() => show({ rows: initial, pending })));
    await act(async () => React.startTransition(() => show({ rows: moved, pending })));
    expect(list.current?.getState().data).toEqual(cold ? [] : initial);
    const scroller = list.current?.getScrollableNode();
    if (!(scroller instanceof HTMLElement)) throw new Error('Missing web list scroller');
    scroller.style.height = '400px';
    await harness.flush();
    const beforeCommit = [...harness.container.querySelectorAll('[data-row]')].map(element => element.getAttribute('data-row'));

    await act(async () => { finish(); await pending; });
    await harness.flush();
    const afterCommit = [...harness.container.querySelectorAll('[data-row]')].map(element => element.getAttribute('data-row'));
    expect(beforeCommit.filter(id => id === marker.id).length).toBeLessThanOrEqual(1);
    expect(afterCommit).toHaveLength(moved.length);
    expect(afterCommit.toSorted()).toEqual(moved.map(row => row.id).sort());
    expect(errors.mock.calls.flat().filter(value => typeof value === 'string' && value.includes('Detected overlapping key'))).toEqual([]);
});
