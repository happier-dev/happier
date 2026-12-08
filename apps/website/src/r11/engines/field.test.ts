import { afterEach, describe, expect, it, vi } from 'vitest';
import { createField } from './field.js';

function createFakeCanvas() {
    const ctx = {
        font: '',
        fillStyle: '',
        globalCompositeOperation: 'source-over',
        imageSmoothingEnabled: true,
        textBaseline: 'alphabetic',
        textAlign: 'start',
        measureText: () => ({ width: 6 }),
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        fillText: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        putImageData: vi.fn(),
        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
    };
    return {
        width: 0,
        height: 0,
        style: {} as Record<string, string>,
        getContext: () => ctx,
        ctx,
    };
}

describe('createField quiet-zone layout caching', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        ResizeObserver: globalThis.ResizeObserver,
    };

    afterEach(() => {
        vi.useRealTimers();
        Object.assign(globalThis, orig);
    });

    it('recomputes quiet-zone DOM rects only on scroll/resize/setQuiet instead of every animation frame', () => {
        vi.useFakeTimers();
        const listeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const add = (name: string, fn: (...args: unknown[]) => void) => {
            if (!listeners.has(name)) listeners.set(name, new Set());
            listeners.get(name)!.add(fn);
        };
        const remove = (name: string, fn: (...args: unknown[]) => void) => {
            listeners.get(name)?.delete(fn);
        };

        let nextRafId = 1;
        const rafQueue = new Map<number, (ts: number) => void>();
        const requestAnimationFrameMock = (cb: (ts: number) => void) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        };
        const cancelAnimationFrameMock = (id: number) => {
            rafQueue.delete(id);
        };

        const win = {
            innerWidth: 120,
            innerHeight: 120,
            devicePixelRatio: 1,
            scrollY: 0,
            addEventListener: add,
            removeEventListener: remove,
            getSelection: () => null,
            requestIdleCallback: undefined,
        };
        const doc = {
            hidden: false,
            documentElement: {
                scrollHeight: 2000,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            },
            body: {},
            createElement: () => createFakeCanvas(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            fonts: undefined,
        };

        Object.assign(globalThis, {
            window: win,
            document: doc,
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            requestAnimationFrame: requestAnimationFrameMock,
            cancelAnimationFrame: cancelAnimationFrameMock,
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
        });

        const canvas = createFakeCanvas();
        const field = createField(canvas as unknown as HTMLCanvasElement, { marks: 'dots', pitch: 12 });
        const rectSpies = Array.from({ length: 4 }, (_, i) => ({
            el: {
                getBoundingClientRect: vi.fn(() => ({
                    left: 10,
                    right: 100,
                    top: i * 20,
                    bottom: i * 20 + 18,
                    width: 90,
                    height: 18,
                })),
            },
        }));
        field.setQuiet(rectSpies.map((r) => r.el));

        // Trigger initial build (START_DELAY_MS = 300) and flush RAF to fill & draw first frame.
        vi.advanceTimersByTime(350);
        let now = 1000;
        const flushFrame = () => {
            now += 100;
            const entries = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of entries) cb(now);
            vi.advanceTimersByTime(100);
        };

        flushFrame();
        const afterFirstDraw = rectSpies.reduce((sum, r) => sum + r.el.getBoundingClientRect.mock.calls.length, 0);
        expect(afterFirstDraw).toBe(rectSpies.length);

        // 15 more stationary frames (no scroll, no resize, no setQuiet) should do ZERO DOM rect queries.
        for (let i = 0; i < 15; i += 1) {
            flushFrame();
        }
        const afterIdleFrames = rectSpies.reduce((sum, r) => sum + r.el.getBoundingClientRect.mock.calls.length, 0);
        expect(afterIdleFrames).toBe(afterFirstDraw);

        // A real scroll invalidates the quiet-zone cache and re-reads rects exactly once on the next frame.
        win.scrollY = 240;
        for (const fn of listeners.get('scroll') ?? []) fn();
        flushFrame();
        const afterScroll = rectSpies.reduce((sum, r) => sum + r.el.getBoundingClientRect.mock.calls.length, 0);
        expect(afterScroll).toBe(afterFirstDraw + rectSpies.length);

        field.destroy();
    });
});
