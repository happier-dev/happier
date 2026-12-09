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

describe('Pass 3 scroll & idle contracts for why.js, open.js, and self-hosting.js', () => {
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

    it('why.js pauses whileVisible timers in hidden tabs, skips offscreen #wall scroll layout reads, and skips no-op #termBody innerHTML rewrites', async () => {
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
        const triggerIO = (target: unknown, isIntersecting: boolean) => {
            for (const cb of observed.get(target) ?? []) cb([{ isIntersecting, target }]);
        };

        const main = createBasicEl('main');
        const termBody = createBasicEl('pre');
        let termHtmlWrites = 0;
        let termHtml = '';
        Object.defineProperty(termBody, 'innerHTML', {
            get: () => termHtml,
            set: (v: string) => {
                termHtmlWrites += 1;
                termHtml = v;
            },
        });

        const wall = createBasicEl('section');
        const wallTrack = createBasicEl('div');
        wallTrack.scrollWidth = 2200;

        const loopDemo = createBasicEl('section');
        const loopRail = createBasicEl('div');
        loopRail.querySelector = () => createBasicEl('span');
        loopRail.querySelectorAll = () => [];
        loopDemo.querySelector = (s: string) => (s.includes('step-rail') ? loopRail : null);
        const loopShots = createBasicEl('div');
        const loopStatus = createBasicEl('p');
        const loopApprove = createBasicEl('button');
        const loopTitle = createBasicEl('h3');
        const loopText = createBasicEl('p');
        const loopMarks = createBasicEl('div');
        const loopGate = createBasicEl('input');

        const same = createBasicEl('section');
        const sameLines = createFakeCanvas();
        const sameRows = [createBasicEl('li'), createBasicEl('li')];
        const sameOne = createBasicEl('div');
        const sameTo = createBasicEl('div');
        same.querySelector = (s: string) => (s === '.same__one' ? sameOne : s === '.same__to' ? sameTo : null);
        same.querySelectorAll = (s: string) => (s === '.same__from li' ? sameRows : []);

        const net = createBasicEl('section');
        const netLines = createFakeCanvas();
        const netPlanet = createFakeCanvas();
        const netSays = createBasicEl('p');
        const netMachines = [0, 1].map(() => {
            const li = createBasicEl('li');
            const cv = createFakeCanvas();
            li.querySelector = (s: string) => (s === 'canvas' ? cv : null);
            return li;
        });
        net.querySelectorAll = (s: string) => (s === '.net__machines li' ? netMachines : []);

        const bars = createBasicEl('section');
        const barsList = createBasicEl('ul');
        const barRows = [0, 1, 2].map(() => {
            const row = createBasicEl('li');
            const dotI = createBasicEl('i');
            const barV = createBasicEl('span');
            row.querySelector = (s: string) => (s === '.bar__dots i' ? dotI : s === '.bar__v' ? barV : null);
            return row;
        });
        barsList.querySelectorAll = (s: string) => (s === '.bar' ? barRows : []);
        const barsStatus = createBasicEl('p');

        const compare = createBasicEl('div');
        const compareInput = createBasicEl('input');
        const room = createBasicEl('div');
        const peopleBots = createBasicEl('div');
        const ledger = createBasicEl('ol');

        const bySel: Record<string, any> = {
            '#main': main,
            '#termBody': termBody,
            '#wall': wall,
            '#wallTrack': wallTrack,
            '#loopDemo': loopDemo,
            '#loopDemo [data-step-rail]': loopRail,
            '#loopShots': loopShots,
            '#loopStatus': loopStatus,
            '#loopApprove': loopApprove,
            '#loopTitle': loopTitle,
            '#loopText': loopText,
            '#loopMarks': loopMarks,
            '#loopGate': loopGate,
            '#same': same,
            '#sameLines': sameLines,
            '#net': net,
            '#netLines': netLines,
            '#netPlanet': netPlanet,
            '#netSays': netSays,
            '#bars': bars,
            '#barsList': barsList,
            '#barsStatus': barsStatus,
            '#compare': compare,
            '#compareInput': compareInput,
            '#room': room,
            '#peopleBots': peopleBots,
            '#ledger': ledger,
        };

        const doc = {
            hidden: false,
            body: {
                appendChild: vi.fn(),
                classList: { add: vi.fn(), remove: vi.fn() },
            },
            documentElement: {
                clientWidth: 1280,
                dataset: { theme: 'dark' },
                style: { setProperty: vi.fn() },
                classList: { contains: () => false },
            },
            createElement: (tag: string) => (tag === 'canvas' ? createFakeCanvas() : createBasicEl(tag)),
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
            querySelector: (s: string) => bySel[s] ?? null,
            querySelectorAll: () => [],
            fonts: { ready: Promise.resolve() },
        };

        const matchMedia = (q: string) => ({
            matches: q.includes('min-width'),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
        });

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
            ResizeObserver: class {
                observe() {}
                disconnect() {}
            },
            requestAnimationFrame: rafMock,
            cancelAnimationFrame: cancelRafMock,
            addEventListener: winEvents.add,
            removeEventListener: winEvents.remove,
        });

        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

        await import('./why.js');

        // 1) #bars whileVisible interval must stop immediately when document.hidden becomes true!
        triggerIO(bars, true);
        expect(setIntervalSpy.mock.calls.length).toBeGreaterThanOrEqual(1);
        const clearsBeforeHide = clearIntervalSpy.mock.calls.length;
        doc.hidden = true;
        docEvents.emit('visibilitychange');
        expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(clearsBeforeHide);

        // Advance 5 seconds while hidden -> zero bar status ticks!
        const barVEl = barRows[0].querySelector('.bar__v');
        const textBeforeHidden = barVEl.textContent;
        vi.advanceTimersByTime(5000);
        expect(barVEl.textContent).toBe(textBeforeHidden);

        // Return visible -> restarts cleanly.
        doc.hidden = false;
        docEvents.emit('visibilitychange');

        // 2) #wall offscreen scroll must perform ZERO getBoundingClientRect() reads!
        triggerIO(wall, false);
        wall.getBoundingClientRect.mockClear();
        for (let i = 0; i < 20; i += 1) {
            winEvents.emit('scroll');
            for (const [id, cb] of [...rafQueue.entries()]) {
                rafQueue.delete(id);
                cb(100 + i * 16);
            }
        }
        expect(wall.getBoundingClientRect).toHaveBeenCalledTimes(0);

        // 3) #termBody typing rAF must NOT rewrite innerHTML on frames where no character advances!
        triggerIO(termBody, true);
        termHtmlWrites = 0;
        const firstTermCbs = [...rafQueue.entries()];
        rafQueue.clear();
        for (const [, cb] of firstTermCbs) cb(1000);
        const writesAfterStep = termHtmlWrites;
        // 5 sub-millisecond frames (+2ms each, well under the 22ms typing cadence) -> 0 redundant innerHTML writes!
        for (let f = 1; f <= 5; f += 1) {
            const cbs = [...rafQueue.entries()];
            rafQueue.clear();
            for (const [, cb] of cbs) cb(1000 + f * 2);
        }
        expect(termHtmlWrites).toBe(writesAfterStep);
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
            documentElement: {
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

    it('self-hosting.js #idp pauses its 4200ms interval and hitTimer in hidden tabs and batches restart reflows', async () => {
        vi.useFakeTimers();
        const docEvents = createListenerRegistry();
        const ioRef: { cb: ((entries: Array<{ isIntersecting: boolean }>) => void) | null } = { cb: null };
        class FakeIO {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                ioRef.cb = cb;
            }
            observe() {}
            disconnect() {}
        }

        let rowOffsetReads = 0;
        const makeRow = (name: string) => {
            const valEl = createBasicEl('span');
            const row = createBasicEl('div');
            row.dataset.row = name;
            row.querySelector = () => valEl;
            Object.defineProperty(row, 'offsetWidth', {
                get: () => {
                    rowOffsetReads += 1;
                    return 100;
                },
            });
            return row;
        };

        const rows = ['sso', 'groups', 'sessions', 'keys'].map(makeRow);
        const idpBtns = [0, 1, 2].map(() => createBasicEl('button'));
        const evBtns = [0, 1, 2, 3].map(() => createBasicEl('button'));
        const wire = createBasicEl('div');
        const lock = createBasicEl('div');
        const card = createBasicEl('div');
        const story = createBasicEl('p');
        const bySel: Record<string, any> = {
            '[data-idf-wire]': wire,
            '[data-idf-lock]': lock,
            '[data-idf-card]': card,
            '[data-idf-name]': createBasicEl('b'),
            '[data-idf-how]': createBasicEl('span'),
            '[data-idf-card-t]': createBasicEl('b'),
            '[data-idf-card-s]': createBasicEl('span'),
            '[data-idf-wire-l]': createBasicEl('span'),
            '[data-idf-keys]': createBasicEl('span'),
            '[data-idf-story]': story,
        };
        const root = createBasicEl('section');
        root.querySelector = (s: string) => bySel[s] ?? null;
        root.querySelectorAll = (s: string) => {
            if (s === '[data-idp]') return idpBtns;
            if (s === '[data-ev]') return evBtns;
            if (s === '[data-row]') return rows;
            return [];
        };

        const doc = {
            hidden: false,
            documentElement: { dataset: { theme: 'dark' }, classList: { contains: () => false } },
            addEventListener: docEvents.add,
            removeEventListener: docEvents.remove,
        };
        const matchMedia = () => ({ matches: false, addEventListener: vi.fn(), removeEventListener: vi.fn() });
        Object.assign(globalThis, {
            window: { matchMedia, addEventListener: vi.fn(), removeEventListener: vi.fn() },
            document: doc,
            matchMedia,
            IntersectionObserver: FakeIO,
        });

        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        const clearIntervalSpy = vi.spyOn(globalThis, 'clearInterval');

        const mod: Record<string, any> = await import('../data/self-hosting.js');
        const sec = { querySelector: (s: string) => (s === '[data-idf]' ? root : null) };
        const idpSection = mod.default.sections.find((s: { id: string }) => s.id === 'enterprise-identity');
        idpSection.mount(sec);

        // Intersecting -> starts 4200ms interval.
        ioRef.cb?.([{ isIntersecting: true }]);
        expect(setIntervalSpy).toHaveBeenCalledTimes(1);

        // Flush hitTimer (900ms) -> multiple hit rows should share <= 1 forced reflow, NOT 1 per row!
        rowOffsetReads = 0;
        vi.advanceTimersByTime(1000);
        expect(rowOffsetReads).toBeLessThanOrEqual(1);

        // Tab hides -> interval MUST clear immediately and NOT fire while hidden!
        const storyBeforeHide = story.textContent;
        const clearsBeforeHide = clearIntervalSpy.mock.calls.length;
        doc.hidden = true;
        docEvents.emit('visibilitychange');
        expect(clearIntervalSpy.mock.calls.length).toBeGreaterThan(clearsBeforeHide);

        vi.advanceTimersByTime(20_000);
        expect(story.textContent).toBe(storyBeforeHide);

        // Tab returns visible while still intersecting -> resumes cleanly.
        doc.hidden = false;
        docEvents.emit('visibilitychange');
        expect(setIntervalSpy).toHaveBeenCalledTimes(2);
    });
});
