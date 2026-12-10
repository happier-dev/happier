import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    invalidateScopedWebTranscriptScrollMetrics,
    resolveWebTranscriptScrollMetrics,
    withScopedWebTranscriptScrollMetrics,
    withWebTranscriptScrollElementOnly,
    withWebTranscriptScrollMetricsScope,
} from './webTranscriptScrollMetrics';

class MockHTMLElement {}
function makeMockScrollElement() {
    vi.stubGlobal('HTMLElement', MockHTMLElement);
    let layoutReads = 0;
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
        scrollTop: { get: () => { layoutReads += 1; return el._scrollTop; } },
        scrollHeight: { get: () => { layoutReads += 1; return el._scrollHeight; } },
        clientHeight: { get: () => { layoutReads += 1; return el._clientHeight; } },
    });
    return { el, getLayoutReads: () => layoutReads };
}

describe('W80-WEB-A17 F3 — webTranscriptScrollMetrics coalescing and element-only cost contract', () => {
    afterEach(() => { vi.unstubAllGlobals(); });
    it('coalesces multiple reads inside withWebTranscriptScrollMetricsScope to 1 layout pass and supports 0-read element-only lookup', () => {
        const { el, getLayoutReads } = makeMockScrollElement();
        const win = globalThis.window ?? ({} as Window);

        // Element-only lookup (used by captureRetainedViewport) must perform 0 layout reads.
        const elementOnly = withWebTranscriptScrollElementOnly(() =>
            resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win }),
        );
        expect(elementOnly?.element).toBe(el);
        expect(getLayoutReads()).toBe(0);

        // Scoped settle frame (verifyLanding + tryAcknowledgeInitialPresentationSettlement) performs 1 layout pass (3 getters).
        withWebTranscriptScrollMetricsScope(() => {
            const first = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win });
            const second = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win });
            const third = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win });
            expect(first).toBe(second);
            expect(second).toBe(third);
            expect(getLayoutReads()).toBe(3);

            // Programmatic write invalidates immediately so subsequent reads observe fresh geometry.
            el._scrollTop = 240;
            invalidateScopedWebTranscriptScrollMetrics(el);
            const afterWrite = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win });
            expect(afterWrite?.scrollTop).toBe(240);
            expect(getLayoutReads()).toBe(6);
        });

        // Pre-read handleLegendScroll metrics reused across all downstream observers with 0 extra layout reads.
        const preRead = resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win });
        expect(getLayoutReads()).toBe(9);
        withScopedWebTranscriptScrollMetrics(preRead, () => {
            for (let i = 0; i < 5; i += 1) {
                expect(resolveWebTranscriptScrollMetrics({ root: el, scrollElement: el, win })).toBe(preRead);
            }
            expect(getLayoutReads()).toBe(9);
        });
    });
});
