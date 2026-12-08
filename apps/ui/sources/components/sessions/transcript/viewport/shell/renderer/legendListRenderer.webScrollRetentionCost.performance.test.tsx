import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { createNativeScrollEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { resolveMainTranscriptListShellFrame } from '../transcriptListShellCapabilities';
import { LEGEND_USER_SCROLL_WRITE_SUPPRESSION_MS } from './legend/heldIntent';

let capturedLegendListProps: any = null;
let legendStateOverride: any = null;
let legendScrollableNodeOverride: unknown = null;
const originalPlatformOS = Platform.OS;

vi.mock('@legendapp/list/react-native', () => ({
    LegendList: React.forwardRef((props: any, ref: any) => {
        capturedLegendListProps = props;
        React.useImperativeHandle(ref, () => ({
            getState: () => legendStateOverride,
            getScrollableNode: () => legendScrollableNodeOverride,
            scrollToEnd: vi.fn(),
            scrollToIndex: vi.fn(),
            scrollToOffset: vi.fn(),
        }), []);
        return React.createElement('LegendList', null);
    }),
}));

const { legendListRenderer } = await import('./legendListRenderer');

describe('legendListRenderer web viewportRetention scroll cost contract', () => {
    beforeEach(() => {
        vi.useFakeTimers();
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        capturedLegendListProps = null;
        legendStateOverride = null;
        legendScrollableNodeOverride = null;
    });

    afterEach(() => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        vi.useRealTimers();
    });

    it('avoids synchronous getBoundingClientRect calls across 20 web scroll ticks and captures once on settle or unmount', async () => {
        const getBoundingClientRectCalls = vi.fn<() => void>();
        const makeRect = (top: number, height: number) => ({
            top,
            bottom: top + height,
            left: 0,
            right: 800,
            width: 800,
            height,
            x: 0,
            y: top,
            toJSON: () => ({}),
        });

        let currentScrollTop = 1_200;
        const rowHeight = 100;
        const viewportHeight = 600;
        const items = Array.from({ length: 40 }, (_, index) => ({ id: `row-${index}` }));
        const rowNodes = items.map((_, index) => ({
            getBoundingClientRect: () => {
                getBoundingClientRectCalls();
                return makeRect(index * rowHeight - currentScrollTop, rowHeight);
            },
        }));

        class FakeHTMLElement {
            public clientHeight = viewportHeight;
            public clientWidth = 800;
            public isConnected = true;
            public parentElement: FakeHTMLElement | null = null;
            public scrollHeight = items.length * rowHeight;
            public scrollWidth = 800;
            public get scrollTop() {
                return currentScrollTop;
            }
            public set scrollTop(value: number) {
                currentScrollTop = value;
            }
            public contains = (candidate: unknown) => candidate === this;
            public querySelector = () => null;
            public querySelectorAll = () => [];
            public getBoundingClientRect = () => {
                getBoundingClientRectCalls();
                return makeRect(0, viewportHeight);
            };
        }

        const scroller = new FakeHTMLElement();
        legendScrollableNodeOverride = scroller;
        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('document', { getElementById: () => scroller });
        vi.stubGlobal('window', {
            getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'auto' }),
        });

        legendStateOverride = {
            elementAtIndex: (index: number) => rowNodes[index] ?? null,
            contentLength: items.length * rowHeight,
            scrollLength: viewportHeight,
            scroll: currentScrollTop,
            isAtEnd: false,
            isNearEnd: false,
            isWithinMaintainScrollAtEndThreshold: false,
            start: 12,
            startBuffered: 10,
            end: 18,
            endBuffered: 20,
        };

        const lifetime = {};
        const Renderer = legendListRenderer.Component;
        const render = () => (
            <Renderer
                webDomObservation={createWebDomScrollObservation()}
                viewportRetention={lifetime}
                dataKey="web-scroll-retention-cost"
                data={items}
                keyExtractor={(item: { id: string }) => item.id}
                renderItem={({ item }: { item: { id: string } }) => React.createElement('Row', { id: item.id })}
                frame={resolveMainTranscriptListShellFrame({ legendInitialScrollAtEnd: false, platformOS: 'web' })}
            />
        );

        const screen = await renderScreen(render());
        getBoundingClientRectCalls.mockClear();

        // Simulate 20 active detached web scroll ticks spaced at 16ms (60fps fling).
        for (let tick = 1; tick <= 20; tick += 1) {
            currentScrollTop = 1_200 - tick * 20;
            const startIndex = Math.floor(currentScrollTop / rowHeight);
            legendStateOverride = {
                ...legendStateOverride,
                scroll: currentScrollTop,
                start: startIndex,
                startBuffered: Math.max(0, startIndex - 2),
                end: Math.min(items.length - 1, startIndex + 6),
                endBuffered: Math.min(items.length - 1, startIndex + 8),
            };
            act(() => {
                capturedLegendListProps.onScroll(createNativeScrollEvent({
                    contentInset: { top: 0, right: 0, bottom: 0, left: 0 },
                    contentOffset: { x: 0, y: currentScrollTop },
                    contentSize: { width: 800, height: items.length * rowHeight },
                    layoutMeasurement: { width: 800, height: viewportHeight },
                    zoomScale: 1,
                }));
            });
            act(() => {
                vi.advanceTimersByTime(16);
            });
        }

        // Zero forced layout reflows during active scrolling.
        expect(getBoundingClientRectCalls).toHaveBeenCalledTimes(0);

        // Once scrolling settles, retention captures once (1 viewport + 1 visible row = 2 calls).
        act(() => {
            vi.advanceTimersByTime(LEGEND_USER_SCROLL_WRITE_SUPPRESSION_MS);
        });
        expect(getBoundingClientRectCalls).toHaveBeenCalledTimes(2);

        // Scroll again and unmount immediately mid-scroll before settle: unmount captures synchronously.
        getBoundingClientRectCalls.mockClear();
        currentScrollTop = 535; // row-5 at top = -35px inside viewport
        legendStateOverride = {
            ...legendStateOverride,
            scroll: currentScrollTop,
            start: 5,
            startBuffered: 3,
            end: 11,
            endBuffered: 13,
        };
        act(() => {
            capturedLegendListProps.onScroll(createNativeScrollEvent({
                contentInset: { top: 0, right: 0, bottom: 0, left: 0 },
                contentOffset: { x: 0, y: currentScrollTop },
                contentSize: { width: 800, height: items.length * rowHeight },
                layoutMeasurement: { width: 800, height: viewportHeight },
                zoomScale: 1,
            }));
        });
        expect(getBoundingClientRectCalls).toHaveBeenCalledTimes(0);

        await screen.unmount();
        expect(getBoundingClientRectCalls).toHaveBeenCalledTimes(2);

        // Remount restores the exact scrolled row captured on unmount.
        const remounted = await renderScreen(render());
        expect(capturedLegendListProps.initialScrollAtEnd).toBe(false);
        expect(capturedLegendListProps.initialScrollIndex).toEqual({ index: 5, viewOffset: -35 });
        await remounted.unmount();
    });
});
