import * as React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { act, renderScreen, standardCleanup } from '@/dev/testkit';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

type SignalName = 'totalSize' | 'headerSize' | 'footerSize' | 'otherAxisSize';

const legendHarness = vi.hoisted(() => {
    const listeners = new Map<SignalName, Set<() => void>>();
    return {
        listeners,
        subscribeCount: 0,
        unsubscribeCount: 0,
        contentLength: 560,
        clientWidth: 800,
        clientHeight: 400,
        clientWidthReads: 0,
        clientHeightReads: 0,
        lastProps: null as any,
        reset() {
            listeners.clear();
            this.subscribeCount = 0;
            this.unsubscribeCount = 0;
            this.contentLength = 560;
            this.clientWidth = 800;
            this.clientHeight = 400;
            this.clientWidthReads = 0;
            this.clientHeightReads = 0;
            this.lastProps = null;
        },
        emit(signal: SignalName) {
            const set = listeners.get(signal);
            if (!set) return;
            for (const cb of [...set]) cb();
        },
    };
});

vi.mock('react-native', async () => {
    const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeWebMock({
        Platform: {
            OS: 'web',
            select: (options: any) => options?.web ?? options?.default,
        },
    });
});

vi.mock('@legendapp/list/react-native', () => {
    const scrollableNode = {
        get clientWidth() {
            legendHarness.clientWidthReads += 1;
            return legendHarness.clientWidth;
        },
        get clientHeight() {
            legendHarness.clientHeightReads += 1;
            return legendHarness.clientHeight;
        },
    };
    const LegendList = React.forwardRef((props: any, ref: any) => {
        legendHarness.lastProps = props;
        React.useImperativeHandle(ref, () => ({
            scrollToIndex: vi.fn(),
            scrollToOffset: vi.fn(),
            scrollToEnd: vi.fn(),
            clearCaches: vi.fn(),
            getScrollableNode: () => scrollableNode,
            getNativeScrollRef: () => scrollableNode,
            getState: () => ({
                contentLength: legendHarness.contentLength,
                listen: (signal: SignalName, cb: () => void) => {
                    legendHarness.subscribeCount += 1;
                    let set = legendHarness.listeners.get(signal);
                    if (!set) {
                        set = new Set();
                        legendHarness.listeners.set(signal, set);
                    }
                    set.add(cb);
                    return () => {
                        legendHarness.unsubscribeCount += 1;
                        set!.delete(cb);
                    };
                },
            }),
        }), []);
        return React.createElement('LegendList', props);
    });
    return { LegendList };
});

const { VirtualizedList } = await import('../VirtualizedList');

type Row = Readonly<{ id: string }>;
const rows: readonly Row[] = [{ id: 'a' }, { id: 'b' }];

describe('W64-WEB-FLAMES-B legendListBackend publishSize cost contract', () => {
    beforeEach(() => {
        legendHarness.reset();
    });

    afterEach(() => {
        standardCleanup();
    });

    it('avoids forced clientWidth reads on totalSize ticks & callback churn, deduplicates sizes, and skips ref attachment when itemsRole is unset', async () => {
        const published: Array<readonly [number, number]> = [];

        const renderElement = (tick: number) => (
            <VirtualizedList<Row>
                data={rows}
                extraData={tick}
                keyExtractor={(item) => item.id}
                onContentSizeChange={(w, h) => {
                    published.push([w, h]);
                }}
                renderItem={({ item }) => React.createElement('View', { testID: `row-${item.id}` })}
            />
        );

        const screen = await renderScreen(renderElement(0));
        expect(published).toEqual([[800, 560]]);
        expect(legendHarness.clientWidthReads).toBe(1);
        expect(legendHarness.subscribeCount).toBe(4);
        expect(legendHarness.unsubscribeCount).toBe(0);

        // 1. 10 parent re-renders with fresh inline `onContentSizeChange` identity must NOT re-subscribe or read `clientWidth`.
        for (let tick = 1; tick <= 10; tick += 1) {
            await screen.update(renderElement(tick));
        }
        expect(legendHarness.subscribeCount).toBe(4);
        expect(legendHarness.unsubscribeCount).toBe(0);
        expect(legendHarness.clientWidthReads).toBe(1);
        expect(published).toHaveLength(1);

        // 2. 100 `totalSize` / `headerSize` / `footerSize` layout ticks (simulating 400-row transcript measurement):
        //    must publish new heights WITHOUT forcing synchronous `clientWidth` layout reads!
        for (let i = 1; i <= 100; i += 1) {
            legendHarness.contentLength = 560 + i * 20;
            legendHarness.emit(i % 10 === 0 ? 'footerSize' : 'totalSize');
        }
        expect(legendHarness.clientWidthReads).toBe(1);
        expect(published.at(-1)).toEqual([800, 2560]);

        // 3. Duplicate unchanged `(width, height)` tick must NOT emit a redundant `onContentSizeChange`.
        const countBeforeDup = published.length;
        legendHarness.emit('totalSize');
        legendHarness.emit('headerSize');
        expect(published.length).toBe(countBeforeDup);

        // 4. Correctness control: real `otherAxisSize` viewport resize MUST re-read `clientWidth` and publish the updated width!
        legendHarness.clientWidth = 1024;
        legendHarness.emit('otherAxisSize');
        expect(legendHarness.clientWidthReads).toBe(2);
        expect(published.at(-1)).toEqual([1024, 2560]);

        // 5. Without `itemsRole`, web cell wrapper must omit `ref` and share a hoisted static `style` reference.
        const cellA = legendHarness.lastProps.renderItem({ item: rows[0], index: 0 });
        const cellB = legendHarness.lastProps.renderItem({ item: rows[1], index: 1 });
        expect(cellA.ref ?? cellA.props.ref).toBeUndefined();
        expect(cellA.props.style).toBe(cellB.props.style);

        await screen.unmount();
    });
});
