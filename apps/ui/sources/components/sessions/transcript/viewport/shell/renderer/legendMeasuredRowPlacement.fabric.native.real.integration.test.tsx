import * as React from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import * as LegendNative from '@legendapp/list/react-native';
import { LegendList, type LegendListRef } from '@legendapp/list/react-native';
import { Platform, View } from 'react-native';

import {
    assertShippedNativeLegendRuntime,
    createShippedNativeNodeMock,
    readShippedNativeModuleFacts,
} from '@/dev/testkit/legend/shippedNativeLegendRuntime';

const ROW_HEIGHT = 100;
const VIEWPORT_HEIGHT = 500;
const WIDTH = 730;
const THINKING_INDEX = 15;
const DATA = Object.freeze(Array.from({ length: 40 }, (_, index) => Object.freeze({ id: `row-${index}` })));
type Row = typeof DATA[number];

function findRowId(child: unknown): string | undefined {
    if (Array.isArray(child)) {
        for (const element of child) {
            const id = findRowId(element);
            if (id !== undefined) return id;
        }
    }
    if (!React.isValidElement<{ children?: React.ReactNode; testID?: string }>(child)) return;
    return child.props.testID ?? findRowId(child.props.children);
}

it.each([false, true])('keeps parked native rows contiguous during local resizing (version changed: %s)', async (changeVersion) => {
    vi.useFakeTimers();
    const nodes = createShippedNativeNodeMock({ rowHeight: ROW_HEIGHT, viewportHeight: VIEWPORT_HEIGHT, width: WIDTH });
    const streamIndex = THINKING_INDEX + 1;
    const id = DATA[THINKING_INDEX].id;
    const replyId = DATA[streamIndex].id;
    const replyHeight = 3_900;
    const heights = new Map<string, number>([[replyId, replyHeight]]);
    const versions = new Map<string, number>();
    const heightOf = (id: string) => heights.get(id) ?? ROW_HEIGHT;
    const list = React.createRef<LegendListRef>();
    let renderer: ReactTestRenderer | null = null;
    try {
        const element = (
            <LegendList
                data={DATA}
                drawDistance={0}
                estimatedItemSize={ROW_HEIGHT}
                getEstimatedItemSize={(item: Row) => heightOf(item.id)}
                getItemSizeVersion={(item: Row) => versions.get(item.id) ?? 0}
                keyExtractor={(item: Row) => item.id}
                maintainVisibleContentPosition={{ data: true, size: true }}
                recycleItems={false}
                ref={list}
                renderItem={({ item }: { item: Row }) => <View testID={item.id} />}
            />
        );
        await act(async () => {
            renderer = create(element, {
                createNodeMock: (node) => {
                    const props = node.props;
                    const id = props && typeof props === 'object' && 'children' in props
                        ? findRowId(props.children)
                        : undefined;
                    return id === undefined ? nodes.createNodeMock(node) : {
                        measure: (callback: (x: number, y: number, width: number, height: number) => void) => {
                            callback(0, 0, WIDTH, heightOf(id));
                        },
                        setNativeProps: () => {},
                    };
                },
            });
        });
        if (renderer === null) throw new Error('Legend mount did not run');
        const screen: ReactTestRenderer = renderer;
        const scroller = screen.root.findByType('ScrollView' as never);
        await act(async () => {
            scroller.props.onLayout({ nativeEvent: { layout: { height: VIEWPORT_HEIGHT, width: WIDTH, x: 0, y: 0 } } });
        });
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        assertShippedNativeLegendRuntime(screen, readShippedNativeModuleFacts(LegendNative, Platform));
        await act(async () => {
            scroller.props.onScroll({
                nativeEvent: {
                    contentOffset: { x: 0, y: THINKING_INDEX * ROW_HEIGHT },
                    contentSize: { height: list.current!.getState().contentLength, width: WIDTH },
                    layoutMeasurement: { height: VIEWPORT_HEIGHT, width: WIDTH },
                },
            });
        });
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });

        const rowView = (index: number) => screen.root.findByProps({ testID: DATA[index].id });
        const layout = (index: number) => {
            // Deliver the host onLayout emitted by Fabric for the mounted container.
            let node: ReactTestInstance | null = rowView(index).parent;
            while (node && typeof node.props.onLayout !== 'function') node = node.parent;
            if (node === null) throw new Error('No mounted Legend row container');
            node.props.onLayout({
                nativeEvent: { layout: { height: heightOf(DATA[index].id), width: WIDTH, x: 0, y: 0 } },
            });
        };
        const assertContiguous = () => {
            const state = list.current!.getState();
            expect(state.data).toBe(DATA);
            expect(state.startBuffered).toBeGreaterThan(0);
            expect(rowView(THINKING_INDEX)).toBeDefined();
            expect(rowView(THINKING_INDEX + 1)).toBeDefined();
            const mounted = DATA.map((row, index) => (
                screen.root.findAllByProps({ testID: row.id }).length > 0 ? index : -1
            )).filter((index) => index >= 0);
            const adjacent = mounted.filter((index) => mounted.includes(index + 1));
            expect(adjacent.map((index) => ({
                row: index,
                delta: state.positionAtIndex(index + 1)! - state.positionAtIndex(index)! - heightOf(DATA[index].id),
            }))).toEqual(adjacent.map((index) => ({ row: index, delta: 0 })));
        };
        assertContiguous();
        let revision = 0;
        const resize = (height: number) => {
            heights.set(id, height);
            if (changeVersion) versions.set(id, ++revision);
            layout(THINKING_INDEX);
        };
        for (const height of [194, ROW_HEIGHT]) {
            await act(async () => { resize(height); });
            await act(async () => { await vi.runOnlyPendingTimersAsync(); });
            expect(list.current!.getState().sizes.get(id)).toBe(height);
            assertContiguous();
        }

        await act(async () => {
            resize(194);
            resize(ROW_HEIGHT);
            heights.set(replyId, replyHeight + 60);
            layout(streamIndex);
        });
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(list.current!.getState().sizes.get(id)).toBe(ROW_HEIGHT);
        expect(list.current!.getState().sizes.get(replyId)).toBe(replyHeight + 60);
        assertContiguous();

        await act(async () => {
            resize(194);
            heights.set(replyId, replyHeight + 120);
            layout(streamIndex);
        });
        await act(async () => { await vi.runOnlyPendingTimersAsync(); });
        expect(list.current!.getState().sizes.get(id)).toBe(194);
        expect(list.current!.getState().sizes.get(replyId)).toBe(replyHeight + 120);
        assertContiguous();
    } finally {
        if (renderer !== null) await act(async () => { renderer?.unmount(); });
        vi.useRealTimers();
    }
});
