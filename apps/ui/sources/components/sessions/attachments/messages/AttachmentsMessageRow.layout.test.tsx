import * as React from 'react';
import { StyleSheet, type ViewStyle } from 'react-native';
import { describe, expect, it } from 'vitest';
import Yoga, { type Node } from 'yoga-layout';

import { renderScreen } from '@/dev/testkit';
import { UserMessageBubble, userMessageBubbleAlignerStyle } from '@/components/sessions/transcript/UserMessageBubble';

import { installSessionAttachmentCommonModuleMocks } from '../sessionAttachmentTestHelpers';

installSessionAttachmentCommonModuleMocks();

/** What React Native itself gives every horizontal ScrollView. */
const HORIZONTAL_SCROLL_VIEW_STYLE: ViewStyle = {
    flexGrow: 1, flexShrink: 1, flexDirection: 'row', overflow: 'scroll',
};
const SCREEN = { width: 360, height: 2000 };
const LINE_HEIGHT = 24;
const CHIP = { width: 260, height: 32 };

function applyStyle(node: Node, style: ViewStyle) {
    if (typeof style.width === 'number' || style.width === '100%') node.setWidth(style.width);
    if (typeof style.height === 'number') node.setHeight(style.height);
    if (typeof style.minHeight === 'number') node.setMinHeight(style.minHeight);
    if (typeof style.maxWidth === 'string' && style.maxWidth.endsWith('%')) {
        node.setMaxWidthPercent(Number.parseFloat(style.maxWidth));
    }
    if (typeof style.flexGrow === 'number') node.setFlexGrow(style.flexGrow);
    if (typeof style.flexShrink === 'number') node.setFlexShrink(style.flexShrink);
    if (style.flexDirection === 'row') node.setFlexDirection(Yoga.FLEX_DIRECTION_ROW);
    if (style.overflow === 'scroll') node.setOverflow(Yoga.OVERFLOW_SCROLL);
    if (style.position === 'absolute') node.setPositionType(Yoga.POSITION_TYPE_ABSOLUTE);
    if (style.alignItems === 'flex-end') node.setAlignItems(Yoga.ALIGN_FLEX_END);
    if (style.alignSelf === 'flex-end') node.setAlignSelf(Yoga.ALIGN_FLEX_END);
    if (typeof style.gap === 'number') node.setGap(Yoga.GUTTER_ALL, style.gap);
    if (typeof style.marginTop === 'number') node.setMargin(Yoga.EDGE_TOP, style.marginTop);
    if (typeof style.marginBottom === 'number') node.setMargin(Yoga.EDGE_BOTTOM, style.marginBottom);
    if (typeof style.paddingHorizontal === 'number') node.setPadding(Yoga.EDGE_HORIZONTAL, style.paddingHorizontal);
    if (typeof style.paddingVertical === 'number') node.setPadding(Yoga.EDGE_VERTICAL, style.paddingVertical);
}

describe('AttachmentsMessageRow layout', () => {
    it('makes the sent message bubble only as tall as its text and chips', async () => {
        const { AttachmentsMessageRow } = await import('./AttachmentsMessageRow');
        const screen = await renderScreen(
            <UserMessageBubble testID="user-bubble">
                <AttachmentsMessageRow
                    attachments={[{ name: 'clip.mp4', path: 'uploads/clip.mp4', mimeType: 'video/mp4', sizeBytes: 12 }]}
                />
            </UserMessageBubble>,
        );
        const bubbleView = screen.findByTestId('user-bubble');
        const container = screen.findByTestId('message-attachments-row');
        const strip = screen.findAll((node) => node.props.horizontal === true)[0];
        if (!bubbleView || !container || !strip) throw new Error('Missing message layout nodes');

        const config = Yoga.Config.create();
        config.setPointScaleFactor(0);
        // React Native lays out with these compatibility rules, and the growth only shows with them.
        config.setErrata(Yoga.ERRATA_ALL);
        const box = (style: ViewStyle, ...children: Node[]): Node => {
            const node = Yoga.Node.createWithConfig(config);
            applyStyle(node, style);
            children.forEach((child, index) => node.insertChild(child, index));
            return node;
        };

        // OS text measurement is the boundary: a message that wraps over several lines.
        const text = box({});
        text.setMeasureFunc((available, mode) => {
            const width = mode === Yoga.MEASURE_MODE_UNDEFINED ? 1750 : Math.min(1750, available);
            return { width, height: Math.ceil(1750 / width) * LINE_HEIGHT };
        });
        const attachments = box(
            StyleSheet.flatten(container.props.style),
            box(
                { ...HORIZONTAL_SCROLL_VIEW_STYLE, ...StyleSheet.flatten(strip.props.style) },
                box(StyleSheet.flatten(strip.props.contentContainerStyle), box(CHIP)),
            ),
        );
        // The native transcript places the content-sized message inside an absolute list cell.
        const bubble = box(StyleSheet.flatten(bubbleView.props.style), text, attachments);
        const aligner = box(userMessageBubbleAlignerStyle, bubble);
        const message = box({ maxWidth: '100%', alignItems: 'flex-end' }, box({ width: '100%' }, aligner));
        const list = box(SCREEN, box({ position: 'absolute', width: '100%' }, message));
        try {
            list.calculateLayout(SCREEN.width, SCREEN.height, Yoga.DIRECTION_LTR);

            const spacing = bubble.getComputedHeight() - text.getComputedHeight() - CHIP.height;
            expect(text.getComputedHeight()).toBeGreaterThan(2 * LINE_HEIGHT);
            expect(spacing).toBeGreaterThan(0);
            expect(spacing).toBeLessThan(2 * LINE_HEIGHT);
        } finally {
            list.freeRecursive();
            config.free();
            await screen.unmount();
        }
    });
});
