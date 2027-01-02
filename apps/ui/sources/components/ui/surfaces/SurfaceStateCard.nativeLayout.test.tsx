import { HappierStack } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { StyleSheet, View, type ViewStyle } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import Yoga, { type Node } from 'yoga-layout';

import { renderScreen } from '@/dev/testkit';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});

const { SurfaceStateCard } = await import('./SurfaceStateCard');

const PAGE = { width: 390, height: 700 };
const LINE_HEIGHT = 20;
const CHARACTER_WIDTH = 7;

type Box = Readonly<{ top: number; height: number }>;
type Length = number | `${number}%`;

function textOf(node: ReactTestInstance | string): string {
    return typeof node === 'string' ? node : node.children.map(textOf).join('');
}

function applyStyle(node: Node, style: ViewStyle) {
    const length = (value: unknown, set: (value: Length) => void) => {
        if (typeof value === 'number' || (typeof value === 'string' && value.endsWith('%'))) set(value as Length);
    };
    length(style.width, value => node.setWidth(value));
    length(style.height, value => node.setHeight(value));
    length(style.minWidth, value => node.setMinWidth(value));
    length(style.minHeight, value => node.setMinHeight(value));
    length(style.maxWidth, value => node.setMaxWidth(value));
    length(style.maxHeight, value => node.setMaxHeight(value));
    if (typeof style.flex === 'number') node.setFlex(style.flex);
    if (typeof style.flexGrow === 'number') node.setFlexGrow(style.flexGrow);
    if (typeof style.flexShrink === 'number') node.setFlexShrink(style.flexShrink);
    if (style.flexBasis === 'auto') node.setFlexBasisAuto();
    else length(style.flexBasis, value => node.setFlexBasis(value));
    if (style.flexDirection === 'row') node.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
    if (style.flexWrap === 'wrap') node.setFlexWrap(Yoga.WRAP_WRAP);
    if (style.position === 'absolute') node.setPositionType(Yoga.POSITION_TYPE_ABSOLUTE);
    if (style.justifyContent === 'center') node.setJustifyContent(Yoga.JUSTIFY_CENTER);
    const align = {
        center: Yoga.ALIGN_CENTER, stretch: Yoga.ALIGN_STRETCH,
        'flex-start': Yoga.ALIGN_FLEX_START, 'flex-end': Yoga.ALIGN_FLEX_END,
    };
    if (style.alignItems && style.alignItems in align) node.setAlignItems(align[style.alignItems as keyof typeof align]);
    if (style.alignSelf && style.alignSelf in align) node.setAlignSelf(align[style.alignSelf as keyof typeof align]);
    if (typeof style.gap === 'number') node.setGap(Yoga.GUTTER_ALL, style.gap);
    for (const [edge, padding, margin] of [
        [Yoga.EDGE_ALL, style.padding, style.margin],
        [Yoga.EDGE_HORIZONTAL, style.paddingHorizontal, style.marginHorizontal],
        [Yoga.EDGE_VERTICAL, style.paddingVertical, style.marginVertical],
        [Yoga.EDGE_TOP, style.paddingTop, style.marginTop],
        [Yoga.EDGE_BOTTOM, style.paddingBottom, style.marginBottom],
        [Yoga.EDGE_LEFT, style.paddingLeft, style.marginLeft],
        [Yoga.EDGE_RIGHT, style.paddingRight, style.marginRight],
    ] as const) {
        if (typeof padding === 'number') node.setPadding(edge, padding);
        if (typeof margin === 'number') node.setMargin(edge, margin);
    }
}

/** Lays the rendered host views out with Yoga, the engine phones use, in a page of a fixed size. */
function layOutPage(root: ReactTestInstance): (testID: string) => Box {
    const config = Yoga.Config.create();
    // React Native lays out with these compatibility rules.
    config.setErrata(Yoga.ERRATA_ALL);
    const nodes = new Map<string, Node>();
    const hosts = (instance: ReactTestInstance): Node[] =>
        instance.children.flatMap(child => typeof child === 'string' ? [] : build(child));
    const build = (instance: ReactTestInstance): Node[] => {
        if (typeof instance.type !== 'string') return hosts(instance);
        const node = Yoga.Node.createWithConfig(config);
        const { style, testID } = instance.props;
        applyStyle(node, StyleSheet.flatten(typeof style === 'function' ? style({ pressed: false }) : style) ?? {});
        if (typeof testID === 'string') nodes.set(testID, node);
        if (String(instance.type) === 'Text') {
            // The platform's text measurement is the boundary: words wrap, and take no more height than they are offered.
            const natural = textOf(instance).length * CHARACTER_WIDTH;
            node.setMeasureFunc((width, widthMode, height, heightMode) => {
                const used = widthMode === Yoga.MEASURE_MODE_UNDEFINED ? natural : Math.min(natural, width);
                const lines = Math.ceil(natural / Math.max(used, 1)) * LINE_HEIGHT;
                return { width: used, height: heightMode === Yoga.MEASURE_MODE_UNDEFINED ? lines : Math.min(lines, height) };
            });
            return [node];
        }
        hosts(instance).forEach((child, index) => node.insertChild(child, index));
        return [node];
    };

    const page = Yoga.Node.createWithConfig(config);
    page.setWidth(PAGE.width);
    page.setHeight(PAGE.height);
    build(root).forEach((child, index) => page.insertChild(child, index));
    page.calculateLayout(PAGE.width, PAGE.height, Yoga.DIRECTION_LTR);
    const boxes = new Map([...nodes].map(([testID, node]): [string, Box] => {
        let top = 0;
        for (let at: Node | null = node; at; at = at.getParent()) top += at.getComputedTop();
        return [testID, { top, height: node.getComputedHeight() }];
    }));
    page.freeRecursive();
    config.free();
    return testID => {
        const box = boxes.get(testID);
        if (!box) throw new Error(`Nothing laid out as ${testID}: ${[...boxes.keys()].join(', ')}`);
        return box;
    };
}

const bottom = (box: Box) => box.top + box.height;

const card = (size?: 'pane' | 'phone') => (
    <SurfaceStateCard
        testID="state"
        kind="unavailable"
        size={size}
        title="Couldn’t read active_subscriptions"
        reason="The database did not answer. Check that it is running and that this computer can reach it."
        action={{ label: 'Try again', onPress: () => {} }}
        diagnosticCode="database_unreachable"
    />
);

describe('SurfaceStateCard native layout', () => {
    it.each([undefined, 'pane', 'phone'] as const)('keeps its words above its action under a page header (size %s)', async (size) => {
        const screen = await renderScreen(
            <HappierStack grow>
                <HappierStack gap={12}>
                    <View testID="header" style={{ height: 200 }} />
                    {card(size)}
                </HappierStack>
            </HappierStack>,
        );
        const closed = layOutPage(screen.root);
        // A sized state opens with its scene, an unsized one with its icon.
        const picture = closed(size ? 'state-scene' : 'state-icon');
        expect(closed('state-title').height).toBeGreaterThanOrEqual(LINE_HEIGHT);
        expect(closed('state-reason').height).toBeGreaterThanOrEqual(LINE_HEIGHT * 2);
        expect(picture.top).toBeGreaterThanOrEqual(bottom(closed('header')));
        expect(closed('state-title').top).toBeGreaterThanOrEqual(bottom(picture));
        expect(closed('state-reason').top).toBeGreaterThanOrEqual(bottom(closed('state-title')));
        expect(closed('state-action').top).toBeGreaterThanOrEqual(bottom(closed('state-reason')));
        expect(closed('state-details-toggle').top).toBeGreaterThanOrEqual(bottom(closed('state-action')));

        await screen.pressByTestIdAsync('state-details-toggle');
        const open = layOutPage(screen.root);
        expect(open('state-details-code').height).toBeGreaterThanOrEqual(LINE_HEIGHT);
        expect(open('state-details-code').top).toBeGreaterThanOrEqual(bottom(open('state-details-toggle')));
        expect(bottom(open('state'))).toBeGreaterThanOrEqual(bottom(open('state-details-code')));
    });

    it('still fills a page of its own and stands in its middle', async () => {
        const screen = await renderScreen(card());
        const at = layOutPage(screen.root);
        expect(at('state')).toEqual({ top: 0, height: PAGE.height });
        const inner = at('state-card');
        expect(Math.abs(inner.top + inner.height / 2 - PAGE.height / 2)).toBeLessThanOrEqual(1);
    });
});
