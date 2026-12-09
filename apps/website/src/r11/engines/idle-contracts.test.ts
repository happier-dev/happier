import { afterEach, describe, expect, it, vi } from 'vitest';

function createFakeCanvas() {
    let width = 0;
    let height = 0;
    const ctx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        beginPath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
    };
    return {
        get width() {
            return width;
        },
        set width(v: number) {
            width = v;
        },
        get height() {
            return height;
        },
        set height(v: number) {
            height = v;
        },
        style: {} as Record<string, string>,
        parentElement: { clientWidth: 320 },
        getContext: () => ctx,
        ctx,
    };
}

describe('supporter-planet, figures, and actions Pass 2 idle/hover contracts', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        IntersectionObserver: globalThis.IntersectionObserver,
        devicePixelRatio: (globalThis as { devicePixelRatio?: number }).devicePixelRatio,
        innerWidth: (globalThis as { innerWidth?: number }).innerWidth,
        innerHeight: (globalThis as { innerHeight?: number }).innerHeight,
        addEventListener: globalThis.addEventListener,
        removeEventListener: globalThis.removeEventListener,
    };

    afterEach(() => {
        vi.useRealTimers();
        vi.resetModules();
        Object.assign(globalThis, orig);
    });

    it('supporter-planet caches canvas rect on pointermove and blits cached settled base instead of redrawing all dots per hover', async () => {
        const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const addTo = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            if (!map.has(name)) map.set(name, new Set());
            map.get(name)!.add(fn);
        };
        const removeFrom = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            map.get(name)?.delete(fn);
        };

        const doc = {
            hidden: false,
            documentElement: { dataset: { theme: 'dark' }, classList: { contains: () => false } },
            createElement: () => createFakeCanvas(),
            addEventListener: addTo(docListeners),
            removeEventListener: removeFrom(docListeners),
        };

        Object.assign(globalThis, {
            window: {
                devicePixelRatio: 1,
                matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
                addEventListener: addTo(winListeners),
                removeEventListener: removeFrom(winListeners),
            },
            devicePixelRatio: 1,
            document: doc,
            addEventListener: addTo(winListeners),
            removeEventListener: removeFrom(winListeners),
            matchMedia: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            IntersectionObserver: undefined,
        });

        const { mountSupporterPlanet } = await import('./supporter-planet.js');
        const cv = createFakeCanvas();
        const cvListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const getBoundingClientRect = vi.fn(() => ({ left: 0, top: 0, width: 320, height: 320 }));
        Object.assign(cv, {
            getBoundingClientRect,
            addEventListener: addTo(cvListeners),
            removeEventListener: removeFrom(cvListeners),
        });
        const tip = { hidden: true, innerHTML: '', style: {} as Record<string, string> };
        const cap = { innerHTML: '' };
        const figure = {
            querySelector: (sel: string) => (sel === '[data-wp-canvas]' ? cv : sel === '[data-tip]' ? tip : cap),
        };

        const planet = mountSupporterPlanet(figure as unknown as Element);
        const entries = Array.from({ length: 300 }, (_, i) => ({ number: i + 1, name: `Supporter ${i + 1}`, since: 2026 }));
        planet.show({ schemaVersion: 1, generatedAt: '', total: 300, entries });

        cv.ctx.arc.mockClear();
        cv.ctx.fill.mockClear();
        getBoundingClientRect.mockClear();

        // Sweep pointer across 25 positions over the planet.
        for (let i = 0; i < 25; i += 1) {
            for (const fn of cvListeners.get('pointermove') ?? []) {
                fn({ clientX: 80 + i * 6, clientY: 160 + (i % 5) * 8 });
            }
        }

        // Rect is cached (at most 1 read across 25 pointermoves, not 25).
        expect(getBoundingClientRect.mock.calls.length).toBeLessThanOrEqual(1);
        // Settled base is cached as offscreen canvas -> hover redraws use drawImage + at most 1 stroke ring, NOT 300+ arc()+fill() calls per hover!
        expect(cv.ctx.fill.mock.calls.length).toBe(0);
    });

    it('actions hero stops its 1800ms interval whenever offscreen, hidden, or paused', async () => {
        vi.useFakeTimers();
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const addTo = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            if (!map.has(name)) map.set(name, new Set());
            map.get(name)!.add(fn);
        };
        const removeFrom = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            map.get(name)?.delete(fn);
        };

        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean }>) => void) | null } = { cb: null };
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            disconnect() {}
        }

        const doc = {
            hidden: false,
            createElement: () => createFakeCanvas(),
            addEventListener: addTo(docListeners),
            removeEventListener: removeFrom(docListeners),
        };

        Object.assign(globalThis, {
            window: {},
            document: doc,
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            IntersectionObserver: FakeIO,
        });

        const { default: actionsData } = await import('../data/actions.js');
        const rootListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const surfItems = Array.from({ length: 4 }, () => ({ toggleAttribute: vi.fn() }));
        const keyEl = { textContent: '' };
        const cardEl = { innerHTML: '', firstElementChild: null };
        const root = {
            isConnected: true,
            querySelector: (sel: string) => {
                if (sel === '[data-hero-card]') return cardEl;
                if (sel === '[data-hero-k]') return keyEl;
                return null;
            },
            querySelectorAll: (sel: string) => {
                if (sel === '[data-hero-s]') return surfItems;
                return [];
            },
            addEventListener: addTo(rootListeners),
            removeEventListener: removeFrom(rootListeners),
        };
        const stage = { querySelector: (sel: string) => (sel === '[data-ac-hero]' ? root : null) };

        actionsData.hero.mount(stage);

        // Offscreen initially -> ZERO intervals started!
        expect(setIntervalSpy).toHaveBeenCalledTimes(0);

        // Entering viewport starts exactly 1 interval.
        ioRef.cb?.([{ isIntersecting: true }]);
        expect(setIntervalSpy).toHaveBeenCalledTimes(1);

        // Leaving viewport immediately clears the interval.
        ioRef.cb?.([{ isIntersecting: false }]);
        expect(clearIntervalSpy).toHaveBeenCalledTimes(1);

        // Re-entering starts interval; hiding document clears it immediately.
        ioRef.cb?.([{ isIntersecting: true }]);
        expect(setIntervalSpy).toHaveBeenCalledTimes(2);
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(clearIntervalSpy).toHaveBeenCalledTimes(2);

        // Resuming visible restarts interval; pointerenter pauses and clears it.
        doc.hidden = false;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(setIntervalSpy).toHaveBeenCalledTimes(3);
        for (const fn of rootListeners.get('pointerenter') ?? []) fn();
        expect(clearIntervalSpy).toHaveBeenCalledTimes(3);
    });

    it('figures armLook schedules zero rAFs and zero rect queries on pointermove when no [data-look] bot is in view', async () => {
        const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const addTo = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            if (!map.has(name)) map.set(name, new Set());
            map.get(name)!.add(fn);
        };
        const removeFrom = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            map.get(name)?.delete(fn);
        };

        const rafMock = vi.fn(() => 1);
        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean; target: unknown }>) => void) | null } = { cb: null };
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean; target: unknown }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        }
        class FakeWorker {
            onmessage = null;
            postMessage = vi.fn();
            terminate = vi.fn();
        }

        const getBoundingClientRect = vi.fn(() => ({ left: 100, top: 200, width: 48, height: 48, bottom: 248 }));
        const lookEl = {
            firstElementChild: createFakeCanvas(),
            dataset: { bot: 'cleo', size: '48' },
            getBoundingClientRect,
        };

        const doc = {
            hidden: false,
            documentElement: { dataset: { theme: 'dark' }, classList: { contains: () => false } },
            querySelectorAll: (sel: string) => (sel === '[data-look]' ? [lookEl] : []),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        };

        const origWorker = (globalThis as { Worker?: unknown }).Worker;
        try {
            Object.assign(globalThis, {
                window: {
                    devicePixelRatio: 1,
                    matchMedia: (q: string) => ({ matches: q.includes('pointer: fine'), addEventListener: vi.fn(), removeEventListener: vi.fn() }),
                    addEventListener: addTo(winListeners),
                    removeEventListener: removeFrom(winListeners),
                },
                innerWidth: 1200,
                innerHeight: 800,
                document: doc,
                addEventListener: addTo(winListeners),
                removeEventListener: removeFrom(winListeners),
                matchMedia: (q: string) => ({ matches: q.includes('pointer: fine'), addEventListener: vi.fn(), removeEventListener: vi.fn() }),
                requestAnimationFrame: rafMock,
                IntersectionObserver: FakeIO,
                Worker: FakeWorker,
            });

            const { armLook } = await import('./figures.js');
            armLook();

            // 20 pointermove events while offscreen -> 0 rAFs, 0 getBoundingClientRect() calls!
            for (let i = 0; i < 20; i += 1) {
                for (const fn of winListeners.get('pointermove') ?? []) fn({ clientX: 200 + i * 5 });
            }
            expect(rafMock).toHaveBeenCalledTimes(0);
            expect(getBoundingClientRect).toHaveBeenCalledTimes(0);

            // Entering viewport allows pointermove to schedule rAF; hiding document suppresses it again.
            ioRef.cb?.([{ isIntersecting: true, target: lookEl }]);
            for (const fn of winListeners.get('pointermove') ?? []) fn({ clientX: 300 });
            expect(rafMock).toHaveBeenCalledTimes(1);

            doc.hidden = true;
            for (const fn of winListeners.get('pointermove') ?? []) fn({ clientX: 320 });
            expect(rafMock).toHaveBeenCalledTimes(1);
        } finally {
            (globalThis as { Worker?: unknown }).Worker = origWorker;
        }
    });
});
