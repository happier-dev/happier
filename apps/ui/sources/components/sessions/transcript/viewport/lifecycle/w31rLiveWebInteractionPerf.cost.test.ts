// @vitest-environment jsdom
import * as React from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('react-native', async () => (await import('@/dev/testkit/mocks/reactNative')).createReactNativeWebMock({
    Platform: { OS: 'web' },
}));
vi.mock('react-native-unistyles', async () => (await import('@/dev/testkit/mocks/unistyles')).createUnistylesMock());

import { registerWebTranscriptKeyboardOwner } from './webTranscriptKeyboardOwner';
import { resolveWebTranscriptScrollMetrics } from '../../webTranscriptScrollMetrics';
import { useVerticalRailNavigation } from '@/components/ui/navigation/useVerticalRailNavigation';
import { measureInWindow } from '@/components/ui/popover/measure';
import { createNearViewportTracker } from '@/components/widgets/nearViewport';

describe('W31-R live web interaction perf cost contracts', () => {
    afterEach(() => {
        document.body.replaceChildren();
        vi.restoreAllMocks();
    });

    it('caches connected transcript scrollers so repeated non-transcript clicks do not re-walk retained transcripts', () => {
        const scrollers = [0, 1, 2].map(() => document.createElement('div'));
        const unrelatedButton = document.createElement('button');
        document.body.append(...scrollers, unrelatedButton);

        const resolveCalls = [0, 0, 0];
        const unregisters = scrollers.map((scroller, index) => registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput: vi.fn(),
            resolveScroller: () => {
                resolveCalls[index]! += 1;
                return scroller;
            },
        }));

        // Simulate 20 pointerdown + focusin interactions on unrelated routes/buttons (Deployments, Reviews, Right-Rail).
        for (let i = 0; i < 20; i += 1) {
            unrelatedButton.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            unrelatedButton.dispatchEvent(new Event('focusin', { bubbles: true }));
        }

        // First event populates the connected scroller cache once per entry; subsequent 39 events must do 0 resolveScroller walks.
        expect(resolveCalls).toEqual([1, 1, 1]);

        // If a cached scroller disconnects and is replaced, the next interaction re-resolves it cleanly.
        const replacement = document.createElement('div');
        document.body.append(replacement);
        scrollers[1]!.remove();
        let activeScroller = replacement;
        const onInput = vi.fn();
        unregisters[1]!();
        unregisters[1] = registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput: onInput,
            resolveScroller: () => activeScroller,
        });
        replacement.dispatchEvent(new Event('pointerdown', { bubbles: true }));
        document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' }));
        expect(onInput).toHaveBeenCalledTimes(1);

        for (const unregister of unregisters) unregister();
    });

    it('skips 1800-node getComputedStyle descendant walk for hidden retained transcripts', () => {
        const root = document.createElement('div');
        const cached = document.createElement('div');
        for (let i = 0; i < 60; i += 1) {
            cached.appendChild(document.createElement('div'));
        }
        root.appendChild(cached);
        document.body.appendChild(root);

        // Simulate a hidden retained session (display: none -> 0x0 box & checkVisibility() === false).
        Object.defineProperty(root, 'scrollHeight', { configurable: true, value: 0 });
        Object.defineProperty(root, 'clientHeight', { configurable: true, value: 0 });
        Object.defineProperty(cached, 'scrollHeight', { configurable: true, value: 0 });
        Object.defineProperty(cached, 'clientHeight', { configurable: true, value: 0 });
        Object.defineProperty(root, 'checkVisibility', { configurable: true, value: () => false });
        Object.defineProperty(cached, 'checkVisibility', { configurable: true, value: () => false });

        const getComputedStyleSpy = vi.spyOn(window, 'getComputedStyle');

        const metrics = resolveWebTranscriptScrollMetrics({
            root,
            cachedElement: cached,
            win: window,
            minOverflowPx: 50,
            maxDescendants: 1800,
            maxAncestors: 30,
            allowRootFallback: true,
        });

        expect(metrics?.element).toBe(cached);
        expect(getComputedStyleSpy).not.toHaveBeenCalled();
    });

    it('does not re-query DOM rail controls on every React re-render when DOM controls did not change', async () => {
        const host = document.createElement('div');
        document.body.appendChild(host);
        const root = createRoot(host);

        function RailHarness(props: Readonly<{ tick: number }>) {
            const ref = useVerticalRailNavigation();
            return React.createElement(
                'div',
                {
                    ref: ref as never,
                    'data-tick': String(props.tick),
                },
                React.createElement('button', { type: 'button', 'aria-current': 'page' }, 'Sessions'),
                React.createElement('button', { type: 'button' }, 'Workflows'),
                React.createElement('button', { type: 'button' }, 'Machines'),
            );
        }

        await act(async () => {
            root.render(React.createElement(RailHarness, { tick: 0 }));
        });
        const railElement = host.firstElementChild as HTMLDivElement | null;
        expect(railElement).not.toBeNull();
        const querySpy = vi.spyOn(railElement!, 'querySelectorAll');

        // Re-render 10 times with unchanged controls: MutationObserver handles real DOM changes,
        // so React renders must trigger 0 redundant querySelectorAll walks.
        for (let tick = 1; tick <= 10; tick += 1) {
            await act(async () => {
                root.render(React.createElement(RailHarness, { tick }));
            });
        }

        expect(querySpy).toHaveBeenCalledTimes(0);

        await act(async () => {
            root.unmount();
        });
    });

    it('avoids triple getBoundingClientRect forced layout on 0x0 or disconnected web DOM elements in measureInWindow', async () => {
        const disconnectedEl = document.createElement('div');
        const disconnectedRectSpy = vi.spyOn(disconnectedEl, 'getBoundingClientRect');
        await expect(measureInWindow(disconnectedEl)).resolves.toBeNull();
        expect(disconnectedRectSpy).toHaveBeenCalledTimes(0);

        const zeroEl = document.createElement('div');
        document.body.appendChild(zeroEl);
        const zeroRectSpy = vi.spyOn(zeroEl, 'getBoundingClientRect').mockReturnValue({
            left: 0, top: 0, width: 0, height: 0, x: 0, y: 0, right: 0, bottom: 0, toJSON: () => ({}),
        } as DOMRect);
        const fallbackMeasureInWindow = vi.fn((cb: (x: number, y: number, w: number, h: number) => void) => cb(0, 0, 0, 0));
        Object.assign(zeroEl, { measureInWindow: fallbackMeasureInWindow });

        await expect(measureInWindow(zeroEl)).resolves.toBeNull();
        // Must read DOM rect at most once and NEVER fall through to RNW measureInWindow + a 3rd getBoundingClientRect.
        expect(zeroRectSpy).toHaveBeenCalledTimes(1);
        expect(fallbackMeasureInWindow).toHaveBeenCalledTimes(0);
    });

    it('coalesces burst onContentSizeChange invalidations and skips disconnected nodes in nearViewport', async () => {
        const contentNode = document.createElement('div');
        document.body.appendChild(contentNode);
        vi.spyOn(contentNode, 'getBoundingClientRect').mockReturnValue({
            left: 0, top: 0, width: 1000, height: 4000, x: 0, y: 0, right: 1000, bottom: 4000, toJSON: () => ({}),
        } as DOMRect);

        const tracker = createNearViewportTracker({
            quantum: 44,
            initialViewportHeight: 800,
            readContentNode: () => contentNode,
        });

        let notifications = 0;
        tracker.subscribe(() => { notifications += 1; });

        // Simulate 10 items mounting in one commit causing 10 onContentSizeChange callbacks.
        for (let i = 1; i <= 10; i += 1) {
            tracker.onContentSizeChange(1000, i * 120);
        }
        await Promise.resolve();

        expect(notifications).toBe(1);

        // Disconnected element must not force getBoundingClientRect layout.
        const detachedItem = document.createElement('div');
        const detachedSpy = vi.spyOn(detachedItem, 'getBoundingClientRect');
        await expect(tracker.measureSpan(detachedItem)).resolves.toBeNull();
        expect(detachedSpy).toHaveBeenCalledTimes(0);
    });
});
