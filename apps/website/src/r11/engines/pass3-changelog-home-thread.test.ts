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
        save: vi.fn(),
        restore: vi.fn(),
        createRadialGradient: () => ({ addColorStop: vi.fn() }),
        createImageData: (w: number, h: number) => ({ data: new Uint8ClampedArray(Math.max(4, w * h * 4)), width: w, height: h }),
        putImageData: vi.fn(),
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
        clientWidth: 280,
        clientHeight: 28,
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        setAttribute: vi.fn(),
        getBoundingClientRect: vi.fn(() => ({ left: 0, top: 0, width: 280, height: 28, right: 280, bottom: 28 })),
        getContext: () => ctx,
        ctx,
    };
}

function createEl(tagName = 'div') {
    const attrs = new Map<string, string>();
    const classes = new Set<string>();
    const listeners = createListenerRegistry();
    const styleWrites = new Map<string, number>();
    const styleObj: Record<string, any> = {
        setProperty: vi.fn((k: string, v: string) => {
            styleObj[k] = v;
        }),
    };
    const style = new Proxy(styleObj, {
        set(target, prop, value) {
            const key = String(prop);
            styleWrites.set(key, (styleWrites.get(key) ?? 0) + 1);
            target[key] = value;
            return true;
        },
    });
    const el: Record<string, any> = {
        tagName,
        className: '',
        dataset: {} as Record<string, string>,
        hidden: false,
        textContent: '',
        innerHTML: '',
        value: '',
        offsetParent: {},
        offsetTop: 10,
        offsetLeft: 10,
        offsetWidth: 100,
        offsetHeight: 800,
        clientWidth: 300,
        clientHeight: 400,
        scrollTop: 0,
        children: [] as unknown[],
        style,
        _styleWrites: styleWrites,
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
        append: vi.fn(),
        prepend: vi.fn(),
        replaceChildren: vi.fn(),
        closest: () => null,
        contains: () => false,
        focus: vi.fn(),
        blur: vi.fn(),
        scrollTo: vi.fn(),
        scrollIntoView: vi.fn(),
        getClientRects: () => [{ width: 100, height: 20 }],
        getBoundingClientRect: vi.fn(() => ({ left: 20, top: 100, width: 200, height: 40, right: 220, bottom: 140 })),
        querySelector: () => null,
        querySelectorAll: () => [],
        _listeners: listeners,
    };
    return el;
}

describe('Pass 3 contracts for changelog.js, home-long.js, and thread.js', () => {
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
        scrollY: (globalThis as { scrollY?: number }).scrollY,
        innerWidth: (globalThis as { innerWidth?: number }).innerWidth,
        innerHeight: (globalThis as { innerHeight?: number }).innerHeight,
        devicePixelRatio: (globalThis as { devicePixelRatio?: number }).devicePixelRatio,
        addEventListener: globalThis.addEventListener,
        removeEventListener: globalThis.removeEventListener,
        location: globalThis.location,
        history: globalThis.history,
        Worker: (globalThis as { Worker?: unknown }).Worker,
    };

    afterEach(() => {
        vi.restoreAllMocks();
        vi.useRealTimers();
        vi.resetModules();
        Object.assign(globalThis, orig);
    });

    it('changelog.js avoids O(R*B) Date.parse rescans, caches railPlanet rect across scrolls, and cancels towards() rAF when hidden', async () => {
        vi.useFakeTimers();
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

        const releases = Array.from({ length: 12 }, (_, idx) => {
            const day = String(28 - idx * 2).padStart(2, '0');
            return {
                id: `v0-2-${12 - idx}`,
                version: `0.2.${12 - idx}`,
                channel: 'stable',
                kind: 'release',
                date: `2026-10-${day}`,
                title: `Release ${12 - idx}`,
                summary: `Summary for **release ${12 - idx}**`,
                count: 20,
                components: [],
                sections: [
                    {
                        title: 'Added',
                        kind: 'added',
                        grouped: true,
                        items: Array.from({ length: 20 }, (__, j) => ({
                            t: 'li',
                            area: `Area ${j % 4}`,
                            md: `Change \`item-${j}\` in release ${12 - idx}`,
                        })),
                    },
                ],
            };
        });
        const builds = Array.from({ length: 240 }, (_, i) => {
            const day = String(1 + (i % 28)).padStart(2, '0');
            return { at: `2026-10-${day}T12:00:00Z`, ch: 'dev', c: 'cli', v: `0.2.${i}` };
        });

        const railPlanet = createEl('pre');
        const railEl = createEl('ol');
        const scrubEl = createEl('ol');
        const timelineEl = createEl('div');
        const statusEl = createEl('p');
        const searchEl = createEl('input');
        const findBtn = createEl('button');
        const subBtn = createEl('button');
        const subMenu = createEl('div');
        const nowVer = createEl('b');
        const nowDate = createEl('time');
        const railList = createEl('div');
        const railMarker = createEl('div');
        const fieldCanvas = createFakeCanvas();
        const skyCanvas = createFakeCanvas();
        const entryEls = releases.map((_, idx) => {
            const el = createEl('article');
            el.getBoundingClientRect = () => ({ left: 0, top: idx * 500, width: 700, height: 480, right: 700, bottom: idx * 500 + 480 });
            return el;
        });

        const bySel: Record<string, any> = {
            '[data-field]': fieldCanvas,
            '[data-sky-canvas]': skyCanvas,
            '[data-planet]': railPlanet,
            '[data-rail]': railEl,
            '[data-scrub]': scrubEl,
            '[data-timeline]': timelineEl,
            '[data-status]': statusEl,
            '[data-search]': searchEl,
            '[data-find]': findBtn,
            '[data-sub]': subBtn,
            '#sub-menu': subMenu,
            '[data-now-ver]': nowVer,
            '[data-now-date]': nowDate,
            '.rail__list': railList,
            '.rail__marker': railMarker,
            '.wn': createEl('section'),
        };

        const doc = {
            hidden: false,
            body: createEl('body'),
            documentElement: {
                dataset: { theme: 'dark' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
                addEventListener: vi.fn(),
                removeEventListener: vi.fn(),
            },
            createElement: (tag: string) => (tag === 'canvas' ? createFakeCanvas() : createEl(tag)),
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelector: (sel: string) => bySel[sel] ?? null,
            querySelectorAll: (sel: string) => (sel === '.entry' ? entryEls : []),
            getElementById: () => null,
        };

        const matchMedia = (q: string) => ({
            matches: !q.includes('reduce'),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });
        Object.assign(globalThis, {
            window: {
                location: { search: '', hash: '' },
                devicePixelRatio: 1,
                innerWidth: 1280,
                innerHeight: 800,
                scrollY: 0,
                matchMedia,
                addEventListener: winEvents.add,
                removeEventListener: winEvents.remove,
                requestAnimationFrame: rafMock,
                cancelAnimationFrame: cancelRafMock,
            },
            location: { search: '', hash: '', href: 'https://happier.dev/changelog' },
            history: { replaceState: vi.fn() },
            devicePixelRatio: 1,
            innerWidth: 1280,
            innerHeight: 800,
            scrollY: 0,
            document: doc,
            matchMedia,
            IntersectionObserver: class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: rafMock,
            cancelAnimationFrame: cancelRafMock,
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
            fetch: vi.fn(async () => ({
                json: async () => ({
                    latest: {},
                    components: { cli: 'CLI' },
                    releases,
                    builds,
                }),
            })),
        });

        const dateParseSpy = vi.spyOn(Date, 'parse');

        await import('../pages/changelog.js');
        await Promise.resolve();
        await Promise.resolve();
        await Promise.resolve();

        // 1) Cost contract: 12 releases x 240 builds must parse each build timestamp ONCE (O(R+B)), NOT 13 x 240 = 3,120+ times!
        expect(dateParseSpy.mock.calls.length).toBeLessThanOrEqual(400);

        // Flush initial scroll rAF.
        for (const [id, cb] of [...rafQueue.entries()]) {
            rafQueue.delete(id);
            cb(16);
        }

        // 2) 20 scroll frames must NOT call railPlanet.getBoundingClientRect() 20 times!
        railPlanet.getBoundingClientRect.mockClear();
        for (let i = 1; i <= 20; i += 1) {
            (globalThis as { scrollY: number }).scrollY = i * 40;
            winEvents.emit('scroll');
            for (const [id, cb] of [...rafQueue.entries()]) {
                rafQueue.delete(id);
                cb(16 + i * 16);
            }
        }
        expect(railPlanet.getBoundingClientRect.mock.calls.length).toBeLessThanOrEqual(1);

        // 3) Trigger active release change -> towards() schedules rAF; hiding the tab MUST cancel it immediately!
        (globalThis as { scrollY: number }).scrollY = 2500;
        winEvents.emit('scroll');
        for (const [id, cb] of [...rafQueue.entries()]) {
            rafQueue.delete(id);
            cb(400);
        }
        expect(rafQueue.size).toBeGreaterThanOrEqual(1);
        doc.hidden = true;
        docEvents.emit('visibilitychange');
        expect(rafQueue.size).toBe(0);
        expect(cancelRafMock.mock.calls.length).toBeGreaterThanOrEqual(1);
    });

    it('thread.js skips redundant DOM transform writes when off-trail and batches paintHorizon dim dots', async () => {
        const winEvents = createListenerRegistry();
        const docEvents = createListenerRegistry();
        const rafQueue = new Map<number, (ts: number) => void>();
        let nextRaf = 1;
        const rafMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRaf++;
            rafQueue.set(id, cb);
            return id;
        });

        const trail = createEl('section');
        trail.offsetHeight = 2400;
        trail.getBoundingClientRect = vi.fn(() => ({ left: 0, top: 3000, width: 960, height: 2400, right: 960, bottom: 5400 }));
        const threadEl = createEl('div');
        const createdDivs: ReturnType<typeof createEl>[] = [];
        const hz = createEl('div');
        const hzArcWrap = createEl('div');
        hzArcWrap.getBoundingClientRect = () => ({ left: 0, top: 0, width: 280, height: 28, right: 280, bottom: 28 });
        hz.querySelector = (s: string) => (s === '.hz__arc' ? hzArcWrap : null);
        hz.querySelectorAll = () => [];
        const hzTime = createEl('time');
        const hzStations = createEl('div');
        const hzC = createFakeCanvas();
        const hzLitC = createFakeCanvas();
        const hzClip = createEl('div');
        const hzInner = createEl('div');

        const stopIntro = createEl('div');
        stopIntro.getBoundingClientRect = () => ({ left: 0, top: 3020, width: 800, height: 120, right: 800, bottom: 3140 });
        const stopNode = createEl('span');
        stopNode.getBoundingClientRect = () => ({ left: 0, top: 3040, width: 12, height: 12, right: 12, bottom: 3052 });
        stopIntro.querySelector = () => stopNode;

        const stopStampTime = createEl('time');
        stopStampTime.getBoundingClientRect = () => ({ left: 100, top: 3200, width: 40, height: 16, right: 140, bottom: 3216 });
        const makeStop = (yOffset: number) => {
            const el = createEl('article');
            el.getBoundingClientRect = () => ({ left: 0, top: 3000 + yOffset, width: 800, height: 200, right: 800, bottom: 3200 + yOffset });
            el.querySelector = (s: string) => (s === '[data-node]' ? stopNode : stopStampTime);
            return el;
        };
        const trailEnd = createEl('div');
        trailEnd.getBoundingClientRect = () => ({ left: 0, top: 5300, width: 800, height: 60, right: 800, bottom: 5360 });

        const bySel: Record<string, any> = {
            '#trail': trail,
            '#thread': threadEl,
            '#horizon': hz,
            '#hzTime': hzTime,
            '#hzStations': hzStations,
            '#hzArc': hzC,
            '#hzArcLit': hzLitC,
            '#hzClip': hzClip,
            '#hzInner': hzInner,
            '#stop-intro': stopIntro,
            '#trailEnd p': trailEnd,
            '#trailEnd': trailEnd,
        };

        const doc = {
            hidden: false,
            body: createEl('body'),
            documentElement: {
                dataset: { theme: 'dark', home: 'short' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
            },
            createElement: (tag: string) => {
                if (tag === 'canvas') return createFakeCanvas();
                const d = createEl(tag);
                createdDivs.push(d);
                return d;
            },
            createElementNS: () => createEl('svg'),
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelector: (sel: string) => {
                if (sel in bySel) return bySel[sel];
                if (sel.startsWith('#stop-')) return makeStop(400);
                return null;
            },
            querySelectorAll: () => [],
            fonts: { ready: Promise.resolve() },
        };

        const matchMedia = () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        Object.assign(globalThis, {
            window: {
                location: { search: '' },
                devicePixelRatio: 1,
                innerWidth: 1280,
                innerHeight: 800,
                scrollY: 0,
                matchMedia,
                addEventListener: winEvents.add,
                removeEventListener: winEvents.remove,
                requestAnimationFrame: rafMock,
            },
            devicePixelRatio: 1,
            innerWidth: 1280,
            innerHeight: 800,
            scrollY: 0,
            document: doc,
            matchMedia,
            getComputedStyle: () => ({ getPropertyValue: () => '56' }),
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: rafMock,
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
            Worker: class {
                postMessage() {}
                terminate() {}
            },
        });

        vi.doMock('./chapters.js', () => ({ setTrailActive: vi.fn() }));
        await import('./thread.js');

        // 1) paintHorizon() must batch dim arc dots into 1 fill() call (not 100+ individual fills).
        expect(hzC.ctx.fill.mock.calls.length).toBeLessThanOrEqual(2);

        // 2) 20 scroll frames while user is far above #trail (clamped y === 0) must do 0 redundant transform writes!
        const clipDiv = createdDivs.find((d) => d.className === 'thread__clip')!;
        expect(clipDiv).toBeDefined();
        clipDiv._styleWrites.clear();
        hzClip._styleWrites.clear();

        for (let i = 1; i <= 20; i += 1) {
            (globalThis as { scrollY: number }).scrollY = i * 20; // still well above trailTop (3000)
            winEvents.emit('scroll');
            for (const [id, cb] of [...rafQueue.entries()]) {
                rafQueue.delete(id);
                cb(16 * i);
            }
        }
        expect(clipDiv._styleWrites.get('transform') ?? 0).toBe(0);
        expect(hzClip._styleWrites.get('transform') ?? 0).toBe(0);
    });

    it('home-long.js skips guardPills rAF when no pill is shown and caches fixed pill rect while scrolling', async () => {
        vi.useFakeTimers();
        const winEvents = createListenerRegistry();
        const docEvents = createListenerRegistry();
        const rafQueue = new Map<number, (ts: number) => void>();
        let nextRaf = 1;
        const rafMock = vi.fn((cb: (ts: number) => void) => {
            const id = nextRaf++;
            rafQueue.set(id, cb);
            return id;
        });

        const pill = createEl('div');
        const pillBtn = createEl('button');
        const pillSheet = createEl('div');
        pillSheet.hidden = true;
        const pillList = createEl('div');
        const pillLabel = createEl('span');
        const horizon = createEl('div');
        const chapters = createEl('div');
        const pairOpts = createEl('div');
        const pairStage = createEl('div');
        const pairCap = createEl('p');
        const pairPhone = createEl('div');
        const makeShotWrap = () => {
            const w = createEl('div');
            const img = createEl('img');
            w.querySelector = () => img;
            w.closest = () => createEl('div');
            return w;
        };
        const tree = createEl('div');
        const treeChildren = new Map([
            ['.tr__bg', createFakeCanvas()],
            ['[data-tree-name]', createEl('span')],
            ['[data-tree-line]', createEl('span')],
        ]);
        tree.querySelector = (selector: string) => treeChildren.get(selector) ?? null;

        const bySel: Record<string, any> = {
            '#pill': pill,
            '#pillBtn': pillBtn,
            '#pillSheet': pillSheet,
            '#pillList': pillList,
            '#pillLabel': pillLabel,
            '#horizon': horizon,
            '#chapters': chapters,
            '#pairOpts': pairOpts,
            '#pairStage': pairStage,
            '#pairCap': pairCap,
            '#pairPhone': pairPhone,
            '#pairWinShot': makeShotWrap(),
            '#pairPhoneShot': makeShotWrap(),
            '#pairNarrowShot': makeShotWrap(),
            '[data-tree]': tree,
        };

        const genericSection = createEl('section');
        const proofCap = createEl('span');
        genericSection.querySelector = (s: string) => (s === '[data-proof-c]' ? proofCap : createEl('div'));
        genericSection.querySelectorAll = () => [];

        const doc = {
            hidden: false,
            body: createEl('body'),
            documentElement: {
                dataset: { theme: 'dark', home: 'long' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
            },
            createElement: (tag: string) => (tag === 'canvas' ? createFakeCanvas() : createEl(tag)),
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelector: (sel: string) => {
                if (sel in bySel) return bySel[sel];
                if (sel.startsWith('#')) return genericSection;
                return null;
            },
            querySelectorAll: () => [],
            fonts: { ready: Promise.resolve() },
        };

        const matchMedia = () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        Object.assign(globalThis, {
            window: {
                location: { search: '' },
                devicePixelRatio: 1,
                innerWidth: 1280,
                innerHeight: 800,
                scrollY: 0,
                matchMedia,
                addEventListener: winEvents.add,
                removeEventListener: winEvents.remove,
                requestAnimationFrame: rafMock,
            },
            location: { search: '' },
            devicePixelRatio: 1,
            innerWidth: 1280,
            innerHeight: 800,
            scrollY: 0,
            document: doc,
            matchMedia,
            IntersectionObserver: class {
                observe() {}
                unobserve() {}
                disconnect() {}
            },
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: rafMock,
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
            Worker: class {
                postMessage() {}
                terminate() {}
            },
        });

        vi.doMock('./thread.js', () => ({}));
        await import('./home-long.js');
        // Clear any initial queued rAFs.
        rafQueue.clear();
        rafMock.mockClear();
        pill.getBoundingClientRect.mockClear();

        // 1) Neither pill nor horizon has data-show -> 20 scrolls schedule 0 guardPills rAFs!
        for (let i = 0; i < 20; i += 1) {
            winEvents.emit('scroll');
        }
        expect(rafMock).toHaveBeenCalledTimes(0);

        // 2) Show pill -> 20 scrolls read pill.getBoundingClientRect() at most once (fixed element rect cached)!
        pill.setAttribute('data-show', '');
        pill.getBoundingClientRect.mockClear();
        for (let i = 1; i <= 20; i += 1) {
            (globalThis as { scrollY: number }).scrollY = i * 50;
            winEvents.emit('scroll');
            for (const [id, cb] of [...rafQueue.entries()]) {
                rafQueue.delete(id);
                cb(16 * i);
            }
        }
        expect(pill.getBoundingClientRect.mock.calls.length).toBeLessThanOrEqual(1);
    });
});
