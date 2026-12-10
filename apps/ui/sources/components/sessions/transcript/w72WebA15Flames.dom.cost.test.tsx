// @vitest-environment jsdom

import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Virtualizer as PierreVirtualizer } from '@pierre/diffs';

import {
    resolveWebTranscriptScrollMetrics,
} from './webTranscriptScrollMetrics';
import { registerWebTranscriptKeyboardOwner } from './viewport/lifecycle/webTranscriptKeyboardOwner';
import { isStackContext } from '@/sync/domains/server/serverContext';

const pierreSetupSpy = vi.fn();
const pierreCleanUpSpy = vi.fn();
vi.mock('@pierre/diffs', () => {
    class Virtualizer {
        setup = pierreSetupSpy;
        cleanUp = pierreCleanUpSpy;
        connect(_container: unknown, _instance: unknown) { return () => {}; }
        disconnect(_container: unknown) {}
    }
    return { Virtualizer };
});

(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('W72-WEB-A15-FLAMES DOM & Web Hot-Path Cost Contracts', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
        document.body?.replaceChildren();
        pierreSetupSpy.mockClear();
        pierreCleanUpSpy.mockClear();
    });

    it('C1: webTranscriptKeyboardOwner pointerdown/focusin resolves scroller element with ZERO forced scrollTop/scrollHeight/clientHeight layout reads', () => {
        const scroller = document.createElement('div');
        const transcriptItem = document.createElement('div');
        const externalModalButton = document.createElement('button');
        scroller.append(transcriptItem);
        document.body.append(scroller, externalModalButton);

        let layoutReads = 0;
        for (const prop of ['scrollTop', 'scrollHeight', 'clientHeight'] as const) {
            Object.defineProperty(scroller, prop, {
                configurable: true,
                get: () => {
                    layoutReads += 1;
                    return prop === 'scrollHeight' ? 4000 : prop === 'clientHeight' ? 600 : 3400;
                },
            });
        }

        const onViewportKeyboardInput = vi.fn();
        // Mirrors useTranscriptScrollObservationHost.ts:555 exactly: resolveScroller calls resolveWebScrollMetrics()?.element.
        const unregister = registerWebTranscriptKeyboardOwner({
            document,
            onViewportKeyboardInput,
            resolveScroller: () => resolveWebTranscriptScrollMetrics({
                root: scroller,
                scrollElement: scroller,
                win: window,
                minOverflowPx: 0,
                allowRootFallback: true,
            })?.element ?? null,
        });

        try {
            // Simulate J3: user clicks /new button & focuses inside modal outside transcript.
            externalModalButton.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            externalModalButton.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
            expect(layoutReads).toBe(0);

            // Clicking inside transcript and pressing PageDown on document.body still works with ZERO layout reads.
            transcriptItem.dispatchEvent(new Event('pointerdown', { bubbles: true }));
            document.body.dispatchEvent(new KeyboardEvent('keydown', { bubbles: true, key: 'PageDown' }));
            expect(layoutReads).toBe(0);
            expect(onViewportKeyboardInput).toHaveBeenCalledWith('toward-end');

            // Direct callers outside element-only scope still receive live scroll geometry.
            const live = resolveWebTranscriptScrollMetrics({
                root: scroller,
                scrollElement: scroller,
                win: window,
            });
            expect(live).toMatchObject({ element: scroller, scrollTop: 3400, scrollHeight: 4000, clientHeight: 600 });
            expect(layoutReads).toBe(3);
        } finally {
            unregister();
        }
    });

    it('C2: PierreScrollRootVirtualizerProvider skips .happier-pierre-diff-wrapper subtrees, avoids double getComputedStyle, and stops re-walking unchanged inline DOM across rAF frames', async () => {
        const { PierreScrollRootVirtualizerProvider, usePierreScrollRootVirtualizer } = await import(
            '@/components/ui/code/diff/pierre/PierreScrollRootVirtualizerProvider.web'
        );
        const { Virtualizer } = await import('@pierre/diffs');
        vi.stubGlobal('IntersectionObserver', class { observe() {} unobserve() {} disconnect() {} });
        vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
        const frames: FrameRequestCallback[] = [];
        vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => frames.push(cb));
        vi.stubGlobal('cancelAnimationFrame', () => {});

        const computedStyleSpy = vi.spyOn(window, 'getComputedStyle');
        const closestSpy = vi.spyOn(Element.prototype, 'closest');

        function Demand() {
            usePierreScrollRootVirtualizer(() => new Virtualizer() as unknown as PierreVirtualizer);
            return null;
        }

        const container = document.createElement('div');
        document.body.appendChild(container);
        const root = createRoot(container);
        try {
            await act(async () => {
                root.render(
                    <PierreScrollRootVirtualizerProvider>
                        <Demand />
                        <div className="outer-wrapper">
                            <div className="happier-pierre-diff-wrapper">
                                {Array.from({ length: 120 }, (_, i) => (
                                    <span key={i}>diff-token-{i}</span>
                                ))}
                            </div>
                        </div>
                    </PierreScrollRootVirtualizerProvider>,
                );
            });

            const afterInitialCalls = computedStyleSpy.mock.calls.length;
            // Must NOT inspect or call closest() on any of the 120 spans inside .happier-pierre-diff-wrapper.
            expect(afterInitialCalls).toBeLessThanOrEqual(4);
            expect(closestSpy.mock.calls.length).toBe(0);

            // Run 10 animation frames with no DOM mutations and no waiting scroller: must do ZERO extra getComputedStyle walks.
            for (let f = 0; f < 10; f += 1) {
                await act(async () => {
                    for (const cb of frames.splice(0)) cb(f * 16);
                });
            }
            expect(computedStyleSpy.mock.calls.length).toBe(afterInitialCalls);
        } finally {
            await act(async () => root.unmount());
            container.remove();
        }
    });

    it('C3: isStackContext caches immutable browser Location hostname reads while respecting replaced test stubs', () => {
        const previousEnv = process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
        delete process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
        try {
            let hostnameReads = 0;
            const fakeBrowserLocation = Object.create(Location.prototype);
            Object.defineProperty(fakeBrowserLocation, 'hostname', {
                configurable: false,
                enumerable: true,
                get: () => {
                    hostnameReads += 1;
                    return 'happier-dev.localhost';
                },
            });
            vi.stubGlobal('window', { location: fakeBrowserLocation });
            vi.stubGlobal('document', {});

            for (let i = 0; i < 200; i += 1) {
                expect(isStackContext()).toBe(true);
            }
            expect(hostnameReads).toBe(1);

            // Replacing window.location with a different Location object observes the new hostname immediately.
            let nextReads = 0;
            const nextLocation = Object.create(Location.prototype);
            Object.defineProperty(nextLocation, 'hostname', {
                configurable: false,
                enumerable: true,
                get: () => {
                    nextReads += 1;
                    return 'app.happier.dev';
                },
            });
            vi.stubGlobal('window', { location: nextLocation });
            expect(isStackContext()).toBe(false);
            expect(isStackContext()).toBe(false);
            expect(nextReads).toBe(1);
        } finally {
            if (previousEnv === undefined) delete process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT;
            else process.env.EXPO_PUBLIC_HAPPY_SERVER_CONTEXT = previousEnv;
        }
    });
});
