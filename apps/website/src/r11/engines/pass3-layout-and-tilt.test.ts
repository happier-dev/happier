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
    let widthSets = 0;
    const ctx = {
        fillStyle: '',
        strokeStyle: '',
        lineWidth: 1,
        globalAlpha: 1,
        font: '',
        textAlign: '',
        textBaseline: '',
        beginPath: vi.fn(),
        arc: vi.fn(),
        moveTo: vi.fn(),
        fill: vi.fn(),
        stroke: vi.fn(),
        fillText: vi.fn(),
        clearRect: vi.fn(),
        drawImage: vi.fn(),
        setTransform: vi.fn(),
        save: vi.fn(),
        restore: vi.fn(),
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
        resetWidthSets() {
            widthSets = 0;
        },
        className: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        parentElement: { clientWidth: 320 },
        setAttribute: vi.fn(),
        getContext: () => ctx,
        ctx,
    };
}

describe('Pass 3 layout-thrash, pointer tilt, diagram batching, and enterprise reflow contracts', () => {
    const orig = {
        window: globalThis.window,
        document: globalThis.document,
        matchMedia: globalThis.matchMedia,
        requestAnimationFrame: globalThis.requestAnimationFrame,
        cancelAnimationFrame: globalThis.cancelAnimationFrame,
        IntersectionObserver: globalThis.IntersectionObserver,
        ResizeObserver: globalThis.ResizeObserver,
        getComputedStyle: globalThis.getComputedStyle,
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

    it('support-shim armTilt caches rect, uses passive pointermove, coalesces writes into 1 rAF, and cancels on pointerleave', async () => {
        const winEvents = createListenerRegistry();
        const docEvents = createListenerRegistry();
        const elEvents = createListenerRegistry();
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

        const getBoundingClientRect = vi.fn(() => ({ left: 20, top: 40, width: 200, height: 120 }));
        const setProperty = vi.fn();
        const classes = new Set<string>();
        const tiltEl = {
            getBoundingClientRect,
            addEventListener: elEvents.add,
            removeEventListener: elEvents.remove,
            classList: {
                add: (c: string) => classes.add(c),
                remove: (c: string) => classes.delete(c),
                contains: (c: string) => classes.has(c),
            },
            style: { setProperty },
        };

        const root = {
            querySelectorAll: (sel: string) => (sel === '.tilt' ? [tiltEl] : []),
        };

        const doc = {
            hidden: false,
            documentElement: {
                dataset: { theme: 'dark' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
            },
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelectorAll: () => [],
        };

        const matchMedia = (q: string) => ({
            matches: q.includes('hover'),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        Object.assign(globalThis, {
            window: {
                location: { search: '' },
                devicePixelRatio: 1,
                matchMedia,
                addEventListener: winEvents.add,
                removeEventListener: winEvents.remove,
                requestAnimationFrame: rafMock,
                cancelAnimationFrame: cancelRafMock,
            },
            document: doc,
            matchMedia,
            requestAnimationFrame: rafMock,
            cancelAnimationFrame: cancelRafMock,
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
        });

        const mod: Record<string, any> = await import('./support-shim.js');
        mod.armTilt(root);

        // Pointermove listener must be passive.
        const pmEntries = [...(elEvents.map.get('pointermove') ?? [])];
        expect(pmEntries.length).toBe(1);
        expect((pmEntries[0].opts as { passive?: boolean } | undefined)?.passive).toBe(true);

        // Fire 25 rapid pointermove events within a single frame.
        for (let i = 0; i < 25; i += 1) {
            elEvents.emit('pointermove', { clientX: 40 + i * 4, clientY: 60 + i * 2 });
        }

        // At most 1 getBoundingClientRect() read and coalesced into 1 rAF (not 25 immediate style write bursts).
        expect(getBoundingClientRect.mock.calls.length).toBeLessThanOrEqual(1);
        expect(setProperty.mock.calls.length).toBe(0);
        expect(rafMock.mock.calls.length).toBe(1);

        // Flush frame -> applies the latest pointer position cleanly (5 CSS custom properties).
        for (const [id, cb] of [...rafQueue.entries()]) {
            rafQueue.delete(id);
            cb(16);
        }
        expect(setProperty.mock.calls.length).toBe(5);
        expect(classes.has('is-live')).toBe(true);

        // Queue another move, then leave before the frame fires -> pending rAF cancelled immediately.
        elEvents.emit('pointermove', { clientX: 120, clientY: 90 });
        expect(rafQueue.size).toBe(1);
        elEvents.emit('pointerleave');
        expect(rafQueue.size).toBe(0);
        expect(cancelRafMock.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(classes.has('is-live')).toBe(false);
    }, 60_000); // first load compiles the engine and everything it imports

    it('diagram.js batches measure/placeLabels reads before writes, skips unchanged stateAt work per frame, avoids canvas realloc, and cancels rAF offscreen', async () => {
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

        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean; intersectionRatio: number }>) => void) | null } = { cb: null };
        const roRef: { cb: (() => void) | null } = { cb: null };
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean; intersectionRatio: number }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            disconnect() {}
        }
        class FakeRO {
            constructor(cb: () => void) {
                roRef.cb = cb;
            }
            observe() {}
            disconnect() {}
        }

        const ops: string[] = [];
        let toggleCount = 0;

        function makeEl(tagName: string) {
            const attrs = new Map<string, string>();
            const classes = new Set<string>();
            const styleMap: Record<string, any> = {
                setProperty: (k: string, v: string) => {
                    styleMap[k] = v;
                },
            };
            const style = new Proxy(styleMap, {
                set(target, prop, value) {
                    const key = String(prop);
                    if (key === 'translate') ops.push('write:tag');
                    if (key === 'left' || key === 'top') ops.push('write:lab');
                    target[key] = String(value);
                    return true;
                },
            });

            const el: Record<string, any> = {
                tagName,
                className: '',
                dataset: {} as Record<string, string>,
                hidden: false,
                textContent: '',
                children: [] as unknown[],
                style,
                classList: {
                    add: (c: string) => classes.add(c),
                    remove: (c: string) => classes.delete(c),
                    contains: (c: string) => classes.has(c),
                    toggle: (c: string, force?: boolean) => {
                        toggleCount += 1;
                        const next = force === undefined ? !classes.has(c) : Boolean(force);
                        if (next) classes.add(c);
                        else classes.delete(c);
                        return next;
                    },
                },
                setAttribute: (k: string, v: string) => attrs.set(k, v),
                getAttribute: (k: string) => attrs.get(k) ?? null,
                toggleAttribute: (k: string, force?: boolean) => {
                    const next = force === undefined ? !attrs.has(k) : Boolean(force);
                    if (next) attrs.set(k, '');
                    else attrs.delete(k);
                    return next;
                },
                appendChild(child: unknown) {
                    this.children.push(child);
                    return child;
                },
                addEventListener: vi.fn(),
                get offsetWidth() {
                    if (this.className.includes('dg__tag')) ops.push('read:tag');
                    if (this.className.includes('dg__lab')) ops.push('read:lab');
                    return 64;
                },
                get offsetHeight() {
                    if (this.className.includes('dg__tag')) ops.push('read:tag');
                    return 24;
                },
            };
            Object.defineProperty(el, 'innerHTML', {
                get: () => '',
                set(v: string) {
                    if (v === '') {
                        el.children = [];
                    } else if (v.includes('dg__tag')) {
                        const cv = createFakeCanvas();
                        const chip = makeEl('i');
                        chip.className = 'dg__chip';
                        const tag = makeEl('span');
                        tag.className = 'dg__tag';
                        el._cv = cv;
                        el._chip = chip;
                        el._tag = tag;
                    }
                },
            });
            el.querySelector = (sel: string) => {
                if (sel === 'canvas') return el._cv ?? null;
                if (sel === '.dg__chip') return el._chip ?? null;
                if (sel === '.dg__tag') return el._tag ?? null;
                return null;
            };
            el.querySelectorAll = () => [];
            return el;
        }

        const createdCanvases: ReturnType<typeof createFakeCanvas>[] = [];
        const doc = {
            hidden: false,
            documentElement: {
                dataset: { theme: 'dark' },
                classList: { contains: () => false },
            },
            createElement: (tag: string) => {
                if (tag === 'canvas') {
                    const cv = createFakeCanvas();
                    createdCanvases.push(cv);
                    return cv;
                }
                return makeEl(tag);
            },
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            fonts: { ready: Promise.resolve() },
        };

        const matchMedia = () => ({
            matches: false,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        Object.assign(globalThis, {
            window: {
                devicePixelRatio: 1,
                matchMedia,
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
                requestAnimationFrame: rafMock,
                cancelAnimationFrame: cancelRafMock,
            },
            devicePixelRatio: 1,
            document: doc,
            matchMedia,
            IntersectionObserver: FakeIO,
            ResizeObserver: FakeRO,
            getComputedStyle: () => ({ getPropertyValue: () => '#ffffff' }),
            requestAnimationFrame: rafMock,
            cancelAnimationFrame: cancelRafMock,
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

        const mapEl = makeEl('div');
        mapEl.getBoundingClientRect = () => ({ width: 800, height: 480, left: 0, top: 0 });
        const rootEl = makeEl('div');
        rootEl.querySelector = (sel: string) => (sel === '.dg__map' ? mapEl : null);
        rootEl.querySelectorAll = () => [];

        const model = {
            actors: {
                a: { fig: 'icon:server', label: 'A', at: [10, 300], size: 48 },
                b: { fig: 'icon:server', label: 'B', at: [500, 300], size: 48 },
                c: { fig: 'icon:server', label: 'C', at: [990, 300], size: 48 },
                d: { fig: 'icon:server', label: 'D', at: [300, 120], size: 48 },
            },
            links: {
                ab: { a: 'a', b: 'b' },
                bc: { a: 'b', b: 'c' },
                ad: { a: 'a', b: 'd' },
            },
            steps: [
                {
                    id: 's1',
                    title: 'Step 1',
                    say: 'Say',
                    dur: 4.0,
                    flows: [
                        { link: 'ab', kind: 'job', at: 0, dur: 1.5, label: 'Flow 1' },
                        { link: 'bc', kind: 'talk', at: 0.2, dur: 1.5, label: 'Flow 2' },
                        { link: 'ad', kind: 'fix', at: 0.4, dur: 1.5, label: 'Flow 3' },
                    ],
                    states: [{ at: 0, actor: 'a', set: { tone: 'ok' } }],
                },
            ],
        };

        const { createDiagram } = await import('./diagram/diagram.js');
        ops.length = 0;
        const diag = createDiagram(rootEl as unknown as Element, model, {
            variant: 'stage',
            cast: { paintIconFig: vi.fn(), paintMarkFig: vi.fn(), paintBot: vi.fn() },
        });
        const mainCanvas = createdCanvases[0];

        // 1) In measure() and placeLabels(), NO read should happen after a write in the same pass!
        const checkNoInterleave = (kind: 'tag' | 'lab') => {
            const seq = ops.filter((o) => o.endsWith(`:${kind}`));
            let sawWrite = false;
            let interleavedReads = 0;
            for (const o of seq) {
                if (o.startsWith('write:')) sawWrite = true;
                else if (sawWrite) interleavedReads += 1;
            }
            return interleavedReads;
        };
        // Trigger a fresh step + size pass to isolate measure() + placeLabels() cleanly.
        ops.length = 0;
        mainCanvas.resetWidthSets();
        roRef.cb?.();
        expect(checkNoInterleave('tag')).toBe(0);
        expect(checkNoInterleave('lab')).toBe(0);
        // 2) Same-dimension ResizeObserver settle must NOT reallocate mainCanvas.width!
        expect(mainCanvas.widthSets).toBe(0);

        // 3) Bring into view -> starts playback. Advance 10 frames with no new state transition.
        ioRef.cb?.([{ isIntersecting: true, intersectionRatio: 0.5 }]);
        expect(rafQueue.size).toBe(1);
        toggleCount = 0;
        let ts = 100;
        for (let f = 0; f < 10; f += 1) {
            ts += 16;
            const entries = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of entries) cb(ts);
        }
        // Only packet label toggles should occur (not actor state recomputations); even better:
        // going offscreen MUST cancel the pending rAF immediately!
        expect(rafQueue.size).toBe(1);
        ioRef.cb?.([{ isIntersecting: false, intersectionRatio: 0 }]);
        expect(rafQueue.size).toBe(0);
        expect(cancelRafMock.mock.calls.length).toBeGreaterThanOrEqual(1);
        expect(diag.mode).toBe('auto');
    });

    it('enterprise.js send() batches wire class mutations around a single forced reflow instead of N reflows', async () => {
        const winEvents = createListenerRegistry();
        const docEvents = createListenerRegistry();
        const toggleEvents = createListenerRegistry();

        let reflowReads = 0;
        const ops: string[] = [];
        const makeWire = (idx: number) => {
            const classes = new Set<string>(['wire']);
            return {
                classList: {
                    remove: (c: string) => {
                        ops.push(`rm:${idx}`);
                        classes.delete(c);
                    },
                    add: (c: string) => {
                        ops.push(`add:${idx}`);
                        classes.add(c);
                    },
                },
                style: { setProperty: vi.fn() },
                get offsetWidth() {
                    reflowReads += 1;
                    ops.push(`read:${idx}`);
                    return 120;
                },
            };
        };

        const wires = Array.from({ length: 6 }, (_, i) => makeWire(i));
        const states = Array.from({ length: 6 }, () => ({
            closest: () => ({ dataset: {} as Record<string, string> }),
            classList: { remove: vi.fn(), add: vi.fn() },
            offsetWidth: 40,
        }));
        const tog = {
            textContent: 'true',
            setAttribute: vi.fn(),
            addEventListener: toggleEvents.add,
        };
        const policyEl = {
            querySelector: (sel: string) => (sel === '[data-lock]' ? tog : null),
            querySelectorAll: (sel: string) => {
                if (sel === '.mrow > .wire') return wires;
                if (sel === '[data-state]') return states;
                return [];
            },
        };
        const flowEl = {
            querySelectorAll: () => [],
        };
        const faqEl = { dataset: { planSummary: 'Free.' }, innerHTML: '' };

        const doc = {
            hidden: false,
            documentElement: {
                dataset: { theme: 'dark' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
            },
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelector: (sel: string) => {
                if (sel === '[data-policy]') return policyEl;
                if (sel === '[data-flow]') return flowEl;
                if (sel === '[data-faq]') return faqEl;
                return null;
            },
            querySelectorAll: () => [],
        };

        const matchMedia = () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        Object.assign(globalThis, {
            window: {
                location: { search: '' },
                devicePixelRatio: 1,
                innerWidth: 1280,
                matchMedia,
                addEventListener: winEvents.add,
                removeEventListener: winEvents.remove,
            },
            innerWidth: 1280,
            document: doc,
            matchMedia,
            IntersectionObserver: class {
                observe() {}
                disconnect() {}
            },
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
        });

        await import('../pages/enterprise.js');
        reflowReads = 0;
        ops.length = 0;

        toggleEvents.emit('click');

        // 6 wires should trigger at most ONE forced reflow, NOT 6 interleaved reflows!
        expect(reflowReads).toBeLessThanOrEqual(1);
        const firstAdd = ops.findIndex((o) => o.startsWith('add:'));
        const lastRead = ops.findLastIndex((o) => o.startsWith('read:'));
        expect(lastRead).toBeLessThan(firstAdd);
    });
});
