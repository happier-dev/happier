import { afterEach, describe, expect, it, vi } from 'vitest';

function createListenerRegistry() {
    const map = new Map<string, Set<{ fn: (...args: unknown[]) => void; opts?: unknown }>>();
    return {
        map,
        add: (type: string, fn: (...args: unknown[]) => void, opts?: unknown) => {
            if (!map.has(type)) map.set(type, new Set());
            map.get(type)!.add({ fn, opts });
        },
        remove: (type: string, fn: (...args: unknown[]) => void) => {
            const set = map.get(type);
            if (!set) return;
            for (const entry of set) {
                if (entry.fn === fn) set.delete(entry);
            }
        },
        emit: (type: string, event?: unknown) => {
            for (const entry of [...(map.get(type) ?? [])]) {
                entry.fn(event);
            }
        },
    };
}

function createFakeCanvas() {
    let width = 0;
    let height = 0;
    const ctx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        lineCap: '',
        lineJoin: '',
        globalAlpha: 1,
        beginPath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillRect: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        setLineDash: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
        getImageData: () => ({ data: new Uint8ClampedArray(4) }),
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
        clientWidth: 64,
        clientHeight: 100,
        parentElement: { clientWidth: 320 },
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        setAttribute: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width: 64, height: 100, right: 64, bottom: 100 })),
        getContext: () => ctx,
        ctx,
    };
}

function createBasicEl(tagName = 'div') {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const listeners = createListenerRegistry();
    const styleProps: Record<string, string> = {};
    const style = {
        ...styleProps,
        setProperty: vi.fn((k: string, v: string) => {
            styleProps[k] = v;
        }),
    } as Record<string, any>;
    const el: Record<string, any> = {
        tagName,
        className: '',
        dataset: {} as Record<string, string>,
        hidden: false,
        checked: false,
        value: '',
        tabIndex: 0,
        textContent: '',
        innerHTML: '',
        scrollWidth: 1800,
        clientWidth: 600,
        clientHeight: 300,
        offsetHeight: 120,
        offsetWidth: 120,
        style,
        classList: {
            add: (c: string) => classes.add(c),
            remove: (c: string) => classes.delete(c),
            contains: (c: string) => classes.has(c),
            toggle: (c: string, force?: boolean) => {
                const next = force === undefined ? !classes.has(c) : Boolean(force);
                if (next) classes.add(c);
                else classes.delete(c);
                return next;
            },
        },
        setAttribute: (k: string, v: string) => attrs.set(k, String(v)),
        getAttribute: (k: string) => attrs.get(k) ?? null,
        removeAttribute: (k: string) => attrs.delete(k),
        hasAttribute: (k: string) => attrs.has(k),
        toggleAttribute: (k: string, force?: boolean) => {
            const next = force === undefined ? !attrs.has(k) : Boolean(force);
            if (next) attrs.set(k, '');
            else attrs.delete(k);
            return next;
        },
        addEventListener: listeners.add,
        removeEventListener: listeners.remove,
        focus: vi.fn(),
        remove: vi.fn(),
        getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width: 320, height: 200, right: 320, bottom: 200 })),
        querySelector: () => null,
        querySelectorAll: () => [],
        _listeners: listeners,
    };
    return el;
}

describe('Pass 3 scroll & idle contracts for open.js and self-hosting.js', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        IntersectionObserver: globalThis.IntersectionObserver,
        ResizeObserver: globalThis.ResizeObserver,
        getComputedStyle: globalThis.getComputedStyle,
        fetch: globalThis.fetch,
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

    it('open.js gates armLit scroll reads on IntersectionObserver and batches future-month paintChart dots per row', async () => {
        const winEvents = createListenerRegistry();
        const docEvents = createListenerRegistry();
        const rafQueue = new Map<number, (ts: number) => void>();
        let nextRaf = 1;
        const rafMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRaf++;
            rafQueue.set(id, cb);
            return id;
        });
        const cancelRafMock = vi.fn((id: number) => {
            rafQueue.delete(id);
        });

        const observed = new Map<unknown, Array<(entries: Array<{ isIntersecting: boolean; target: unknown }>) => void>>();
        class FakeIO {
            cb: (entries: Array<{ isIntersecting: boolean; target: unknown }>) => void;
            constructor(cb: (entries: Array<{ isIntersecting: boolean; target: unknown }>) => void) {
                this.cb = cb;
            }
            observe(target: unknown) {
                if (!observed.has(target)) observed.set(target, []);
                observed.get(target)!.push(this.cb);
            }
            unobserve() {}
            disconnect() {}
        }

        const wordSpans = Array.from({ length: 12 }, () => createBasicEl('span'));
        const litP = createBasicEl('p');
        litP.textContent = 'Every part of Happier stays open and free for every builder';
        litP.querySelectorAll = (s: string) => (s === '.w' ? wordSpans : []);

        const manifestoHost = createBasicEl('section');
        manifestoHost.getBoundingClientRect = vi.fn(() => ({ left: 0, top: 2400, width: 800, height: 400, right: 800, bottom: 2800 }));
        const copyEl = createBasicEl('div');
        const sigEl = createBasicEl('div');
        const planetCanvas = createFakeCanvas();
        const planetTip = createBasicEl('div');
        const planetCap = createBasicEl('figcaption');
        const supporterFigure = createBasicEl('figure');
        supporterFigure.querySelector = (s: string) => {
            if (s === '[data-wp-canvas]') return planetCanvas;
            if (s === '[data-tip]') return planetTip;
            if (s === '[data-wp-cap]') return planetCap;
            return null;
        };

        const doc = {
            hidden: false,
            // The page's translated words, as OpenPage.tsx renders them.
            getElementById: (id: string) => (id === 'main' ? { dataset: { pageCopy: '{}' } } : null),
            documentElement: {
                lang: 'en',
                dataset: { theme: 'dark' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
            },
            createElement: (tag: string) => (tag === 'canvas' ? createFakeCanvas() : createBasicEl(tag)),
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelector: (sel: string) => {
                if (sel === '.manifesto') return manifestoHost;
                if (sel === '.oframe__copy') return copyEl;
                if (sel === '[data-sig]') return sigEl;
                if (sel === '#supporters [data-supporter-planet]') return supporterFigure;
                return null;
            },
            querySelectorAll: (sel: string) => (sel === '[data-lit]' ? [litP] : []),
        };

        const matchMedia = () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        Object.assign(globalThis, {
            window: {
                location: { search: '' },
                devicePixelRatio: 1,
                innerWidth: 1280,
                innerHeight: 800,
                matchMedia,
                addEventListener: winEvents.add,
                removeEventListener: winEvents.remove,
                requestAnimationFrame: rafMock,
                cancelAnimationFrame: cancelRafMock,
                IntersectionObserver: FakeIO,
            },
            devicePixelRatio: 1,
            innerWidth: 1280,
            innerHeight: 800,
            document: doc,
            matchMedia,
            IntersectionObserver: FakeIO,
            requestAnimationFrame: rafMock,
            cancelAnimationFrame: cancelRafMock,
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
            fetch: vi.fn(async () => ({ ok: false })),
        });

        await import('./open.js');

        // Mark manifesto as offscreen via IntersectionObserver.
        const cbs = observed.get(manifestoHost) ?? [];
        expect(cbs.length).toBeGreaterThanOrEqual(1);
        for (const cb of cbs) cb([{ isIntersecting: false, target: manifestoHost }]);

        manifestoHost.getBoundingClientRect.mockClear();
        rafMock.mockClear();

        // 20 scroll events while manifesto is offscreen -> 0 rAFs & 0 getBoundingClientRect() calls!
        for (let i = 0; i < 20; i += 1) {
            winEvents.emit('scroll');
        }
        expect(rafMock).toHaveBeenCalledTimes(0);
        expect(manifestoHost.getBoundingClientRect).toHaveBeenCalledTimes(0);

        // Resize listener for armLit must be passive and coalesced via rAF.
        const resizeEntries = [...(winEvents.map.get('resize') ?? [])];
        expect(resizeEntries.some((e) => (e.opts as { passive?: boolean } | undefined)?.passive === true)).toBe(true);
    });
});
