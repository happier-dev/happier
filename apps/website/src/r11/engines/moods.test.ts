import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSky } from './moods.js';

describe('createSky scroll coalescing and hidden-tab pause', () => {
    const orig = {
        addEventListener: globalThis.addEventListener,
        removeEventListener: globalThis.removeEventListener,
        document: globalThis.document,
        innerWidth: (globalThis as Record<string, unknown>).innerWidth,
        innerHeight: (globalThis as Record<string, unknown>).innerHeight,
        scrollY: (globalThis as Record<string, unknown>).scrollY,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        ResizeObserver: globalThis.ResizeObserver,
    };

    afterEach(() => {
        vi.useRealTimers();
        Object.assign(globalThis, orig);
    });

    it('coalesces rapid scroll events into one rAF paint and stops interval ticks while hidden', () => {
        vi.useFakeTimers();
        const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const rafQueue = new Map<number, (ts: number) => void>();
        let nextRaf = 1;

        const clearRect = vi.fn();
        const ctx = {
            clearRect,
            createRadialGradient: () => ({ addColorStop: vi.fn() }),
            fillStyle: '',
            fillRect: vi.fn(),
        };
        const canvas = { width: 96, height: 54, getContext: () => ctx };
        const doc = {
            hidden: false,
            body: {},
            querySelectorAll: () => [],
            addEventListener: (name: string, fn: (...args: unknown[]) => void) => {
                if (!docListeners.has(name)) docListeners.set(name, new Set());
                docListeners.get(name)!.add(fn);
            },
            removeEventListener: (name: string, fn: (...args: unknown[]) => void) => {
                docListeners.get(name)?.delete(fn);
            },
        };

        Object.assign(globalThis, {
            innerWidth: 1280,
            innerHeight: 720,
            scrollY: 0,
            document: doc,
            addEventListener: (name: string, fn: (...args: unknown[]) => void) => {
                if (!winListeners.has(name)) winListeners.set(name, new Set());
                winListeners.get(name)!.add(fn);
            },
            removeEventListener: (name: string, fn: (...args: unknown[]) => void) => {
                winListeners.get(name)?.delete(fn);
            },
            requestAnimationFrame: (cb: (ts: number) => void) => {
                const id = nextRaf++;
                rafQueue.set(id, cb);
                return id;
            },
            cancelAnimationFrame: (id: number) => {
                rafQueue.delete(id);
            },
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
        });

        createSky(canvas as unknown as HTMLCanvasElement, { theme: 'dark', motion: true });
        clearRect.mockClear();

        // 20 rapid scroll events within one frame must queue only 1 paint, not 20.
        for (let i = 0; i < 20; i += 1) {
            (globalThis as Record<string, unknown>).scrollY = i * 30;
            for (const fn of winListeners.get('scroll') ?? []) fn();
        }
        expect(rafQueue.size).toBe(1);
        const queued = [...rafQueue.values()];
        rafQueue.clear();
        for (const cb of queued) cb(16);
        expect(clearRect).toHaveBeenCalledTimes(1);

        // Backgrounding the tab must clear the interval so zero timers fire while hidden.
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(vi.getTimerCount()).toBe(0);

        // Returning to foreground resumes the sky loop.
        doc.hidden = false;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(vi.getTimerCount()).toBeGreaterThan(0);
    });
});
