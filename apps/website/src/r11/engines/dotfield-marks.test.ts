import { afterEach, describe, expect, it, vi } from 'vitest';

function createFakeCanvas() {
    let width = 0;
    let height = 0;
    let widthSets = 0;
    const ctx = {
        fillStyle: '',
        globalCompositeOperation: 'source-over',
        imageSmoothingEnabled: true,
        beginPath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        stroke: vi.fn(),
        fill: vi.fn(),
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        putImageData: vi.fn(),
        createImageData: (w: number, h: number) => ({ width: w, height: h, data: new Uint8ClampedArray(w * h * 4) }),
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
    };
    return {
        get width() {
            return width;
        },
        set width(v: number) {
            widthSets += 1;
            width = v;
        },
        get height() {
            return height;
        },
        set height(v: number) {
            height = v;
        },
        get widthSets() {
            return widthSets;
        },
        style: {} as Record<string, string>,
        className: '',
        setAttribute: vi.fn(),
        remove: vi.fn(),
        getContext: () => ctx,
        ctx,
    };
}

describe('dotfield and marks Pass 2 performance contracts', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        ResizeObserver: globalThis.ResizeObserver,
        IntersectionObserver: globalThis.IntersectionObserver,
        devicePixelRatio: (globalThis as { devicePixelRatio?: number }).devicePixelRatio,
        addEventListener: globalThis.addEventListener,
        removeEventListener: globalThis.removeEventListener,
    };

    afterEach(() => {
        vi.useRealTimers();
        vi.resetModules();
        Object.assign(globalThis, orig);
    });

    it('dotfield caches host rect on pointermove and immediately cancels scheduled work on hidden/destroy', async () => {
        vi.useFakeTimers();
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const addTo = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            if (!map.has(name)) map.set(name, new Set());
            map.get(name)!.add(fn);
        };
        const removeFrom = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            map.get(name)?.delete(fn);
        };

        let nextRafId = 1;
        const rafQueue = new Map<number, (ts: number) => void>();
        const cancelAnimationFrameMock = vi.fn((id: number) => {
            rafQueue.delete(id);
        });
        const requestAnimationFrameMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });

        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean; target: unknown }>) => void) | null } = { cb: null };
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean; target: unknown }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        }

        const doc = {
            hidden: false,
            createElement: () => createFakeCanvas(),
            addEventListener: addTo(docListeners),
            removeEventListener: removeFrom(docListeners),
        };

        Object.assign(globalThis, {
            window: { devicePixelRatio: 1 },
            devicePixelRatio: 1,
            document: doc,
            addEventListener: addTo(winListeners),
            removeEventListener: removeFrom(winListeners),
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            requestAnimationFrame: requestAnimationFrameMock,
            cancelAnimationFrame: cancelAnimationFrameMock,
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            IntersectionObserver: FakeIO,
        });

        const { attachDots } = await import('./dotfield.js');
        const hostListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const getBoundingClientRect = vi.fn(() => ({ left: 10, top: 20, width: 160, height: 100 }));
        const host = {
            clientWidth: 160,
            clientHeight: 100,
            prepend: vi.fn(),
            getBoundingClientRect,
            addEventListener: addTo(hostListeners),
            removeEventListener: removeFrom(hostListeners),
        };

        const dots = attachDots(host as unknown as HTMLElement, { pitch: 12 });
        ioRef.cb?.([{ isIntersecting: true, target: host }]);

        // 20 pointermove events should read getBoundingClientRect at most once (cached) instead of 20 times.
        for (let i = 0; i < 20; i += 1) {
            for (const fn of hostListeners.get('pointermove') ?? []) {
                fn({ pointerType: 'mouse', clientX: 20 + i * 3, clientY: 30 + i * 2 });
            }
        }
        expect(getBoundingClientRect.mock.calls.length).toBeLessThanOrEqual(1);
        expect(rafQueue.size).toBeGreaterThan(0);

        // Hiding the document must immediately cancel any queued rAF/timer so 0 hidden wakeups occur.
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(rafQueue.size).toBe(0);
        const cancelsBefore = cancelAnimationFrameMock.mock.calls.length;
        expect(cancelsBefore).toBeGreaterThan(0);

        dots.destroy();
    });

    it('marks cancels pending rAF immediately when hidden, offscreen, or setActive(false) and cleans up on destroy', async () => {
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const addTo = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            if (!map.has(name)) map.set(name, new Set());
            map.get(name)!.add(fn);
        };
        const removeFrom = (map: Map<string, Set<(...args: unknown[]) => void>>) => (name: string, fn: (...args: unknown[]) => void) => {
            map.get(name)?.delete(fn);
        };

        let nextRafId = 1;
        const rafQueue = new Map<number, (ts: number) => void>();
        const cancelAnimationFrameMock = vi.fn((id: number) => {
            rafQueue.delete(id);
        });
        const requestAnimationFrameMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });

        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean }>) => void) | null } = { cb: null };
        const ioDisconnect = vi.fn();
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            disconnect = ioDisconnect;
        }

        const makeEl = () => ({
            className: '',
            dataset: {} as Record<string, string>,
            style: {} as Record<string, string>,
            hidden: false,
            setAttribute: vi.fn(),
            toggleAttribute: vi.fn(),
            appendChild: vi.fn(),
            append: vi.fn(),
            remove: vi.fn(),
        });

        const canvases: ReturnType<typeof createFakeCanvas>[] = [];
        const doc = {
            hidden: false,
            createElement: (tag: string) => {
                if (tag === 'canvas') {
                    const c = createFakeCanvas();
                    canvases.push(c);
                    return c;
                }
                return makeEl();
            },
            addEventListener: addTo(docListeners),
            removeEventListener: removeFrom(docListeners),
        };

        // Stub Image for markDots()
        class FakeImage {
            src = '';
            decode() {
                return Promise.resolve();
            }
        }

        const getImageDataMock = vi.fn(() => ({ data: new Uint8ClampedArray(64 * 64 * 4).fill(255) }));
        const origCreate = doc.createElement;
        doc.createElement = (tag: string) => {
            const el = origCreate(tag);
            if (tag === 'canvas') {
                (el as ReturnType<typeof createFakeCanvas> & { ctx: Record<string, unknown> }).ctx.getImageData = getImageDataMock;
            }
            return el;
        };

        Object.assign(globalThis, {
            window: { devicePixelRatio: 1 },
            devicePixelRatio: 1,
            document: doc,
            Image: FakeImage,
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            requestAnimationFrame: requestAnimationFrameMock,
            cancelAnimationFrame: cancelAnimationFrameMock,
            IntersectionObserver: FakeIO,
        });

        const { createMarks } = await import('./marks.js');
        const host = makeEl();
        const marks = createMarks(host as unknown as HTMLElement, {
            items: [{ id: 'claude', markup: '<circle cx="12" cy="12" r="8"/>', viewBox: '0 0 24 24' }],
            theme: 'dark',
            motion: true,
        });

        await marks.setSlots(
            [{ id: 'claude', x: 50, y: 50, size: 24, float: true, ax: 4, ay: 4, T: 20, ph: 0 }],
            { cx: 100, cy: 100, R: 80 },
            2,
        );
        expect(rafQueue.size).toBe(1);

        // setActive(false) must cancel the pending rAF immediately rather than waiting for another frame.
        marks.setActive(false, 0);
        expect(rafQueue.size).toBe(0);

        // Reactivate, then hide document -> must cancel rAF immediately.
        marks.setActive(true, 1);
        expect(rafQueue.size).toBe(1);
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(rafQueue.size).toBe(0);

        // Resume, then scroll offscreen -> must cancel rAF immediately.
        doc.hidden = false;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(rafQueue.size).toBe(1);
        ioRef.cb?.([{ isIntersecting: false }]);
        expect(rafQueue.size).toBe(0);

        // destroy() must disconnect IO and remove visibility listener.
        expect(typeof marks.destroy).toBe('function');
        marks.destroy();
        expect(ioDisconnect).toHaveBeenCalledTimes(1);
        expect(docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    });
});
