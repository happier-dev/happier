import * as React from 'react';
import { Platform } from 'react-native';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react-test-renderer';

import { renderScreen } from '@/dev/testkit';
import { createNativeScrollEvent } from '@/dev/testkit/fixtures/nativeEventFixtures';
import { createWebDomScrollObservation } from '@/components/sessions/transcript/viewport/driver/webDomObservation';
import { PaneHeaderScrollScope } from '@/components/appShell/panes/paneHeaderScroll';
import { resolveMainTranscriptListShellFrame } from '../transcriptListShellCapabilities';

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

describe('legendListRenderer web session-switch layout-thrash cost contract', () => {
    beforeEach(() => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: 'web' });
        capturedLegendListProps = null;
        legendStateOverride = null;
        legendScrollableNodeOverride = null;
    });

    afterEach(() => {
        Object.defineProperty(Platform, 'OS', { configurable: true, value: originalPlatformOS });
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('coalesces web scrollTop reads across 40 item-size changes and 5 commits into at most 1 rAF read with 0 sync reads', async () => {
        let scrollTopReads = 0;
        let currentScrollTop = 1_400;
        const viewportHeight = 600;
        let contentHeight = 4_000;

        class FakeHTMLElement {
            public clientHeight = viewportHeight;
            public clientWidth = 800;
            public isConnected = true;
            public parentElement: FakeHTMLElement | null = null;
            public get scrollHeight() {
                return contentHeight;
            }
            public scrollWidth = 800;
            public get scrollTop() {
                scrollTopReads += 1;
                return currentScrollTop;
            }
            public set scrollTop(value: number) {
                currentScrollTop = value;
            }
            public contains = (candidate: unknown) => candidate === this;
            public querySelector = () => null;
            public querySelectorAll = () => [];
        }

        const scroller = new FakeHTMLElement();
        legendScrollableNodeOverride = scroller;
        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('document', { getElementById: () => scroller });
        vi.stubGlobal('window', {
            getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'auto' }),
        });

        const frames = new Map<number, FrameRequestCallback>();
        let nextFrameId = 0;
        vi.stubGlobal('requestAnimationFrame', vi.fn((cb: FrameRequestCallback) => {
            const id = ++nextFrameId;
            frames.set(id, cb);
            return id;
        }));
        vi.stubGlobal('cancelAnimationFrame', vi.fn((id: number) => {
            frames.delete(id);
        }));

        legendStateOverride = {
            contentLength: contentHeight,
            scrollLength: viewportHeight,
            scroll: currentScrollTop,
            isAtEnd: false,
            isNearEnd: false,
            isWithinMaintainScrollAtEndThreshold: false,
            start: 10,
            startBuffered: 8,
            end: 18,
            endBuffered: 20,
        };

        const onContentSizeChange = vi.fn();
        const items = Array.from({ length: 40 }, (_, index) => ({ id: `row-${index}` }));
        const Renderer = legendListRenderer.Component;
        const webDomObservation = createWebDomScrollObservation();
        const render = (revision: number) => (
            <PaneHeaderScrollScope>
                <Renderer
                    webDomObservation={webDomObservation}
                    dataKey="session-switch-burst"
                    data={items}
                    extraData={revision}
                    keyExtractor={(item: { id: string }) => item.id}
                    renderItem={({ item }: { item: { id: string } }) => React.createElement('Row', { id: item.id })}
                    onContentSizeChange={onContentSizeChange}
                    frame={resolveMainTranscriptListShellFrame({ legendInitialScrollAtEnd: false, platformOS: 'web' })}
                />
            </PaneHeaderScrollScope>
        );

        const screen = await renderScreen(render(1));
        // Flush any mount rAF and reset counters to measure the 40-row measure + 5-commit burst cleanly.
        act(() => {
            const pending = [...frames.values()];
            frames.clear();
            for (const cb of pending) cb(16);
        });
        scrollTopReads = 0;
        onContentSizeChange.mockClear();

        // Simulate 40 row measurements + 5 React commits arriving during a 400-message session switch.
        for (let i = 1; i <= 40; i += 1) {
            contentHeight = 4_000 + i * 25;
            legendStateOverride = { ...legendStateOverride, contentLength: contentHeight };
            act(() => {
                capturedLegendListProps.onItemSizeChanged?.({ index: i - 1, previous: 100, size: 125 });
            });
        }
        for (let rev = 2; rev <= 6; rev += 1) {
            await screen.update(render(rev));
        }

        // Synchronous contract: onContentSizeChange must have reported the final content height synchronously.
        expect(onContentSizeChange).toHaveBeenLastCalledWith(0, 5_000);
        // Performance cost contract: ZERO synchronous DOM .scrollTop layout flushes during commit/item-measure bursts!
        expect(scrollTopReads).toBe(0);

        // Next animation frame coalesces the entire burst into at most 1 physical scrollTop read.
        act(() => {
            const pending = [...frames.values()];
            frames.clear();
            for (const cb of pending) cb(32);
        });
        expect(scrollTopReads).toBeLessThanOrEqual(1);

        await screen.unmount();
    });

    it('reads web scroll metrics once per scroll event instead of 3-5 redundant times', async () => {
        let scrollTopReads = 0;
        let scrollHeightReads = 0;
        let currentScrollTop = 1_200;
        const viewportHeight = 600;
        const contentHeight = 4_000;

        class FakeHTMLElement {
            public clientHeight = viewportHeight;
            public clientWidth = 800;
            public isConnected = true;
            public parentElement: FakeHTMLElement | null = null;
            public get scrollHeight() {
                scrollHeightReads += 1;
                return contentHeight;
            }
            public scrollWidth = 800;
            public get scrollTop() {
                scrollTopReads += 1;
                return currentScrollTop;
            }
            public set scrollTop(value: number) {
                currentScrollTop = value;
            }
            public contains = (candidate: unknown) => candidate === this;
            public querySelector = () => null;
            public querySelectorAll = () => [];
        }

        const scroller = new FakeHTMLElement();
        legendScrollableNodeOverride = scroller;
        vi.stubGlobal('HTMLElement', FakeHTMLElement);
        vi.stubGlobal('document', { getElementById: () => scroller });
        vi.stubGlobal('window', {
            getComputedStyle: () => ({ overflowX: 'hidden', overflowY: 'auto' }),
        });

        legendStateOverride = {
            contentLength: contentHeight,
            scrollLength: viewportHeight,
            scroll: currentScrollTop,
            isAtEnd: false,
            isNearEnd: false,
            isWithinMaintainScrollAtEndThreshold: false,
            start: 10,
            startBuffered: 8,
            end: 18,
            endBuffered: 20,
        };

        const onRendererAtEndChange = vi.fn();
        const Renderer = legendListRenderer.Component;
        const screen = await renderScreen(
            <Renderer
                webDomObservation={createWebDomScrollObservation()}
                dataKey="web-scroll-single-read"
                data={[{ id: 'row-1' }, { id: 'row-2' }]}
                keyExtractor={(item: { id: string }) => item.id}
                renderItem={({ item }: { item: { id: string } }) => React.createElement('Row', { id: item.id })}
                onRendererAtEndChange={onRendererAtEndChange}
                frame={resolveMainTranscriptListShellFrame({ legendInitialScrollAtEnd: false, platformOS: 'web' })}
            />,
        );

        scrollTopReads = 0;
        scrollHeightReads = 0;
        currentScrollTop = 1_100;

        act(() => {
            capturedLegendListProps.onScroll(createNativeScrollEvent({
                contentInset: { top: 0, right: 0, bottom: 0, left: 0 },
                contentOffset: { x: 0, y: currentScrollTop },
                contentSize: { width: 800, height: contentHeight },
                layoutMeasurement: { width: 800, height: viewportHeight },
                zoomScale: 1,
            }));
        });

        expect(scrollTopReads).toBe(1);
        expect(scrollHeightReads).toBe(1);

        await screen.unmount();
    });
});
