import { afterEach, describe, expect, it, vi } from 'vitest';
import { createStage } from './stage.js';

function createFakeCanvas() {
    let width = 0;
    let height = 0;
    let widthSets = 0;
    const styleWrites = new Map<string, number>();
    const rawStyle: Record<string, string> = {};
    const style = new Proxy(rawStyle, {
        set(target, prop, value) {
            const key = String(prop);
            styleWrites.set(key, (styleWrites.get(key) ?? 0) + 1);
            target[key] = String(value);
            return true;
        },
    });
    const ctx = {
        font: '',
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: 'butt',
        globalAlpha: 1,
        globalCompositeOperation: 'source-over',
        imageSmoothingEnabled: true,
        imageSmoothingQuality: 'low',
        textBaseline: 'alphabetic',
        textAlign: 'start',
        beginPath: vi.fn(),
        arc: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        putImageData: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        clip: vi.fn(),
        moveTo: vi.fn(),
        lineTo: vi.fn(),
        closePath: vi.fn(),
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
        styleWrites,
        style,
        className: '',
        classList: { add: vi.fn(), remove: vi.fn(), toggle: vi.fn() },
        setAttribute: vi.fn(),
        getContext: () => ctx,
        ctx,
    };
}

describe('createStage Pass 2 performance contracts', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        ResizeObserver: globalThis.ResizeObserver,
        IntersectionObserver: globalThis.IntersectionObserver,
        Worker: globalThis.Worker,
        ImageData: globalThis.ImageData,
        devicePixelRatio: (globalThis as { devicePixelRatio?: number }).devicePixelRatio,
        addEventListener: globalThis.addEventListener,
        removeEventListener: globalThis.removeEventListener,
    };

    afterEach(() => {
        vi.useRealTimers();
        Object.assign(globalThis, orig);
    });

    it('caches host rect on pointermove, skips scroll layout reads when light!==scroll, avoids backing-store/style churn, and pauses cleanly when hidden/offscreen', () => {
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
        const cancelAnimationFrameMock = vi.fn((id: number) => {
            rafQueue.delete(id);
        });
        const requestAnimationFrameMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRafId++;
            rafQueue.set(id, cb);
            return id;
        });

        let scrollLayoutReads = 0;
        const scrollingElement = {
            get scrollTop() {
                scrollLayoutReads += 1;
                return 120;
            },
            get scrollHeight() {
                scrollLayoutReads += 1;
                return 3000;
            },
            get clientHeight() {
                scrollLayoutReads += 1;
                return 800;
            },
        };

        const createdCanvases: ReturnType<typeof createFakeCanvas>[] = [];
        const doc = {
            hidden: false,
            scrollingElement,
            createElement: () => {
                const c = createFakeCanvas();
                createdCanvases.push(c);
                return c;
            },
            addEventListener: addTo(docListeners),
            removeEventListener: removeFrom(docListeners),
        };

        const workerRef: { current: { postMessage: ReturnType<typeof vi.fn>; onmessage: ((ev: { data: unknown }) => void) | null; terminate: ReturnType<typeof vi.fn> } | null } = { current: null };
        class FakeWorker {
            postMessage = vi.fn();
            onmessage: ((ev: { data: unknown }) => void) | null = null;
            terminate = vi.fn();
            constructor() {
                workerRef.current = this;
            }
        }

        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean }>) => void) | null } = { cb: null };
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            disconnect() {}
        }

        class FakeImageData {
            data: Uint8ClampedArray;
            width: number;
            height: number;
            constructor(a: Uint8ClampedArray | number, b: number, c?: number) {
                if (typeof a === 'number') {
                    this.width = a;
                    this.height = b;
                    this.data = new Uint8ClampedArray(a * b * 4);
                } else {
                    this.data = a;
                    this.width = b;
                    this.height = c ?? 1;
                }
            }
        }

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
            Worker: FakeWorker,
            ImageData: FakeImageData,
        });

        const hostListeners = new Map<string, Set<(...args: unknown[]) => void>>();
        const getBoundingClientRect = vi.fn(() => ({ left: 0, top: 0, width: 320, height: 240, right: 320, bottom: 240 }));
        const host = {
            appendChild: vi.fn(),
            replaceChildren: vi.fn(),
            getBoundingClientRect,
            addEventListener: addTo(hostListeners),
            removeEventListener: removeFrom(hostListeners),
        };

        const stage = createStage(host as unknown as HTMLElement, {
            style: 'glyph',
            light: 'cursor',
            jobMs: 80,
            theme: 'dark',
        });

        const rectAfterInit = getBoundingClientRect.mock.calls.length;
        expect(rectAfterInit).toBe(1);

        // 1) 25 pointermove events on host should perform ZERO getBoundingClientRect() calls.
        for (let i = 0; i < 25; i += 1) {
            for (const fn of hostListeners.get('pointermove') ?? []) {
                fn({ clientX: 50 + i * 4, clientY: 60 + i * 2 });
            }
        }
        expect(getBoundingClientRect.mock.calls.length).toBe(rectAfterInit);

        // 2) 20 scroll events when light !== 'scroll' must NOT read scrollingElement layout properties.
        for (let i = 0; i < 20; i += 1) {
            for (const fn of winListeners.get('scroll') ?? []) fn();
        }
        expect(scrollLayoutReads).toBe(0);

        // 3) Repeated worker replies of the same dimensions must NOT reallocate backing stores or rewrite bloom.style.filter.
        let now = 5000;
        const flushOne = () => {
            now += 100;
            const entries = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of entries) cb(now);
        };
        flushOne();
        expect(workerRef.current?.postMessage).toHaveBeenCalled();

        const firstJob = workerRef.current!.postMessage.mock.calls[0][0];
        const cellCount = firstJob.cols * firstJob.rows;
        const bloomCanvas = createdCanvases[2]; // [main, masked, bloom, under, paintCanvas, color, bits, glow, glyphLayer]
        const paintCanvas = createdCanvases[4];
        const colorCanvas = createdCanvases[5];

        const deliverJob = (id: number) => {
            workerRef.current!.onmessage?.({
                data: {
                    id,
                    ms: 2,
                    cov: new Float32Array(cellCount).fill(0.5),
                    rgb: new Uint8ClampedArray(cellCount * 4).fill(180),
                    body: new Uint8ClampedArray(cellCount * 4).fill(120),
                    dots: null,
                    limb: null,
                },
            });
        };

        deliverJob(firstJob.id);
        flushOne();
        const paintWidthSetsAfterFirst = paintCanvas.widthSets;
        const colorWidthSetsAfterFirst = colorCanvas.widthSets;
        const bloomFilterWritesAfterFirst = bloomCanvas.styleWrites.get('filter') ?? 0;

        for (let i = 0; i < 8; i += 1) {
            now += 120;
            flushOne();
            const job = workerRef.current!.postMessage.mock.calls.at(-1)?.[0];
            if (job) {
                deliverJob(job.id);
                flushOne();
            }
        }
        expect(paintCanvas.widthSets).toBe(paintWidthSetsAfterFirst);
        expect(colorCanvas.widthSets).toBe(colorWidthSetsAfterFirst);
        expect(bloomCanvas.styleWrites.get('filter') ?? 0).toBe(bloomFilterWritesAfterFirst);

        // 4) Going offscreen or hidden stops pending rAF/timers immediately.
        doc.hidden = true;
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(rafQueue.size).toBe(0);

        doc.hidden = false;
        ioRef.cb?.([{ isIntersecting: false }]);
        for (const fn of docListeners.get('visibilitychange') ?? []) fn();
        expect(rafQueue.size).toBe(0);

        stage.destroy();
    });
});
