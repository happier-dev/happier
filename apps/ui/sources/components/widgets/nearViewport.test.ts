import { describe, expect, it } from 'vitest';

import {
    createExactWidgetViewportTracker,
    createNearViewportTracker,
    createScrollViewNearViewportTracker,
    isSpanNearViewport,
    quantizeScrollOffset,
    resolveNearViewportWindow,
} from './nearViewport';

function scrollTo(tracker: ReturnType<typeof createNearViewportTracker>, y: number) {
    tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } } as never);
}

describe('near-viewport window', () => {
    it('publishes exact visible demand without advancing the quantized prebuild window', () => {
        const tracker = createNearViewportTracker({ quantum: 100, initialViewportHeight: 800 });
        expect(tracker.getVisibleWindow()).toBeNull();
        tracker.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 800 } } } as never);
        let visibleNotifications = 0;
        let prebuildNotifications = 0;
        const release = tracker.subscribeVisibleWindow(() => { visibleNotifications += 1; });
        tracker.subscribe(() => { prebuildNotifications += 1; });
        scrollTo(tracker, 40);
        scrollTo(tracker, 40);
        scrollTo(tracker, 99);
        expect(tracker.getVisibleWindow()).toEqual({ top: 99, bottom: 899 });
        expect(tracker.getWindow()).toEqual({ top: -800, bottom: 1700 });
        expect(visibleNotifications).toBe(2);
        expect(prebuildNotifications).toBe(0);
        release();
        scrollTo(tracker, 100);
        expect(visibleNotifications).toBe(2);
        expect(prebuildNotifications).toBe(1);
    });
    it('publishes the measured exact viewport once at a bucket crossing and on each independent layout change', async () => {
        const tracker = createNearViewportTracker({ quantum: 100, initialViewportHeight: 800 });
        const exact = createExactWidgetViewportTracker(tracker);
        tracker.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 800 } } } as never);
        scrollTo(tracker, 99);
        const samples: Array<readonly [number | undefined, number]> = [];
        const release = exact.subscribe(() => samples.push([exact.getWindow()?.top, exact.getLayoutRevision()]));
        scrollTo(tracker, 100);
        scrollTo(tracker, 100);
        expect.soft(samples).toEqual([[100, 0]]);
        tracker.invalidateLayout();
        expect.soft(samples.slice(-1)).toEqual([[100, 1]]);
        tracker.onContentSizeChange(300, 1600);
        tracker.onContentSizeChange(300, 1600);
        await Promise.resolve();
        expect.soft(samples).toEqual([[100, 0], [100, 1], [100, 2]]);
        release();
        scrollTo(tracker, 101);
        expect(samples.at(-1)).toEqual([100, 2]);
    });

    it('measures against the native inner view ref rather than its numeric native node handle', async () => {
        let offset = 0;
        const content = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(10, -100, 800, 6000) };
        const card = { measureInWindow: (callback: (x: number, y: number, width: number, height: number) => void) => callback(10, 100, 400, 260) };
        const tracker = createScrollViewNearViewportTracker({ current: {
            getInnerViewRef: () => content, getInnerViewNode: () => 42,
            scrollTo: (position: Readonly<{ y: number }>) => { offset = position.y; },
        } }, false);
        expect(await tracker.measureSpan(card)).toEqual({ top: 200, height: 260 });
        tracker.scrollToOffset?.(2000);
        expect(offset).toBe(2000);
    });
    it('uses the same demand window along a horizontal Canvas axis', () => {
        const tracker = createNearViewportTracker({ quantum: 24, initialViewportHeight: 0, axis: 'x' });
        tracker.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 200 } } } as never);
        expect(isSpanNearViewport(tracker.getWindow(), { top: 4000, height: 400 })).toBe(false);
        tracker.onScroll({ nativeEvent: { contentOffset: { x: 4000, y: 0 } } } as never);
        expect(isSpanNearViewport(tracker.getWindow(), { top: 4000, height: 400 })).toBe(true);
        expect(isSpanNearViewport(tracker.getWindow(), { top: 0, height: 400 })).toBe(false);
    });
    it('can track only the visible window for retained presentation without widget overscan', () => {
        const tracker = createNearViewportTracker({ quantum: 1, initialViewportHeight: 800, overscan: false });
        expect(isSpanNearViewport(tracker.getWindow(), { top: 0, height: 200 })).toBe(true);
        scrollTo(tracker, 201);
        expect(isSpanNearViewport(tracker.getWindow(), { top: 0, height: 200 })).toBe(false);
        scrollTo(tracker, 0);
        expect(isSpanNearViewport(tracker.getWindow(), { top: 0, height: 200 })).toBe(true);
    });
    it('keeps one viewport of overscan above and two below the quantized scroll position', () => {
        const window = resolveNearViewportWindow({ windowTopOffset: 1000, viewportHeight: 800, quantum: 100 });
        expect(window).toEqual({ top: 200, bottom: 2700 });
        // Just inside either edge, and just outside.
        expect(isSpanNearViewport(window, { top: 100, height: 101 })).toBe(true);
        expect(isSpanNearViewport(window, { top: 0, height: 199 })).toBe(false);
        expect(isSpanNearViewport(window, { top: 2700, height: 50 })).toBe(true);
        expect(isSpanNearViewport(window, { top: 2701, height: 50 })).toBe(false);
    });

    it('treats an unmeasured body by its lower-bound start, and an unknown viewport as all eligible', () => {
        const window = resolveNearViewportWindow({ windowTopOffset: 0, viewportHeight: 800, quantum: 100 });
        expect(isSpanNearViewport(window, { top: 1700 })).toBe(true);
        expect(isSpanNearViewport(window, { top: 1701 })).toBe(false);
        expect(resolveNearViewportWindow({ windowTopOffset: 0, viewportHeight: 0, quantum: 100 })).toBeNull();
        expect(isSpanNearViewport(null, { top: 99_999, height: 10 })).toBe(true);
    });

    it('quantizes a scroll so a flick advances the window once per item', () => {
        expect(quantizeScrollOffset(0, 44)).toBe(0);
        expect(quantizeScrollOffset(43.9, 44)).toBe(0);
        expect(quantizeScrollOffset(44, 44)).toBe(44);
        expect(quantizeScrollOffset(-30, 44)).toBe(0);
    });

    it('notifies its subscribers only when the quantized window actually moves', () => {
        const tracker = createNearViewportTracker({ quantum: 100, initialViewportHeight: 800 });
        let notifications = 0;
        tracker.subscribe(() => { notifications += 1; });

        scrollTo(tracker, 40);
        scrollTo(tracker, 99);
        expect(notifications).toBe(0);
        scrollTo(tracker, 100);
        expect(notifications).toBe(1);
        expect(tracker.getWindow()).toEqual({ top: -700, bottom: 1800 });

        tracker.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 400, height: 600 } } } as never);
        expect(notifications).toBe(2);
        tracker.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 500, height: 600 } } } as never);
        expect(notifications).toBe(2);
    });
});
