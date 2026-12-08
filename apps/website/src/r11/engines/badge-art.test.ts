import { afterEach, describe, expect, it, vi } from 'vitest';
import { liveBadge } from './badge-art.js';

describe('liveBadge backing-store stability and visibility lifecycle', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        IntersectionObserver: globalThis.IntersectionObserver,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
    };

    afterEach(() => {
        vi.useRealTimers();
        Object.assign(globalThis, orig);
    });

    it('sizes canvas once instead of reallocating backing store every frame and resumes after visibilitychange', () => {
        vi.useFakeTimers();
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean }>) => void> = [];
        const rafQueue = new Map<number, (ts: number) => void>();
        let nextRaf = 1;

        const doc = {
            hidden: false,
            addEventListener: (name: string, fn: (...args: unknown[]) => void) => {
                if (!docListeners.has(name)) docListeners.set(name, new Set());
                docListeners.get(name)!.add(fn);
            },
            removeEventListener: (name: string, fn: (...args: unknown[]) => void) => {
                docListeners.get(name)?.delete(fn);
            },
        };

        Object.assign(globalThis, {
            window: { devicePixelRatio: 2 },
            document: doc,
            matchMedia: () => ({ matches: false }),
            IntersectionObserver: class {
                constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                    ioCallbacks.push(cb);
                }
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: (cb: (ts: number) => void) => {
                const id = nextRaf++;
                rafQueue.set(id, cb);
                return id;
            },
            cancelAnimationFrame: (id: number) => {
                rafQueue.delete(id);
            },
        });

        let widthWrites = 0;
        let _w = 0;
        let _h = 0;
        const clearRect = vi.fn();
        const ctx = {
            setTransform: vi.fn(),
            clearRect,
            save: vi.fn(),
            restore: vi.fn(),
            beginPath: vi.fn(),
            arc: vi.fn(),
            moveTo: vi.fn(),
            fill: vi.fn(),
            fillStyle: '',
            createRadialGradient: () => ({ addColorStop: vi.fn() }),
        };
        const canvas = {
            get width() { return _w; },
            set width(v: number) { widthWrites += 1; _w = v; },
            get height() { return _h; },
            set height(v: number) { _h = v; },
            style: {} as Record<string, string>,
            getContext: () => ctx,
        };

        const handle = liveBadge(canvas as unknown as HTMLCanvasElement, 'smile', { size: 96 });
        for (const cb of ioCallbacks) cb([{ isIntersecting: true }]);

        // Run 8 animation ticks (~600ms).
        let now = 1000;
        for (let i = 0; i < 8; i += 1) {
            now += 80;
            const entries = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of entries) cb(now);
            vi.advanceTimersByTime(80);
        }

        // Canvas backing store must be sized ONCE, never destroyed & reallocated per frame.
        expect(widthWrites).toBe(1);
        expect(clearRect.mock.calls.length).toBeGreaterThanOrEqual(5);

        // Hide tab -> pauses; unhide tab -> must resume painting instead of staying frozen.
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        const entriesWhileHidden = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of entriesWhileHidden) cb((now += 80));
        vi.advanceTimersByTime(200);
        const paintsAfterHide = clearRect.mock.calls.length;

        doc.hidden = false;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        vi.advanceTimersByTime(100);
        const entriesAfterShow = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of entriesAfterShow) cb((now += 100));
        expect(clearRect.mock.calls.length).toBeGreaterThan(paintsAfterHide);

        handle.stop();
    });
});
