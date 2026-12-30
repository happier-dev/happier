import * as React from 'react';
import { StyleSheet, type ViewStyle } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import Yoga from 'yoga-layout';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderScreen, standardCleanup } from '@/dev/testkit';

import { VitalsMeta, VitalsTile, VitalsTileOpenContext, VitalsValue, VitalsTileRoomContext, type VitalsTileRoom } from './VitalsSheet';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock());
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

afterEach(() => { standardCleanup(); });

describe('a Vitals tile that opens its machine page', () => {
    it('opens from its title, leaving the chart and disclosures as their own controls (final-acceptance 9)', async () => {
        const onOpen = vi.fn();
        const screen = await renderScreen(
            <VitalsTileOpenContext.Provider value={{ onOpen, accessibilityLabel: 'Open CPU' }}>
                <VitalsTile testID="tile" label="CPU" value={null}>
                    <React.Fragment>{'chart'}</React.Fragment>
                </VitalsTile>
            </VitalsTileOpenContext.Provider>,
        );
        await screen.pressByTestIdAsync('tile.open');
        expect(onOpen).toHaveBeenCalledTimes(1);
        // The open control holds the title only: the body's own buttons are never nested in it.
        const open = screen.findByTestId('tile.open')!;
        expect(open.findAll(node => Array.isArray(node.children) && node.children.includes('chart'))).toHaveLength(0);
        expect(screen.root.findAll(node => Array.isArray(node.children) && node.children.includes('chart')).length).toBeGreaterThan(0);
        await screen.unmount();
    });

    it('opens from its figure when its host already names it, drawing no label of its own', async () => {
        const onOpen = vi.fn();
        const room: VitalsTileRoom = { layout: 'stack', instruments: 'primary', chartMaximum: false, inset: false, chart: 'plot', fill: false, title: false };
        const screen = await renderScreen(
            <VitalsTileRoomContext.Provider value={room}>
                <VitalsTileOpenContext.Provider value={{ onOpen, accessibilityLabel: 'Open CPU' }}>
                    <VitalsTile testID="tile" label="CPU" value={<React.Fragment>{'12%'}</React.Fragment>}>
                        <React.Fragment>{'chart'}</React.Fragment>
                    </VitalsTile>
                </VitalsTileOpenContext.Provider>
            </VitalsTileRoomContext.Provider>,
        );
        const said = (text: string) => screen.root.findAll(node => Array.isArray(node.children) && node.children.includes(text));
        expect(said('CPU')).toHaveLength(0);
        await screen.pressByTestIdAsync('tile.open');
        expect(onOpen).toHaveBeenCalledTimes(1);
        expect(screen.findByTestId('tile.open')!.findAll(node => Array.isArray(node.children) && node.children.includes('12%')).length).toBeGreaterThan(0);
        // The chart stays outside the open control.
        expect(screen.findByTestId('tile.open')!.findAll(node => Array.isArray(node.children) && node.children.includes('chart'))).toHaveLength(0);
        await screen.unmount();
    });
});

// Supply intrinsic text measurements at the platform boundary and lay out the real tile tree with Yoga.
it('keeps a Memory total at the top when it fits and moves it below the reading at large text size', async () => {
    const screen = await renderScreen(
        <VitalsTile testID="memory" label="Arbeitsspeicher" meta={<VitalsMeta>499 GiB</VitalsMeta>}
            value={<VitalsValue value="17.5" unit="GiB" />} />,
    );
    const tile = screen.findHostByTestId('memory')!;
    const widths: Record<string, number> = { Arbeitsspeicher: 155, '499 GiB': 81, '17.5': 90, GiB: 39 };

    function measure(scale: number) {
        const textNodes = new Map<string, ReturnType<typeof Yoga.Node.create>>();
        function build(host: ReactTestInstance) {
            const node = Yoga.Node.create();
            const style: ViewStyle = StyleSheet.flatten(host.props.style) ?? {};
            if (style.flexDirection === 'row') node.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
            if (style.flexWrap === 'wrap') node.setFlexWrap(Yoga.WRAP_WRAP);
            if (typeof style.flexShrink === 'number') node.setFlexShrink(style.flexShrink);
            if (typeof style.minHeight === 'number') node.setMinHeight(style.minHeight);
            if (typeof style.marginTop === 'number') node.setMargin(Yoga.EDGE_TOP, style.marginTop);
            if (typeof style.gap === 'number') node.setGap(Yoga.GUTTER_ALL, style.gap);
            if (typeof style.columnGap === 'number') node.setGap(Yoga.GUTTER_COLUMN, style.columnGap);
            if (style.marginLeft === 'auto') node.setMarginAuto(Yoga.EDGE_LEFT);
            if (style.maxWidth === '100%') node.setMaxWidthPercent(100);
            const text = host.children.find(child => typeof child === 'string');
            if (text !== undefined) {
                textNodes.set(text, node);
                node.setMeasureFunc(() => ({ width: widths[text]! * scale, height: 18 * scale }));
            } else {
                function addChildren(parent: ReactTestInstance) {
                    for (const child of parent.children) {
                        if (typeof child === 'string') continue;
                        if (typeof child.type === 'string') node.insertChild(build(child), node.getChildCount());
                        else addChildren(child);
                    }
                }
                addChildren(host);
            }
            return node;
        }
        const layout = build(tile);
        try {
            // 390 px viewport with two Overview tiles and the existing content insets.
            layout.calculateLayout(178, undefined, Yoga.DIRECTION_LTR);
            const top = (node: ReturnType<typeof Yoga.Node.create>): number =>
                node.getComputedTop() + (node.getParent() ? top(node.getParent()!) : 0);
            const total = textNodes.get('499 GiB')!;
            return { totalTop: top(total), totalWidth: total.getComputedWidth(),
                labelTop: top(textNodes.get('Arbeitsspeicher')!), readingTop: top(textNodes.get('17.5')!) };
        } finally {
            layout.freeRecursive();
        }
    }

    const normal = measure(0.5);
    expect(normal.totalTop).toBe(normal.labelTop);
    const large = measure(1);
    expect.soft(large.totalTop).toBeGreaterThan(large.readingTop);
    expect(large.totalWidth).toBe(81);
    await screen.unmount();
});
