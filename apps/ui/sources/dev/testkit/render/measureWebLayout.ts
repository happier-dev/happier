import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import type { Browser, Page } from 'playwright';
import { vi } from 'vitest';

import { relativeLineHeight } from '@/components/ui/text/webUnistylesFontOverrides';
import { BUNDLED_FONTS, WEB_VARIABLE_FACE_WEIGHTS } from '@/constants/bundledFonts';

/**
 * Real browser geometry for a react-native-web tree rendered in jsdom.
 *
 * jsdom has no layout engine, and a host renderer has no layout at all, so a test that reads styles
 * can pass while the page lays out wrong (the DESIGN-6/7 rhythm and clamp regressions). This hands
 * the exact DOM react-native-web produced — its injected style sheets plus the rendered markup — to
 * headless Chromium at a given viewport and returns each `data-testid` element's border box, so a
 * test asserts measured distances instead of style values.
 *
 * Components that size themselves from `onLayout` (a name sized to its words, a clamp's line probe)
 * need the browser's answer fed back: with {@link installWebLayoutBridge} installed before the first
 * render, `settle` replays Chromium's boxes into jsdom's layout reads and react-native-web's
 * `ResizeObserver`, re-renders, and measures again until the markup stops changing.
 *
 * The browser is a genuine platform boundary: the test supplies one through
 * `HAPPIER_TEST_CHROMIUM_CDP_URL` to reuse a kept-open browser, or `HAPPIER_TEST_CHROMIUM_PATH`, the
 * agent-browser install, or Playwright's own cache. A supplied CDP endpoint never falls back to a
 * browser launch; measurements own only their new page, not the connected browser's existing pages.
 *
 * `minimumFontSize` is the browser's own "Minimum font size" setting, a profile preference that
 * enlarges text past every CSS size (the large-text reports); it launches a fresh profile, so it
 * cannot reuse a supplied CDP browser, and it fails when the browser ignores the preference.
 *
 * Diagnosing a failure: `HAPPIER_TEST_WEB_LAYOUT_DEBUG=<css selector>` prints each match's box and
 * computed flex chain up five ancestors.
 */
export type WebLayoutRect = Readonly<{
    top: number; bottom: number; left: number; right: number; width: number; height: number;
    /** Content wider or taller than the box it is clipped by (a hard cut, not an ellipsis). */
    clipped?: boolean;
    /** The element's rendered text, as a reader sees it. */
    text?: string;
    /** The rendered line fragments of a box requested through `texts`. */
    textFragments?: readonly WebLayoutRect[];
    /** The browser's baseline of a single-line text box requested through `textBaselines`. */
    textBaseline?: number;
    /**
     * Whether a pointer at the box's centre reaches this element (or a descendant): false when another
     * element, even an invisible one, sits on top of it and takes the click.
     */
    receivesPointer?: boolean;
    /**
     * For ids named in `edgeProbeTestIds`: whether a pointer one pixel inside each side of the box reaches
     * this element. A clipping ancestor or a cover on that side answers false (a resize target cut at a pane edge).
     */
    receivesPointerAtEdges?: Readonly<{ left: boolean; right: boolean; top: boolean; bottom: boolean }>;
    outlineWidth?: number;
    outlineStyle?: string;
    /** The browser's settled surface paint, for theme cascade assertions beside geometry. */
    backgroundColor?: string;
    backgroundImage?: string;
    /**
     * The font family the browser resolved. Happier encodes a weight in its face (`Inter-SemiBold`),
     * so a weight is asserted through the family, not `font-weight`.
     */
    fontFamily?: string;
    /** The computed font size and line height in pixels, after any minimum font size. */
    fontSize?: number;
    lineHeight?: number;
    /** Scroll extent and offset after browser focus, for scroll-owner regressions. */
    clientWidth?: number;
    scrollWidth?: number;
    scrollLeft?: number;
    clientHeight?: number;
    scrollHeight?: number;
}>;

export type WebLayoutMeasurement = Readonly<{
    /** Every `data-testid` element's box, in document order (a test id can repeat). */
    rects: ReadonlyMap<string, readonly WebLayoutRect[]>;
    /** The one box for a test id; throws when it is missing, so a renamed id never measures nothing. */
    rect: (testId: string) => WebLayoutRect;
    /** The test id each of `tabPresses` reached, in order (null where the control has none). */
    tabStops: readonly (string | null)[];
    /** Boxes of every element whose own text is exactly `text`. */
    textRects: (text: string) => readonly WebLayoutRect[];
    /** Every drawn outline (a keyboard focus ring), in document order. */
    focusRings: readonly WebLayoutFocusRing[];
}>;

/** An outline as the browser draws it: its outer edge (the box grown by its offset and width) and the radius it follows. */
export type WebLayoutFocusRing = Readonly<{
    top: number; bottom: number; left: number; right: number;
    /** The top-left corner radius the outline follows (the element's own). */
    radius: number;
}>;

type ElementGeometry = Readonly<{ rect: WebLayoutRect; scrollHeight: number; scrollWidth: number }>;
type LayoutObserverEntry = { target: Element; contentRect: Readonly<{ width: number; height: number }> };
type LayoutObserver = { callback: (entries: LayoutObserverEntry[]) => void; targets: Set<Element> };

const geometry = new WeakMap<Element, ElementGeometry>();
// RNW retains its observer across test-module reloads. Its observed DOM, not this module,
// owns the recording, so the next harness can replay that same platform observer.
const observerRecords = Symbol.for('happier.test.webLayout.observers');
type ObservedElement = Element & { [observerRecords]?: Set<LayoutObserver> };

/**
 * The real react-native-web module for a geometry test's `react-native` mock: Chromium measures exactly what
 * react-native-web renders, so the test mounts the real renderer rather than the host stub
 * (`vi.mock('react-native', async () => (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock())`).
 */
export function createReactNativeWebLayoutMock(): Promise<Record<string, unknown>> {
    return vi.importActual<Record<string, unknown>>('react-native-web');
}

/**
 * Lets react-native-web's `onLayout` and a field's content measurement read the browser's boxes:
 * a recording `ResizeObserver` and layout getters backed by the last {@link measureWebLayout} pass.
 * Install it before the first render (react-native-web creates its observer lazily).
 *
 * `sizeChangesOnly` delivers a box as a browser does: once when observed, then only when its size changes. A box that
 * only moved reports nothing, so a suite whose owner reads a position needs it; by default every pass replays every box.
 * Boxes arrive in the order they were first observed, as in a browser: a child's before its parent's.
 */
export function installWebLayoutBridge(options: Readonly<{ sizeChangesOnly?: boolean }> = {}): void {
    class RecordingResizeObserver {
        private readonly record: LayoutObserver;
        private readonly delivered = new WeakMap<Element, string>();
        constructor(callback: LayoutObserver['callback']) {
            this.record = { targets: new Set(), callback: options.sizeChangesOnly !== true ? callback : (entries) => {
                const resized = entries.filter(({ target }) => {
                    const rect = geometry.get(target)?.rect;
                    const size = `${rect?.width ?? 0}x${rect?.height ?? 0}`;
                    if (this.delivered.get(target) === size) return false;
                    this.delivered.set(target, size);
                    return true;
                });
                const observed = [...this.record.targets];
                resized.sort((left, right) => observed.indexOf(left.target) - observed.indexOf(right.target));
                if (resized.length > 0) callback(resized);
            } };
        }
        observe(target: ObservedElement) {
            this.record.targets.add(target);
            (target[observerRecords] ??= new Set()).add(this.record);
        }
        unobserve(target: ObservedElement) {
            this.delivered.delete(target);
            this.record.targets.delete(target);
            target[observerRecords]?.delete(this.record);
            if (target[observerRecords]?.size === 0) delete target[observerRecords];
        }
        disconnect() { for (const target of this.record.targets) this.unobserve(target); }
    }
    (window as unknown as { ResizeObserver: unknown }).ResizeObserver = RecordingResizeObserver;
    const read = (element: Element) => geometry.get(element);
    const define = (name: string, get: (this: Element) => unknown) => {
        Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get });
    };
    define('offsetWidth', function () { return read(this)?.rect.width ?? 0; });
    define('offsetHeight', function () { return read(this)?.rect.height ?? 0; });
    define('offsetLeft', function () { return read(this)?.rect.left ?? 0; });
    define('offsetTop', function () { return read(this)?.rect.top ?? 0; });
    // Boxes are page coordinates, so no element reports an offset parent.
    define('offsetParent', () => null);
    define('scrollHeight', function () { return read(this)?.scrollHeight ?? 0; });
    define('scrollWidth', function () { return read(this)?.scrollWidth ?? 0; });
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect(this: HTMLElement) {
        const rect = read(this)?.rect ?? { top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0 };
        return { ...rect, x: rect.left, y: rect.top, toJSON: () => rect } as DOMRect;
    };
}

export function resolveChromiumExecutable(): string | undefined {
    const explicit = process.env.HAPPIER_TEST_CHROMIUM_PATH;
    if (explicit !== undefined && explicit.length > 0) return explicit;
    const agentBrowserRoot = path.join(homedir(), '.agent-browser', 'browsers');
    if (existsSync(agentBrowserRoot)) {
        for (const entry of readdirSync(agentBrowserRoot).sort().reverse()) {
            const candidate = path.join(agentBrowserRoot, entry, 'chrome');
            if (existsSync(candidate)) return candidate;
        }
    }
    return undefined;
}

/**
 * The shipped web app renders each element's styles as one Unistyles class, and the font override
 * owner rewrites a pixel line height beside a pixel font size into a multiple of that font size.
 * Under the test runtime the same styles arrive as react-native-web inline styles, so the browser
 * receives the owner's rewrite here; without it, enlarged text would lay out unlike the app.
 */
function shippedLineHeights(container: HTMLElement): HTMLElement {
    const clone = container.cloneNode(true) as HTMLElement;
    for (const element of Array.from(clone.querySelectorAll<HTMLElement>('[style]'))) {
        const ratio = relativeLineHeight({ fontSize: element.style.fontSize, lineHeight: element.style.lineHeight });
        if (ratio !== null) element.style.lineHeight = ratio;
    }
    return clone;
}

/**
 * jsdom writes a `min-width` and `min-height` pair (and the `max-` pair) back as one `min-size` shorthand, which no
 * browser knows: Chromium would drop both, and a cell meant to give way would not shrink as it does in the app.
 */
function expandSizeShorthands(markup: string): string {
    return markup.replace(/(?<![\w-])(min|max)-size:\s*([^;"}]+)/gu, (_match, bound: string, value: string) => {
        const [width, height = width] = value.trim().split(/\s+(?![^(]*\))/u);
        return `${bound}-width: ${width}; ${bound}-height: ${height}`;
    });
}

function serializeStyles(container: HTMLElement): string {
    // react-native-web inserts its rules through the CSSOM (`insertRule`), so a style element's text
    // can be empty while its sheet holds every rule.
    return expandSizeShorthands(Array.from(container.ownerDocument.querySelectorAll('style')).map((element) => {
        const rules = element.sheet?.cssRules;
        return rules !== undefined && rules.length > 0
            ? Array.from(rules).map((rule) => rule.cssText).join('\n')
            : element.textContent ?? '';
    }).join('\n'));
}

function serializeMarkup(container: HTMLElement): string {
    return expandSizeShorthands(shippedLineHeights(container).innerHTML);
}

/**
 * The markup that decides the layout. A child placed by its own `top` takes no room among its siblings, so its order
 * moves no box: a virtualized list sorts such rows for reading and Tab half a second after the last one moved, and that
 * pass is no layout change. Children in the flow keep their order.
 */
function layoutMarkup(container: HTMLElement): string {
    const clone = container.cloneNode(true) as HTMLElement;
    const placed = (node: ChildNode) => node instanceof HTMLElement && node.style.position === 'absolute' && node.style.top !== '';
    // Inner lists first, so a parent sorts children whose own markup is already in one order.
    for (const parent of Array.from(clone.querySelectorAll<HTMLElement>('*')).reverse()) {
        const children = Array.from(parent.childNodes);
        const rows = children.filter(placed) as HTMLElement[];
        if (rows.length === 0 || children.length < 2) continue;
        const order = rows.map((element) => ({ element, markup: element.outerHTML }))
            .sort((left, right) => (left.markup < right.markup ? -1 : left.markup > right.markup ? 1 : 0));
        parent.append(...order.map(({ element }) => element));
    }
    return clone.innerHTML;
}

// The App draws its own fonts. Without them every computer measures with a font it happens to have,
// and text that overflows on one fits on another. Upright Inter comes from the variable file at the
// weight the App declares on the web; text without a family takes Inter's regular face here.
const APP_FONT_DIR = path.resolve(process.cwd(), 'sources/assets/fonts');
const APP_FONT_ORIGIN = 'https://app-fonts.invalid/';
const fontFace = (family: string, file: string, weight = '') =>
    `@font-face{font-family:'${family}';src:url('${APP_FONT_ORIGIN}${file}');${weight}}`;
const APP_FONT_FACES = Object.values(BUNDLED_FONTS).flatMap((font) => Object.values(font.faces).flatMap((face) => {
    const variable: keyof typeof WEB_VARIABLE_FACE_WEIGHTS | undefined = 'variable' in face ? face.variable : undefined;
    if (variable === undefined) {
        const file = [`${face.family}.ttf`, `${face.family}-Regular.ttf`].find((name) => existsSync(path.join(APP_FONT_DIR, name)));
        if (file === undefined) throw new Error(`measureWebLayout: no font file for ${face.family}`);
        return [fontFace(face.family, file)];
    }
    const weight = `font-weight:${WEB_VARIABLE_FACE_WEIGHTS[variable]}`;
    return [face.family, ...(variable === 'regular' ? ['Inter'] : [])].map((family) => fontFace(family, 'InterVariable.ttf', weight));
})).join('');

async function serveAppFonts(page: Page): Promise<void> {
    await page.route(`${APP_FONT_ORIGIN}*`, (route) => route.fulfill({
        path: path.join(APP_FONT_DIR, path.basename(new URL(route.request().url()).pathname)),
        contentType: 'font/ttf', headers: { 'Access-Control-Allow-Origin': '*' },
    }));
}

function serialize(container: HTMLElement, width: number): string {
    // The live document owns theme variables and input modality. Preserve its
    // root attributes through the browser boundary, using the DOM's serializer.
    const html = container.ownerDocument.documentElement.cloneNode(false) as HTMLElement;
    const openingHtml = html.outerHTML.replace(/<\/html>$/u, '');
    return `<!doctype html>${openingHtml}<head><meta charset="utf-8"><style>${APP_FONT_FACES}</style><style>${serializeStyles(container)}</style>`
        + '<style>html,body{margin:0;font-family:Inter,Arial,sans-serif;-webkit-font-smoothing:antialiased}</style>'
        + `</head><body><div id="root" style="display:flex;flex-direction:column;width:${width}px">${serializeMarkup(container)}</div></body></html>`;
}

async function loadBrowserLayout(
    page: Page,
    container: HTMLElement,
    width: number,
    elements = Array.from(container.querySelectorAll('*')),
): Promise<void> {
    // Serializing the markup drops runtime scroll positions. Capture them from the
    // same elements as the markup, using the order shared by the layout replay.
    const offsets: Array<{ index: number; top: number; left: number }> = [];
    elements.forEach((element, index) => {
        const top = element.scrollTop;
        const left = element.scrollLeft;
        if (top || left) offsets.push({ index, top, left });
    });
    await page.setContent(serialize(container, width));
    const missingFonts = await page.evaluate(async () => {
        void document.body.offsetHeight; // Layout asks for the fonts this markup uses.
        await document.fonts.ready;
        return Array.from(document.fonts).filter((face) => face.status === 'error').map((face) => face.family);
    });
    if (missingFonts.length > 0) throw new Error(`measureWebLayout: the App's fonts did not load (${missingFonts.join(', ')})`);
    if (offsets.length === 0) return;

    await page.evaluate(({ offsets, expectedElementCount }) => {
        const browserElements = document.querySelectorAll('#root *');
        if (browserElements.length !== expectedElementCount) {
            throw new Error(`measureWebLayout: the browser parsed ${browserElements.length} elements, jsdom holds ${expectedElementCount}`);
        }
        for (const { index, top, left } of offsets) {
            browserElements[index]!.scrollTo({ top, left, behavior: 'instant' });
        }
    }, { offsets, expectedElementCount: elements.length });
}

export async function measureWebLayout(container: HTMLElement, options: Readonly<{
    viewport: Readonly<{ width: number; height: number }>;
    /** Reuse a browser owned by a composed test. The measurement closes only its own page. */
    browser?: Browser;
    /** Text whose boxes the test needs (headings without a test id). */
    texts?: readonly string[];
    /** Single-line strings in `texts` whose actual inline baseline the test needs. */
    textBaselines?: readonly string[];
    /** Apply real browser focus to the already-rendered control when measuring its visible ring. */
    focusedTestId?: string;
    /** A key pressed once the control holds focus, as a reader does while a landing still holds it. */
    keyAfterFocus?: string;
    /** Scroll a vertically user-scrollable element to its end before measuring. */
    scrollToEndTestId?: string;
    /** Tab presses from the page's start (or the focused control); `tabStops` names what each one reached. */
    tabPresses?: number;
    /** Test ids whose box sides are hit-tested too (`receivesPointerAtEdges`). */
    edgeProbeTestIds?: readonly string[];
    /** Optional visual evidence of the same settled layout measured below. */
    screenshotPath?: string;
    /** The browser's minimum font size preference in pixels (Chrome settings → Appearance → Customize fonts). */
    minimumFontSize?: number;
    /**
     * Replays the browser's boxes into `onLayout` and re-renders until the markup is stable; `flush`
     * is the test's `act` around the replay. Needs {@link installWebLayoutBridge}.
     */
    settle?: (replay: () => Promise<void>) => Promise<void>;
}>): Promise<WebLayoutMeasurement> {
    const { chromium } = await import('playwright');
    const cdpUrl = process.env.HAPPIER_TEST_CHROMIUM_CDP_URL;
    const { minimumFontSize } = options;
    if (minimumFontSize !== undefined && (cdpUrl || options.browser)) {
        throw new Error('measureWebLayout: minimumFontSize needs its own browser profile');
    }
    let browser: Awaited<ReturnType<typeof chromium.launch>> | undefined;
    let profile: Awaited<ReturnType<typeof chromium.launchPersistentContext>> | undefined;
    let profileDir: string | undefined;
    try {
        if (minimumFontSize !== undefined) {
            profileDir = mkdtempSync(path.join(tmpdir(), 'happier-web-layout-'));
            mkdirSync(path.join(profileDir, 'Default'));
            writeFileSync(path.join(profileDir, 'Default', 'Preferences'),
                JSON.stringify({ webkit: { webprefs: { minimum_font_size: minimumFontSize } } }));
            const executablePath = resolveChromiumExecutable();
            profile = await chromium.launchPersistentContext(profileDir, executablePath === undefined ? {} : { executablePath });
        } else if (options.browser) {
            browser = options.browser;
        } else if (cdpUrl) {
            browser = await chromium.connectOverCDP(cdpUrl);
        } else {
            const executablePath = resolveChromiumExecutable();
            browser = await chromium.launch(executablePath === undefined ? {} : { executablePath });
        }
    } catch (error) {
        if (profileDir !== undefined) rmSync(profileDir, { recursive: true, force: true });
        throw new Error(cdpUrl
            ? `measureWebLayout could not connect to HAPPIER_TEST_CHROMIUM_CDP_URL (${String(error)})`
            : `measureWebLayout needs a Chromium: set HAPPIER_TEST_CHROMIUM_PATH (${String(error)})`);
    }
    let page: Awaited<ReturnType<NonNullable<typeof browser>['newPage']>> | undefined;
    try {
        const viewport = { width: options.viewport.width, height: options.viewport.height };
        if (profile !== undefined) {
            page = await profile.newPage();
            await page.setViewportSize(viewport);
            await page.setContent('<p style="font-size:1px">probe</p>');
            const applied = await page.evaluate(() => parseFloat(getComputedStyle(document.querySelector('p')!).fontSize));
            if (applied < minimumFontSize!) {
                throw new Error(`measureWebLayout: this browser ignored minimumFontSize (${applied}px); use a full Chrome via HAPPIER_TEST_CHROMIUM_PATH`);
            }
        } else {
            page = await browser!.newPage({ viewport });
        }
        await serveAppFonts(page);
        const { settle } = options;
        if (settle !== undefined) {
            // Owners measure in chains (a probe sizes a field, the field then measures its content), so
            // replay until two passes in a row leave the layout's markup unchanged.
            let unchanged = 0;
            for (let pass = 0; pass < 8 && unchanged < 2; pass += 1) {
                const before = layoutMarkup(container);
                // The elements serialized now are the ones the browser measures; a runtime that re-renders
                // on its own timers (a virtualized list) may change the markup while the page loads.
                const elements = Array.from(container.querySelectorAll('*'));
                await loadBrowserLayout(page, container, options.viewport.width, elements);
                const boxes = await page.evaluate(() => Array.from(document.querySelectorAll('#root *')).map((element) => {
                    const r = element.getBoundingClientRect();
                    return { rect: { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height },
                        scrollHeight: element.scrollHeight, scrollWidth: element.scrollWidth };
                }));
                if (elements.length !== boxes.length) {
                    throw new Error(`measureWebLayout: the browser parsed ${boxes.length} elements, jsdom holds ${elements.length}`);
                }
                elements.forEach((element, index) => geometry.set(element, boxes[index]!));
                await settle(async () => {
                    const entriesByObserver = new Map<LayoutObserver, LayoutObserverEntry[]>();
                    for (const target of elements) {
                        for (const observer of (target as ObservedElement)[observerRecords] ?? []) {
                            const entries = entriesByObserver.get(observer) ?? [];
                            const rect = geometry.get(target)!.rect;
                            entries.push({ target, contentRect: { width: rect.width, height: rect.height } });
                            entriesByObserver.set(observer, entries);
                        }
                    }
                    for (const [observer, entries] of entriesByObserver) observer.callback(entries);
                    // react-native-web measures on a timer, then the owners commit their state.
                    await new Promise<void>((resolve) => setTimeout(resolve, 0));
                    await new Promise<void>((resolve) => setTimeout(resolve, 0));
                });
                unchanged = layoutMarkup(container) === before ? unchanged + 1 : 0;
            }
            if (unchanged < 2) {
                throw new Error('measureWebLayout: layout did not settle after 8 passes (two unchanged passes required)');
            }
        }
        await loadBrowserLayout(page, container, options.viewport.width);
        if (options.textBaselines !== undefined) await page.evaluate(() => document.fonts.ready.then(() => undefined));
        if (options.focusedTestId) await page.getByTestId(options.focusedTestId).focus();
        if (options.keyAfterFocus) await page.keyboard.press(options.keyAfterFocus);
        if (options.scrollToEndTestId) {
            await page.getByTestId(options.scrollToEndTestId).evaluate(element => {
                const { overflowY } = getComputedStyle(element);
                if (overflowY === 'auto' || overflowY === 'scroll') element.scrollTop = element.scrollHeight;
            });
        }
        const tabStops: (string | null)[] = [];
        for (let press = 0; press < (options.tabPresses ?? 0); press += 1) {
            await page.keyboard.press('Tab');
            tabStops.push(await page.evaluate(() => document.activeElement?.getAttribute('data-testid') ?? null));
        }
        if (process.env.HAPPIER_TEST_WEB_LAYOUT_DEBUG) {
            console.log('DEBUG', await page.evaluate((selector: string) => Array.from(document.querySelectorAll(selector)).map((element) => {
                const chain: string[] = [];
                let node: Element | null = element;
                for (let i = 0; i < 5 && node !== null; i += 1, node = node.parentElement) {
                    const r = node.getBoundingClientRect(); const cs = getComputedStyle(node);
                    chain.push(`${node.tagName} x=${r.left} w=${r.width} y=${r.top} h=${r.height} jc=${cs.justifyContent} ai=${cs.alignItems} fg=${cs.flexGrow} fb=${cs.flexBasis} wrap=${cs.flexWrap} dir=${cs.flexDirection} lh=${cs.lineHeight} style=${node.getAttribute('style') ?? ''}`);
                }
                return chain.join('\n  ');
            }).join('\n'), process.env.HAPPIER_TEST_WEB_LAYOUT_DEBUG));
        }
        const measured = await page.evaluate(({ texts, textBaselines, edgeProbeTestIds }) => {
            const reaches = (element: Element, x: number, y: number) => {
                const topmost = document.elementFromPoint(x, y);
                return topmost !== null && element.contains(topmost);
            };
            const box = (element: Element) => {
                const r = element.getBoundingClientRect();
                const computed = getComputedStyle(element);
                // Overflow can be intentional (for example, an invisible touch target extending past
                // its drawn control). It is a hard cut only on an axis the host actually clips.
                const clipped = (computed.overflowX !== 'visible' && element.scrollWidth > element.clientWidth + 1)
                    || (computed.overflowY !== 'visible' && element.scrollHeight > element.clientHeight + 1);
                const topmost = r.width > 0 && r.height > 0
                    ? document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) : null;
                return { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height,
                    clipped, text: (element as HTMLElement).innerText ?? '',
                    receivesPointer: topmost !== null && element.contains(topmost),
                    ...(edgeProbeTestIds.includes(element.getAttribute('data-testid') ?? '') && r.width > 2 && r.height > 2 ? {
                        receivesPointerAtEdges: {
                            left: reaches(element, r.left + 1, r.top + r.height / 2),
                            right: reaches(element, r.right - 1, r.top + r.height / 2),
                            top: reaches(element, r.left + r.width / 2, r.top + 1),
                            bottom: reaches(element, r.left + r.width / 2, r.bottom - 1),
                        },
                    } : null),
                    outlineWidth: parseFloat(computed.outlineWidth), outlineStyle: computed.outlineStyle,
                    backgroundColor: computed.backgroundColor, backgroundImage: computed.backgroundImage,
                    fontFamily: computed.fontFamily,
                    fontSize: parseFloat(computed.fontSize), lineHeight: parseFloat(computed.lineHeight),
                    clientWidth: element.clientWidth, scrollWidth: element.scrollWidth, scrollLeft: element.scrollLeft,
                    clientHeight: element.clientHeight, scrollHeight: element.scrollHeight };
            };
            const byTestId: Array<[string, ReturnType<typeof box>]> = [];
            for (const element of Array.from(document.querySelectorAll('[data-testid]'))) {
                byTestId.push([element.getAttribute('data-testid') ?? '', box(element)]);
            }
            const byText: Array<[string, ReturnType<typeof box> & Pick<WebLayoutRect, 'textFragments' | 'textBaseline'>]> = [];
            for (const element of Array.from(document.querySelectorAll('body *'))) {
                const own = Array.from(element.childNodes).filter((node) => node.nodeType === Node.TEXT_NODE)
                    .map((node) => node.textContent ?? '').join('');
                if (texts.includes(own)) {
                    // An opacity-hidden separator still owns layout space, but
                    // has no visible glyph. Return text boxes a reader can see.
                    let visible = true;
                    for (let node: Element | null = element; node !== null; node = node.parentElement) {
                        const computed = getComputedStyle(node);
                        if (computed.opacity === '0' || computed.visibility === 'hidden' || computed.display === 'none') { visible = false; break; }
                    }
                    if (visible) {
                        const textFragments = Array.from(element.childNodes).filter(node => node.nodeType === Node.TEXT_NODE)
                            .flatMap(node => {
                                const range = document.createRange();
                                range.selectNodeContents(node);
                                return Array.from(range.getClientRects(), ({ top, bottom, left, right, width, height }) =>
                                    ({ top, bottom, left, right, width, height }));
                            });
                        const originalBox = box(element);
                        let textBaseline: number | undefined;
                        if (textBaselines.includes(own) && textFragments.length === 1) {
                            // The bottom of an empty inline block with no line boxes sits on its enclosing baseline.
                            const marker = document.createElement('span');
                            marker.style.cssText = 'display:inline-block;width:0;height:0;vertical-align:baseline';
                            element.append(marker);
                            textBaseline = marker.getBoundingClientRect().bottom;
                            marker.remove();
                        }
                        byText.push([own, { ...originalBox, textFragments, ...(textBaseline === undefined ? {} : { textBaseline }) }]);
                    }
                }
            }
            const focusRings: Array<{ top: number; bottom: number; left: number; right: number; radius: number }> = [];
            for (const element of Array.from(document.querySelectorAll('body *'))) {
                const computed = getComputedStyle(element);
                const width = parseFloat(computed.outlineWidth);
                if (computed.outlineStyle === 'none' || !(width > 0)) continue;
                const r = element.getBoundingClientRect();
                const reach = (parseFloat(computed.outlineOffset) || 0) + width;
                focusRings.push({ top: r.top - reach, bottom: r.bottom + reach, left: r.left - reach, right: r.right + reach,
                    radius: parseFloat(computed.borderTopLeftRadius) || 0 });
            }
            return { byTestId, byText, focusRings };
        }, { texts: options.texts ?? [], textBaselines: options.textBaselines ?? [], edgeProbeTestIds: options.edgeProbeTestIds ?? [] });
        if (options.screenshotPath) await page.screenshot({ path: options.screenshotPath });
        const rects = new Map<string, WebLayoutRect[]>();
        for (const [id, rect] of measured.byTestId) rects.set(id, [...(rects.get(id) ?? []), rect]);
        return {
            rects,
            tabStops,
            rect: (testId) => {
                const found = rects.get(testId)?.[0];
                if (found === undefined) throw new Error(`measureWebLayout: no element with data-testid "${testId}"`);
                return found;
            },
            textRects: (text) => measured.byText.filter(([own]) => own === text).map(([, rect]) => rect),
            focusRings: measured.focusRings,
        };
    } finally {
        // newPage owns its isolated context; close it before disconnecting a CDP connection.
        try {
            await page?.close();
        } finally {
            // For connectOverCDP, Playwright closes only its transport, not the remote browser.
            if (!options.browser) await browser?.close();
            await profile?.close();
            if (profileDir !== undefined) rmSync(profileDir, { recursive: true, force: true });
        }
    }
}
/**
 * A live change replayed in one browser page, so the change's CSS transitions run as they do in the app: the settled page
 * loads at `from`, `change` re-renders jsdom (a window resize, an owner widening its card), and the browser then takes the new
 * viewport, rules and markup by patching its document in place, keeping every element whose position, tag and test id
 * still match, as React does. Each element named in `testIds` must keep its browser identity, or the replay throws.
 * `during` is measured `frames` animation frames later, as a screenshot taken right after the change sees it; `settled`
 * once every running animation has finished. `pageScrollWidth` is the page's sideways extent just after the change.
 */
export async function measureWebLayoutChange(container: HTMLElement, options: Readonly<{
    from: Readonly<{ width: number; height: number }>;
    to: Readonly<{ width: number; height: number }>;
    change: () => Promise<void>;
    testIds: readonly string[];
    frames?: number;
    /** Optional visual evidence of the `during` and `settled` measurements. */
    screenshotPaths?: Readonly<{ during?: string; settled?: string }>;
}>): Promise<Readonly<{
    during: ReadonlyMap<string, WebLayoutRect>;
    settled: ReadonlyMap<string, WebLayoutRect>;
    pageScrollWidth: number;
}>> {
    const { chromium } = await import('playwright');
    const cdpUrl = process.env.HAPPIER_TEST_CHROMIUM_CDP_URL;
    const executablePath = resolveChromiumExecutable();
    const browser = cdpUrl ? await chromium.connectOverCDP(cdpUrl)
        : await chromium.launch(executablePath === undefined ? {} : { executablePath });
    const page = await browser.newPage({ viewport: { width: options.from.width, height: options.from.height } });
    try {
        await page.setContent(serialize(container, options.from.width));
        await page.evaluate((testIds: readonly string[]) => {
            for (const testId of testIds) {
                const element = document.querySelector(`[data-testid="${testId}"]`);
                if (element === null) throw new Error(`measureWebLayoutChange: no element with data-testid "${testId}" before the change`);
                (element as Element & { webLayoutChangeKept?: boolean }).webLayoutChangeKept = true;
            }
        }, options.testIds);
        await options.change();
        await page.setViewportSize({ width: options.to.width, height: options.to.height });
        const measure = () => page.evaluate((testIds: readonly string[]) => testIds.map((testId) => {
            const element = document.querySelector(`[data-testid="${testId}"]`);
            if (element === null) throw new Error(`measureWebLayoutChange: no element with data-testid "${testId}" after the change`);
            const r = element.getBoundingClientRect();
            return [testId, { top: r.top, bottom: r.bottom, left: r.left, right: r.right, width: r.width, height: r.height }] as const;
        }), options.testIds);
        await page.evaluate(async ({ styles, markup, width, frames, testIds }) => {
            document.head.querySelector('style')!.textContent = styles;
            const root = document.getElementById('root')!;
            root.style.width = `${width}px`;
            const next = document.createElement('div');
            next.innerHTML = markup;
            const same = (current: ChildNode, target: ChildNode) => current.nodeType === target.nodeType
                && (current.nodeType !== Node.ELEMENT_NODE || ((current as Element).tagName === (target as Element).tagName
                    && (current as Element).getAttribute('data-testid') === (target as Element).getAttribute('data-testid')));
            const patchChildren = (current: Element, target: Element) => {
                const have = Array.from(current.childNodes);
                Array.from(target.childNodes).forEach((node, index) => {
                    const existing = have[index];
                    if (existing === undefined) current.appendChild(node.cloneNode(true));
                    else if (!same(existing, node)) current.replaceChild(node.cloneNode(true), existing);
                    else if (node.nodeType === Node.ELEMENT_NODE) patchElement(existing as Element, node as Element);
                    else if (existing.textContent !== node.textContent) existing.textContent = node.textContent;
                });
                for (let index = have.length - 1; index >= target.childNodes.length; index -= 1) have[index]!.remove();
            };
            const patchElement = (current: Element, target: Element) => {
                for (const { name } of Array.from(current.attributes)) if (!target.hasAttribute(name)) current.removeAttribute(name);
                for (const { name, value } of Array.from(target.attributes)) if (current.getAttribute(name) !== value) current.setAttribute(name, value);
                patchChildren(current, target);
            };
            patchChildren(root, next);
            for (const testId of testIds) {
                const element = document.querySelector(`[data-testid="${testId}"]`) as (Element & { webLayoutChangeKept?: boolean }) | null;
                if (element?.webLayoutChangeKept !== true) throw new Error(`measureWebLayoutChange: "${testId}" did not keep its element through the change`);
            }
            for (let frame = 0; frame < frames; frame += 1) await new Promise(resolve => requestAnimationFrame(resolve));
        }, { styles: serializeStyles(container), markup: serializeMarkup(container), width: options.to.width,
            frames: options.frames ?? 2, testIds: options.testIds });
        const during = await measure();
        const pageScrollWidth = await page.evaluate(() => document.documentElement.scrollWidth);
        if (options.screenshotPaths?.during) await page.screenshot({ path: options.screenshotPaths.during });
        await page.evaluate(() => Promise.all(document.getAnimations().map(animation => animation.finished)).then(() => undefined));
        const settled = await measure();
        if (options.screenshotPaths?.settled) await page.screenshot({ path: options.screenshotPaths.settled });
        return { during: new Map(during), settled: new Map(settled), pageScrollWidth };
    } finally {
        await page.close();
        await browser.close();
    }
}
