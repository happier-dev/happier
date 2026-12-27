// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { expect, it, vi } from 'vitest';
import { LegendList, type LegendListRef } from '@legendapp/list/react-native';

import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

type Row = Readonly<{ id: string }>;
type View = Readonly<{ rows: readonly Row[]; pending: Promise<void> | null }>;
const harness = createWebListDomHarness({ rowSelector: '[data-row]', rowHeight: 40, width: 360, height: 240 });
const keyExtractor = (row: Row) => row.id;
const draw = ({ item }: Readonly<{ item: Row }>) => <div data-row={item.id}>{item.id}</div>;
const history = Array.from({ length: 8 }, (_, index) => ({ id: `msg:history-${index}` }));
const prompt = { id: 'msg:prompt' };
const reply = { id: 'msg:streaming' };
const firstTool = { id: 'msg:tool-1' };
const secondTool = { id: 'msg:tool-2' };
const toolGroup = { id: 'tool-group:1' };
const stored = { id: 'msg:stored' };
const replyPart = { id: 'msg:stored-part' };
const initial = Object.freeze([...history, prompt, reply]);
const inserted = Object.freeze([...history, prompt, firstTool, secondTool, reply]);
const folded = Object.freeze([...history, prompt, toolGroup, reply]);
const split = Object.freeze([...history, prompt, toolGroup, stored, replyPart]);

function Neighbour({ pending }: Readonly<{ pending: Promise<void> | null }>) {
    if (pending) React.use(pending);
    return null;
}

function renderedIds() {
    return [...harness.container.querySelectorAll('[data-row]')].map(element => element.getAttribute('data-row'));
}

it.each([
    { name: 'tool insertion', before: initial, after: inserted, cold: false },
    { name: 'tool folding', before: inserted, after: folded, cold: false },
    { name: 'live to stored split', before: folded, after: split, cold: false },
    { name: 'first tool insertion', before: initial, after: inserted, cold: true },
])('keeps keyed rows and end geometry coherent during $name', async ({ before, after, cold }) => {
    expect(new Set(after.map(keyExtractor)).size).toBe(after.length);
    const errors = vi.spyOn(console, 'error');
    const list = React.createRef<LegendListRef>();
    const suspend = vi.fn();
    function TrackedNeighbour({ pending }: Readonly<{ pending: Promise<void> | null }>) {
        if (pending) suspend();
        return <Neighbour pending={pending} />;
    }
    let show: (view: View) => void = () => undefined;
    function Page() {
        const [view, setView] = React.useState<View>({ rows: cold ? [] : before, pending: null });
        show = setView;
        return (
            <React.Suspense fallback={null}>
                <div id="virtualized-list-host" style={{ height: 240 }}>
                    <LegendList data={view.rows} ref={list} keyExtractor={keyExtractor} renderItem={draw}
                        estimatedItemSize={40} initialScrollAtEnd drawDistance={900}
                        maintainVisibleContentPosition
                        maintainScrollAtEnd={{ isMaintainingScrollAtEnd: () => true }} recycleItems={false}
                        style={{ flex: 1, minHeight: 0, height: 200 }} />
                </div>
                <TrackedNeighbour pending={view.pending} />
            </React.Suspense>
        );
    }

    await act(async () => harness.root.render(<Page />));
    const scroller = list.current?.getScrollableNode();
    if (!(scroller instanceof HTMLElement)) throw new Error('Missing web list scroller');
    let width = 360;
    let replyHeight = 40;
    const rectFor = vi.mocked(HTMLElement.prototype.getBoundingClientRect).getMockImplementation();
    if (!rectFor) throw new Error('Missing physical geometry fixture');
    vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (this: HTMLElement) {
        const rect = rectFor.call(this);
        const row = `[data-row="${reply.id}"]`;
        const height = this.matches(row) || this.querySelector(row) && this !== scroller && this.id !== 'virtualized-list-host'
            ? replyHeight
            : rect.height;
        return new DOMRect(rect.x, rect.y, width, height);
    });
    scroller.scrollTo = (options?: ScrollToOptions | number, y?: number) => {
        const next = typeof options === 'number' ? y : options?.top;
        if (next === undefined) return;
        scroller.scrollTop = Math.max(0, Math.min(next, scroller.scrollHeight - scroller.clientHeight));
        scroller.dispatchEvent(new Event('scroll'));
    };
    scroller.scrollBy = (options?: ScrollToOptions | number, y?: number) => {
        const delta = typeof options === 'number' ? (y ?? 0) : (options?.top ?? 0);
        scroller.scrollTo({ top: scroller.scrollTop + delta });
    };
    await harness.flush();
    const beforeIds = renderedIds();

    let finish: () => void = () => undefined;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    if (cold) {
        await act(async () => React.startTransition(() => show({ rows: before, pending })));
        // A held-end viewport may read the last row's size while a concurrent render is paused.
        list.current?.getState().sizeAtIndex(before.length - 1);
    }
    suspend.mockClear();
    await act(async () => React.startTransition(() => show({ rows: after, pending })));
    expect(suspend).toHaveBeenCalled();
    width = 310;
    replyHeight = 160;
    scroller.style.height = '240px';
    await harness.flush();
    const during = renderedIds();
    const duringData = list.current?.getState();
    const duringRows = duringData?.data;
    const duringPosition = duringData?.positionByKey(reply.id);
    const duringPositionAtIndex = duringData?.positionAtIndex(before.length - 1);

    await act(async () => { finish(); await pending; });
    await harness.flush();
    const ending = renderedIds();
    expect(errors.mock.calls.flat().filter(value => typeof value === 'string' && value.includes('Detected overlapping key'))).toEqual([]);
    expect(during.toSorted()).toEqual(beforeIds.toSorted());
    expect(duringRows).toEqual(cold ? [] : before);
    if (!cold) expect(duringPosition).toBe(duringPositionAtIndex);
    expect(ending.toSorted()).toEqual(after.map(row => row.id).sort());
    const state = list.current?.getState();
    expect(state?.positionByKey(after[after.length - 1].id)).toBe(state?.positionAtIndex(after.length - 1));
    expect(state?.contentLength).toBe(after.length * 40 + (after.includes(reply) ? replyHeight - 40 : 0));
    expect(Math.abs(scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop)).toBeLessThanOrEqual(1);
});
