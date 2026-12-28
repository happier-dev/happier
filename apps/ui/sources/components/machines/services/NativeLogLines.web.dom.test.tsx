// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { HAPPIER_PAGE_METRICS } from '@happier-dev/plugin-ui/presentation';
import { buildLogIndexV1 } from '@happier-dev/forge-ci/runtime';
import { createWebListDomHarness } from '@/dev/testkit/legend/webListDomHarness';
import { NativeLogLines, type NativeLogNavigation } from './MachineServiceLogs';

vi.mock('react-native', async () => vi.importActual('react-native-web'));
vi.mock('react-native-unistyles', async () => {
    const { createUnistylesMock } = await import('@/dev/testkit/mocks/unistyles');
    const boundary = await createUnistylesMock();
    return { ...boundary, StyleSheet: { ...boundary.StyleSheet, create: (input: unknown) => {
        // Model Unistyles 3's web create/removeInlineStyles boundary, including styles from this caller.
        const computed = (boundary.StyleSheet.create as (input: unknown) => Record<string, unknown>)(input);
        return Object.fromEntries(Object.entries(computed).map(([name, value]) => [name,
            value && typeof value === 'object' ? Object.defineProperties({ unistyles_test: {} },
                Object.fromEntries(Object.entries(value).map(([key, item]) => [key, { value: item, enumerable: false }]))) : value,
        ]));
    } } };
});

describe('native log page web viewport', () => {
    let wrappedHeight = 68;
    const harness = createWebListDomHarness({
        // Legend cell → focus-retention wrapper → RNW LogLine View, as on the service page.
        rowSelector: '[data-testid="log-viewport"] .legend-list-content-container > div > div > div > div',
        rowHeight: row => row.textContent?.includes('wraps') ? wrappedHeight : 26,
        height: HAPPIER_PAGE_METRICS.readingClipHeightPx,
    });

    it('holds the physical tail through growing rows and a trimmed window until the reader scrolls away', async () => {
        wrappedHeight = 68;
        const index = buildLogIndexV1({ sourceKey: 'service-log', positionBasis: 'page', log: {
            logId: 'service-log', startLine: 1, startByte: 0, complete: true, continuation: null,
            text: Array.from({ length: 12_004 }, (_, i) => `service output ${i}${i >= 12_000 ? ' wraps' : ''}`).join('\n'),
        } });
        const atLatest = vi.fn();
        function Log({ lines }: { lines: typeof index.lines }) {
            const [following, setFollowing] = React.useState(true);
            const setAtLatest = React.useCallback((next: boolean) => { atLatest(next); setFollowing(next); }, []);
            const navigation: NativeLogNavigation = {
                following, newLineCount: 0, setAtLatest, jumpToLatest() {},
            };
            return <NativeLogLines testID="log-viewport" lines={lines} getLineRanges={() => []}
                revealedLine={null} navigation={navigation} />;
        }
        const end = (node: HTMLElement) => node.scrollHeight - node.clientHeight;
        function dispatchScroll(node: HTMLElement) {
            node.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        function move(node: HTMLElement, top: number) {
            const clamped = Math.max(0, Math.min(top, end(node)));
            if (node.scrollTop === clamped) return;
            node.scrollTop = clamped;
            setTimeout(() => dispatchScroll(node), 0);
        }
        vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (this: HTMLElement, options: ScrollToOptions | number, y?: number) {
            move(this, typeof options === 'number' ? y ?? this.scrollTop : options.top ?? this.scrollTop);
        });
        Object.defineProperty(HTMLElement.prototype, 'scrollBy', { configurable: true, writable: true,
            value(this: HTMLElement, options: ScrollToOptions | number, y?: number) {
                move(this, this.scrollTop + (typeof options === 'number' ? y ?? 0 : options.top ?? 0));
            },
        });
        const render = (lines: typeof index.lines) => act(async () => harness.root.render(<Log lines={lines} />));
        await render(index.lines.slice(0, 12_000));
        const viewport = harness.container.querySelector<HTMLElement>('[data-testid="log-viewport"]')!;
        await harness.flush();
        expect(end(viewport)).toBeGreaterThan(300_000);
        expect(Math.abs(viewport.scrollTop - end(viewport))).toBeLessThanOrEqual(8);
        atLatest.mockClear();

        // The browser may deliver a queued scroll notification after content has grown at the old offset.
        await render(index.lines.slice(0, 12_001));
        await act(async () => dispatchScroll(viewport));
        await harness.flush();
        expect(atLatest).not.toHaveBeenCalledWith(false);
        expect(Math.abs(viewport.scrollTop - end(viewport))).toBeLessThanOrEqual(8);
        expect(viewport.textContent).toContain('service output 12000 wraps');

        const endBeforeResize = end(viewport);
        wrappedHeight = 104;
        await harness.flush();
        expect(end(viewport)).toBeGreaterThan(endBeforeResize);
        expect(Math.abs(viewport.scrollTop - end(viewport))).toBeLessThanOrEqual(8);
        expect(atLatest).not.toHaveBeenCalledWith(false);

        await render(index.lines.slice(1, 12_002));
        await harness.flush();
        expect(Math.abs(viewport.scrollTop - end(viewport))).toBeLessThanOrEqual(8);
        expect(viewport.textContent).toContain('service output 12001 wraps');

        const parked = end(viewport) - 320;
        await act(async () => { viewport.scrollTop = parked; dispatchScroll(viewport); });
        await harness.flush();
        expect(atLatest).toHaveBeenLastCalledWith(false);
        await render(index.lines.slice(1, 12_003));
        await harness.flush();
        expect(end(viewport) - viewport.scrollTop).toBeGreaterThan(160);
        expect(atLatest).toHaveBeenLastCalledWith(false);

        await act(async () => { viewport.scrollTop = end(viewport); dispatchScroll(viewport); });
        await harness.flush();
        expect(atLatest).toHaveBeenLastCalledWith(true);
        await render(index.lines.slice(1, 12_004));
        await harness.flush();
        expect(Math.abs(viewport.scrollTop - end(viewport))).toBeLessThanOrEqual(8);
        expect(viewport.textContent).toContain('service output 12003 wraps');
    });

    it('keeps the real NativeLogLines caller bounded and padded inside an auto-height page section', async () => {
        const index = buildLogIndexV1({ sourceKey: 'service-log', positionBasis: 'page', log: {
            logId: 'service-log', startLine: 1, startByte: 0, complete: true, continuation: null,
            text: Array.from({ length: 74 }, (_, i) => `service output ${i}`).join('\n'),
        } });
        await act(async () => harness.root.render(
            <div style={{ display: 'flex', flexDirection: 'column' }}>
                <NativeLogLines testID="log-viewport" lines={index.lines} getLineRanges={() => []} revealedLine={null} />
            </div>,
        ));
        await harness.flush();
        const viewport = harness.container.querySelector<HTMLElement>('[data-testid="log-viewport"]')!;
        expect(window.getComputedStyle(viewport).maxHeight).toBe(`${HAPPIER_PAGE_METRICS.readingClipHeightPx}px`);
        const content = viewport.querySelector<HTMLElement>('.legend-list-content-container')!;
        expect(Number.parseFloat(window.getComputedStyle(content).paddingTop)).toBeGreaterThan(0);
        expect(Number.parseFloat(window.getComputedStyle(content).paddingBottom)).toBeGreaterThan(0);
    });
});
