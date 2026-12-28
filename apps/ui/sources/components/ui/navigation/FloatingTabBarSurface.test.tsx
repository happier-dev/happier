import * as React from 'react';
import { describe, expect, it, vi } from 'vitest';
import Yoga from 'yoga-layout';

import { installNavigationCommonModuleMocks } from './navigationTestHelpers';
import { renderScreen } from '@/dev/testkit';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

installNavigationCommonModuleMocks({
    storage: async (importOriginal) => await importOriginal(),
    reactNative: async () => {
        const { createReactNativeWebMock } = await import('@/dev/testkit/mocks/reactNative');
        return createReactNativeWebMock({
            View: ({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) =>
                React.createElement('View', props, children),
        });
    },
});

vi.mock('expo-blur', () => ({
    BlurView: ({ children, ...props }: React.PropsWithChildren<Record<string, unknown>>) =>
        React.createElement('BlurView', props, children),
}));

function mergedStyle(style: unknown): Record<string, unknown> {
    const styles = Array.isArray(style) ? style.flat(Infinity) : [style];
    return Object.assign(
        {},
        ...styles.filter((value): value is Record<string, unknown> => Boolean(value) && typeof value === 'object'),
    );
}

type TestNode = Readonly<{ props: Record<string, any>; parent: TestNode | null; findAllByType: (type: never) => unknown[] }>;

/** The row the accessory sits in: its nearest ancestor laid out as a row. */
function findAccessoryRow(root: { findByType: (type: never) => TestNode }): TestNode {
    let node: TestNode | null = root.findByType('TrailingAccessory' as never).parent;
    while (node && mergedStyle(node.props.style).flexDirection !== 'row') node = node.parent;
    return node!;
}

describe('FloatingTabBarSurface', () => {
    it('constrains the bar inside the positioner when no accessory is provided', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');

        const screen = await renderScreen(
            <FloatingTabBarSurface bottomInset={0} testID="tab-bar-surface">
                {React.createElement('TabRow')}
            </FloatingTabBarSurface>,
        );

        // The bar can shrink-wrap, but a wide tab row must remain inside the positioner's
        // available width. Query the public surface identity rather than GlassPanel's internals.
        const bar = screen.findHostByTestId('tab-bar-surface');
        expect(bar).not.toBeNull();
        let bounds = bar?.parent ?? null;
        while (bounds && (typeof bounds.type !== 'string' || mergedStyle(bounds.props.style).maxWidth !== '100%')) {
            bounds = bounds.parent;
        }
        expect(bounds).not.toBeNull();
        const positioner = screen.root.findAll((node) => typeof node.type === 'string' && node.props.pointerEvents === 'box-none')[0];
        let parentHost = bounds?.parent ?? null;
        while (parentHost && typeof parentHost.type !== 'string') parentHost = parentHost.parent;
        expect(parentHost).toBe(positioner);
        expect(bounds?.findAll((node) => typeof node.type === 'string' && node.props.testID === 'tab-bar-surface')).toEqual([bar]);
        expect(mergedStyle(bounds?.props.style).maxWidth).toBe('100%');
    });

    // Four tabs and More beside the "+", icons only at the regular bar: 36-tall, 50-wide tabs in a 44-tall bar.
    // The "+" holds the right gutter; the bar takes the room left of it (placement: the webLayout test).
    it.each([
        { windowWidth: 430, expected: 50 },
        { windowWidth: 390, expected: 50 },
        { windowWidth: 360, expected: 50 },
    ])('gives each of five slots what the accessory row leaves at $windowWidth', async ({ windowWidth, expected }) => {
        const { resolveFloatingTabBarAccessorySlotWidth } = await import('./FloatingTabBarSurface');

        const width = resolveFloatingTabBarAccessorySlotWidth({ windowWidth, maxWidth: 800, accessorySize: 36, slots: 5, tabMinWidth: 50 });

        expect(width).toBe(expected);
        // The bar, 8, then a "+" as tall as the bar still fit inside the gutters.
        expect(16 + (width * 5 + 8) + 8 + 44 + 16).toBeLessThanOrEqual(windowWidth);
    });

    it('stretches the accessory row so the accessory cannot change the measured bar height', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');

        const screen = await renderScreen(
            <FloatingTabBarSurface
                bottomInset={0}
                testID="tab-bar-surface"
                trailingAccessory={React.createElement('TrailingAccessory')}
            >
                {React.createElement('TabRow')}
            </FloatingTabBarSurface>,
        );

        // The accessory is sized BY the row rather than sizing it: the chrome host publishes this
        // height into `SessionCockpitChromeRegistry`, and list padding, the composer reservation
        // and the selection action bar all read it back.
        const row = findAccessoryRow(screen.tree.root);
        const rowStyle = mergedStyle(row.props.style);
        expect(rowStyle.flexDirection).toBe('row');
        expect(rowStyle.alignItems).toBe('stretch');
        expect(rowStyle.paddingVertical ?? 0).toBe(0);
    });

    // The accessory is a square as tall as the bar. `aspectRatio` alone cannot size it on web: a row
    // item's stretched height is not definite there, so Chromium drew the "+" at its content width
    // (a 26x26 circle in a 26x44 shadow).
    it('sizes the accessory as a square of the bar height', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');
        const { act } = await import('react-test-renderer');

        const screen = await renderScreen(
            <FloatingTabBarSurface
                bottomInset={0}
                testID="tab-bar-surface"
                trailingAccessory={React.createElement('TrailingAccessory')}
            >
                {React.createElement('TabRow')}
            </FloatingTabBarSurface>,
        );
        // The bar's cell reports its laid-out height.
        const measured = screen.tree.root.findAll((node) => typeof node.props.onLayout === 'function'
            && node.findAll((child) => child.props.testID === 'tab-bar-surface').length > 0);
        expect(measured.length).toBeGreaterThan(0);
        await act(async () => {
            measured[measured.length - 1]!.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 200, height: 44 } } });
        });

        const row = findAccessoryRow(screen.tree.root);
        const cells = (row as unknown as { children: TestNode[] }).children;
        const trailing = mergedStyle(cells[cells.length - 1]!.props.style);
        expect(trailing.width).toBe(44);
        expect(cells[cells.length - 1]!.findAllByType('TrailingAccessory' as never)).toHaveLength(1);
        // A sibling capsule beside the bar, never a tab: creating a session is not a navigation
        // destination and must never take the active-tab highlight.
        expect(screen.tree.root.findAllByType('TrailingAccessory' as never)).toHaveLength(1);
        expect(row.findAllByType('TabRow' as never)).toHaveLength(1);
    });

    // The review bar and the File page's tools stretch: the frame sets a width only, so a phone's layout must
    // take the capsule's height from its controls. Android showed an 8 px strip of Discard and Keep.
    it('keeps the height of its controls when it spans the gutters', async () => {
        const { FloatingTabBarSurface } = await import('./FloatingTabBarSurface');
        const screen = await renderScreen(
            <FloatingTabBarSurface bottomInset={0} testID="tab-bar-surface" stretch>
                {React.createElement('Controls')}
            </FloatingTabBarSurface>,
        );
        const surface = screen.tree.root.findAll((node) => typeof node.type === 'string' && node.props.testID === 'tab-bar-surface')[0]!;
        const style = mergedStyle(surface.props.style);

        // Under a screen of a set height, as in the App: that is where a zero basis counts.
        const page = Yoga.Node.create();
        const seat = Yoga.Node.create();
        const frame = Yoga.Node.create();
        const panel = Yoga.Node.create();
        const controls = Yoga.Node.create();
        try {
            page.setWidth(390);
            page.setHeight(800);
            seat.setFlexShrink(0);
            page.insertChild(seat, 0);
            seat.insertChild(frame, 0);
            frame.setWidthPercent(100);
            if (typeof style.flex === 'number') panel.setFlex(style.flex);
            if (typeof style.flexGrow === 'number') panel.setFlexGrow(style.flexGrow);
            if (typeof style.flexShrink === 'number') panel.setFlexShrink(style.flexShrink);
            if (style.flexBasis !== undefined) panel.setFlexBasis(style.flexBasis as number | 'auto');
            controls.setHeight(52);
            panel.insertChild(controls, 0);
            frame.insertChild(panel, 0);
            page.calculateLayout(undefined, undefined, Yoga.DIRECTION_LTR);
            expect(panel.getComputedHeight()).toBe(52);
            // A frame with its own height is still filled.
            frame.setHeight(80);
            page.calculateLayout(undefined, undefined, Yoga.DIRECTION_LTR);
            expect(panel.getComputedHeight()).toBe(80);
        } finally {
            page.freeRecursive();
        }
    });
});
