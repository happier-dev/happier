import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    flushWebTranscriptPostReadWrites,
    invalidateScopedWebTranscriptScrollMetrics,
    preserveWebParkedScrollRangeForElement,
    resetWebParkedScrollRangeForElement,
    resolveWebTranscriptScrollMetrics,
    retainWebTranscriptScrollMetricsForFrame,
} from './webTranscriptScrollMetrics';

class MockHTMLElement {}

function createInstrumentedScroller() {
    vi.stubGlobal('HTMLElement', MockHTMLElement);
    const events: string[] = [];
    let layoutReads = 0;
    let minHeightWrites = 0;
    let currentMinHeight = '';

    const content = Object.create(MockHTMLElement.prototype) as HTMLElement;
    const styleObj = {};
    Object.defineProperty(styleObj, 'minHeight', {
        configurable: true,
        get: () => currentMinHeight,
        set: (value: string) => {
            minHeightWrites += 1;
            currentMinHeight = value;
            events.push(`write:minHeight=${value}`);
        },
    });
    Object.defineProperty(content, 'style', { value: styleObj });

    const el = Object.create(MockHTMLElement.prototype) as HTMLElement & {
        _scrollTop: number;
        _scrollHeight: number;
        _clientHeight: number;
    };
    el._scrollTop = 120;
    el._scrollHeight = 4000;
    el._clientHeight = 800;
    Object.defineProperties(el, {
        isConnected: { get: () => true },
        firstElementChild: { get: () => content },
        scrollTop: { get: () => { layoutReads += 1; events.push('read:scrollTop'); return el._scrollTop; } },
        scrollHeight: { get: () => { layoutReads += 1; events.push('read:scrollHeight'); return el._scrollHeight; } },
        clientHeight: { get: () => { layoutReads += 1; events.push('read:clientHeight'); return el._clientHeight; } },
    });

    return {
        el,
        content,
        events,
        getLayoutReads: () => layoutReads,
        getMinHeightWrites: () => minHeightWrites,
        getMinHeight: () => currentMinHeight,
    };
}

describe('W82 U2.3 — webTranscriptScrollMetrics frame-coalesced reads & post-read minHeight batching', () => {
    afterEach(() => {
        flushWebTranscriptPostReadWrites();
        invalidateScopedWebTranscriptScrollMetrics();
        vi.unstubAllGlobals();
    });

    it('batches all same-frame reads before deferred preserveWebParkedScrollRangeForElement writes with 0 reflow interleaving', () => {
        const rafQueue: Array<() => void> = [];
        vi.stubGlobal('requestAnimationFrame', (cb: () => void) => {
            rafQueue.push(cb);
            return rafQueue.length;
        });
        vi.stubGlobal('cancelAnimationFrame', () => {});

        const scroller = createInstrumentedScroller();
        const win = globalThis.window ?? ({} as Window);

        // Callback 1 (scroll): reads once, retains for the current animation frame, queues parked minHeight write.
        const m1 = resolveWebTranscriptScrollMetrics({ root: scroller.el, scrollElement: scroller.el, win });
        expect(m1).not.toBeNull();
        retainWebTranscriptScrollMetricsForFrame(m1!);
        preserveWebParkedScrollRangeForElement(scroller.el, 120, false);

        // Callback 2 & 3 in the same frame (e.g. ResizeObserver + React effect) must NOT hit a preceding style write
        // and must reuse the frame-coalesced read (0 extra DOM layout reads).
        const m2 = resolveWebTranscriptScrollMetrics({ root: scroller.el, scrollElement: scroller.el, win });
        const m3 = resolveWebTranscriptScrollMetrics({ root: scroller.el, scrollElement: scroller.el, win });
        expect(m2).toBe(m1);
        expect(m3).toBe(m1);
        expect(scroller.getLayoutReads()).toBe(3);
        expect(scroller.getMinHeightWrites()).toBe(0);

        // Multiple parked-range updates within the same frame coalesce to 1 post-read write with the latest value.
        preserveWebParkedScrollRangeForElement(scroller.el, 180, false);
        preserveWebParkedScrollRangeForElement(scroller.el, 240, false);
        expect(scroller.getMinHeightWrites()).toBe(0);

        // Flush post-read rAF phase: all reads preceded the single coalesced style write.
        for (const cb of rafQueue.splice(0)) cb();

        expect(scroller.getMinHeightWrites()).toBe(1);
        expect(scroller.getMinHeight()).toBe('calc(100% + 240px)');
        const firstWriteIdx = scroller.events.findIndex((e) => e.startsWith('write:'));
        let lastReadIdx = -1;
        for (let i = scroller.events.length - 1; i >= 0; i -= 1) {
            if (scroller.events[i]!.startsWith('read:')) { lastReadIdx = i; break; }
        }
        expect(firstWriteIdx).toBeGreaterThan(lastReadIdx);

        // Repeating the identical value on the next frame performs 0 redundant DOM style writes.
        preserveWebParkedScrollRangeForElement(scroller.el, 240, false);
        for (const cb of rafQueue.splice(0)) cb();
        expect(scroller.getMinHeightWrites()).toBe(1);

        // After the frame boundary, reads observe live DOM geometry again.
        scroller.el._scrollTop = 360;
        const nextFrameMetrics = resolveWebTranscriptScrollMetrics({ root: scroller.el, scrollElement: scroller.el, win });
        expect(nextFrameMetrics?.scrollTop).toBe(360);
        expect(scroller.getLayoutReads()).toBe(6);

        // Teardown cancels queued writes and resets minHeight cleanly.
        preserveWebParkedScrollRangeForElement(scroller.el, 500, false);
        resetWebParkedScrollRangeForElement(scroller.el);
        for (const cb of rafQueue.splice(0)) cb();
        expect(scroller.getMinHeight()).toBe('100%');
    });
});
