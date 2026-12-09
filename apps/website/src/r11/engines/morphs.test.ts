import { afterEach, describe, expect, it, vi } from 'vitest';

function createFakeCanvas(onOpacityWrite?: () => void) {
    let width = 0;
    let height = 0;
    let widthSets = 0;
    const rawStyle: Record<string, string> = {};
    const style = new Proxy(rawStyle, {
        set(target, prop, value) {
            if (prop === 'opacity') onOpacityWrite?.();
            target[String(prop)] = String(value);
            return true;
        },
    });
    const ctx = {
        font: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        lineJoin: 'miter',
        globalAlpha: 1,
        textBaseline: 'alphabetic',
        textAlign: 'start',
        beginPath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        fillText: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        translate: vi.fn(),
        createLinearGradient: () => ({ addColorStop: vi.fn() }),
        getImageData: (x: number, y: number, w: number, h: number) => ({
            width: w,
            height: h,
            data: new Uint8ClampedArray(w * h * 4).fill(220),
        }),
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
        style,
        className: '',
        dataset: {} as Record<string, string>,
        isConnected: true,
        setAttribute: vi.fn(),
        remove: vi.fn(),
        getContext: () => ctx,
        ctx,
    };
}

describe('stepmorph and icon-morph Pass 2 performance contracts', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        getComputedStyle: globalThis.getComputedStyle,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        IntersectionObserver: globalThis.IntersectionObserver,
        Path2D: (globalThis as { Path2D?: unknown }).Path2D,
        devicePixelRatio: (globalThis as { devicePixelRatio?: number }).devicePixelRatio,
        innerWidth: (globalThis as { innerWidth?: number }).innerWidth,
        innerHeight: (globalThis as { innerHeight?: number }).innerHeight,
        scrollY: (globalThis as { scrollY?: number }).scrollY,
        addEventListener: globalThis.addEventListener,
        removeEventListener: globalThis.removeEventListener,
    };

    afterEach(() => {
        vi.useRealTimers();
        vi.resetModules();
        Object.assign(globalThis, orig);
    });

    it('stepmorph avoids per-frame fx.width reallocations and getComputedStyle calls during animation', async () => {
        vi.useFakeTimers();
        const docListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const addDoc = (name: string, fn: (...args: unknown[]) => void) => {
            if (!docListeners.has(name)) docListeners.set(name, new Set());
            docListeners.get(name)!.add(fn);
        };
        const removeDoc = (name: string, fn: (...args: unknown[]) => void) => {
            docListeners.get(name)?.delete(fn);
        };

        let nextRafId = 1;
        const rafQueue = new Map<number, (ts: number) => void>();
        const requestAnimationFrameMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });
        const cancelAnimationFrameMock = vi.fn((id: number) => {
            rafQueue.delete(id);
        });

        const canvases: ReturnType<typeof createFakeCanvas>[] = [];
        const doc = {
            hidden: false,
            documentElement: { dataset: { theme: 'dark', motion: 'on' }, classList: { contains: () => false } },
            createElement: () => {
                const c = createFakeCanvas();
                canvases.push(c);
                return c;
            },
            addEventListener: addDoc,
            removeEventListener: removeDoc,
        };

        const getComputedStyleMock = vi.fn(() => ({
            getPropertyValue: () => 'rgba(243,241,236,.42)',
        }));

        class FakePath2D {
            addPath() {}
            roundRect() {}
            arc() {}
        }

        Object.assign(globalThis, {
            window: {
                devicePixelRatio: 1,
                matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            },
            devicePixelRatio: 1,
            document: doc,
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            getComputedStyle: getComputedStyleMock,
            requestAnimationFrame: requestAnimationFrameMock,
            cancelAnimationFrame: cancelAnimationFrameMock,
            Path2D: FakePath2D,
        });

        const { attachStepMorph } = await import('./stepmorph.js');
        const host = { appendChild: vi.fn() };
        const morph = attachStepMorph(host as unknown as HTMLElement, { from: '1', to: 'terminal', size: 30 });
        const fxCanvas = canvases[1];

        morph.play(0);
        vi.advanceTimersByTime(10);

        const widthSetsBeforeAnim = fxCanvas.widthSets;
        const styleReadsBeforeAnim = getComputedStyleMock.mock.calls.length;

        // Run 15 animation frames (~450ms of the 920ms morph).
        let now = performance.now();
        for (let i = 0; i < 15; i += 1) {
            now += 30;
            const entries = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of entries) cb(now);
        }

        // Zero per-frame GPU backing-store reallocations and zero per-frame getComputedStyle() calls!
        expect(fxCanvas.widthSets).toBe(widthSetsBeforeAnim);
        expect(getComputedStyleMock.mock.calls.length).toBe(styleReadsBeforeAnim);

        // Hiding the tab immediately finishes and cancels rAF.
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(rafQueue.size).toBe(0);
        expect(morph.state).toBe('done');

        morph.destroy();
    });

    it('icon-morph batches getBoundingClientRect reads before opacity writes, reuses numeral scratch canvas, and removes scroll listener once all morphs finish', async () => {
        vi.useFakeTimers();
        const winListeners = new Map<string, Set<(...args: unknown[]) => void>>();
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
        const requestAnimationFrameMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });
        const cancelAnimationFrameMock = vi.fn((id: number) => {
            rafQueue.delete(id);
        });

        const ioCallbacks: Array<(entries: Array<{ isIntersecting: boolean; target: unknown; boundingClientRect: { top: number; left: number } }>) => void> = [];
        class FakeIO {
            cb: (entries: Array<{ isIntersecting: boolean; target: unknown; boundingClientRect: { top: number; left: number } }>) => void;
            constructor(cb: (entries: Array<{ isIntersecting: boolean; target: unknown; boundingClientRect: { top: number; left: number } }>) => void) {
                this.cb = cb;
                ioCallbacks.push(cb);
            }
            observe() {}
            unobserve() {}
            disconnect() {}
        }

        let createdCanvasCount = 0;
        const doc = {
            hidden: false,
            documentElement: { dataset: { theme: 'dark', motion: 'on' }, classList: { contains: () => false } },
            body: { appendChild: vi.fn() },
            createElement: () => {
                createdCanvasCount += 1;
                return createFakeCanvas();
            },
            addEventListener: addTo(docListeners),
            removeEventListener: removeFrom(docListeners),
        };

        class FakePath2D {
            addPath() {}
            roundRect() {}
            arc() {}
        }

        Object.assign(globalThis, {
            window: {
                devicePixelRatio: 1,
                matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
                addEventListener: addTo(winListeners),
                removeEventListener: removeFrom(winListeners),
            },
            devicePixelRatio: 1,
            innerWidth: 1200,
            innerHeight: 800,
            scrollY: 100,
            document: doc,
            addEventListener: addTo(winListeners),
            removeEventListener: removeFrom(winListeners),
            matchMedia: () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() }),
            requestAnimationFrame: requestAnimationFrameMock,
            cancelAnimationFrame: cancelAnimationFrameMock,
            IntersectionObserver: FakeIO,
            Path2D: FakePath2D,
        });

        const { armR11IconMorphs } = await import('./icon-morph.js');
        const ops: string[] = [];
        const items = Array.from({ length: 4 }, (_, idx) => {
            const cv = createFakeCanvas(() => ops.push(`write:${idx}`));
            cv.dataset = { dotIcon: 'terminal', size: '36' };
            (cv as unknown as { getBoundingClientRect: () => unknown }).getBoundingClientRect = () => {
                ops.push(`read:${idx}`);
                return { left: 100 + idx * 40, top: 200, bottom: 236, width: 36, height: 36 };
            };
            return {
                querySelector: () => cv,
                cv,
            };
        });

        const root = {
            querySelectorAll: (sel: string) => {
                if (sel === '.ed-gets__list > li') return items;
                return [];
            },
            querySelector: () => null,
        };

        armR11IconMorphs(root as unknown as HTMLElement);
        const canvasCountBeforeMorphs = createdCanvasCount;
        expect(winListeners.get('scroll')?.size ?? 0).toBe(1);

        // Trigger all 4 rows intersecting together
        const rowIO = ioCallbacks.at(-1)!;
        rowIO(items.map((li, idx) => ({ isIntersecting: true, target: li, boundingClientRect: { top: 200, left: idx * 40 } })));

        // Advance timers so all 4 start playing
        await vi.advanceTimersByTimeAsync(500);

        // Scratch canvas reuse: 4 numbered rows should allocate at most 2 canvases total (1 doticon scratch + 1 numeral scratch, not 4 numeral canvases!).
        expect(createdCanvasCount - canvasCountBeforeMorphs).toBeLessThanOrEqual(2);

        // Run one overlay rAF frame and assert ALL reads happen before ANY write (no interleaved read/write layout thrashing).
        ops.length = 0;
        const entries = [...rafQueue.entries()];
        rafQueue.clear();
        const now = performance.now() + 100;
        for (const [, cb] of entries) cb(now);

        const firstWriteIdx = ops.findIndex((o) => o.startsWith('write:'));
        const lastReadIdx = ops.map((o, i) => (o.startsWith('read:') ? i : -1)).reduce((a, b) => Math.max(a, b), -1);
        expect(firstWriteIdx).toBeGreaterThan(-1);
        expect(lastReadIdx).toBeLessThan(firstWriteIdx);

        // Once all items finish, the window scroll listener must be automatically removed!
        expect(winListeners.get('scroll')?.size ?? 0).toBe(0);
    });
});
