import { HappierStack } from '@happier-dev/plugin-ui/presentation';
import * as React from 'react';
import { View } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { renderScreen } from '@/dev/testkit';
import { layOutNative, nativeBox, type NativeLayoutBox } from '@/dev/testkit/render/layOutNative';

vi.mock('react-native', async () => {
    const { createReactNativeNativeMock } = await import('@/dev/testkit/mocks/reactNative');
    return createReactNativeNativeMock({ platformOS: 'android' });
});

const { SurfaceStateCard } = await import('./SurfaceStateCard');

const PAGE = { width: 390, height: 700 };
const LINE_HEIGHT = 20;

/** Lays the rendered host views out in a page of a fixed size. */
function layOutPage(root: ReactTestInstance): (testID: string) => NativeLayoutBox {
    const boxes = layOutNative(root, { page: PAGE, lineHeight: LINE_HEIGHT, characterWidth: 7 });
    return testID => nativeBox(boxes, testID);
}

const bottom = (box: NativeLayoutBox) => box.top + box.height;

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
        expect(at('state')).toMatchObject({ top: 0, height: PAGE.height });
        const inner = at('state-card');
        expect(Math.abs(inner.top + inner.height / 2 - PAGE.height / 2)).toBeLessThanOrEqual(1);
    });
});
