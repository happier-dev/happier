import { isWebElementScrollable, resolveWebScrollableElement } from '../../ui/scroll/resolveWebScrollableElement';

export type WebTranscriptScrollMetrics = Readonly<{
    element: HTMLElement;
    scrollTop: number;
    scrollHeight: number;
    clientHeight: number;
}>;

function isElementExplicitlyHidden(element: HTMLElement): boolean {
    const checkVisibility = (element as HTMLElement & { checkVisibility?: () => boolean }).checkVisibility;
    return typeof checkVisibility === 'function' && !checkVisibility.call(element);
}

const PARKED_SCROLL_RANGE_WRITE_KEY = 'parked-scroll-range';

let scopedWebTranscriptScrollMetrics: WebTranscriptScrollMetrics | null = null;
let frameCachedWebTranscriptScrollMetrics: WebTranscriptScrollMetrics | null = null;
let lazyScopedWebTranscriptScrollMetricsDepth = 0;
let elementOnlyWebTranscriptScrollLookupDepth = 0;

const pendingPostReadWritesByElement = new WeakMap<HTMLElement, Map<string, () => void>>();
const dirtyPostReadWriteElements = new Set<HTMLElement>();
const lastAppliedParkedMinHeightByContent = new WeakMap<HTMLElement, string>();
let frameBoundaryRafScheduled = false;

function scheduleFrameBoundaryFlush(): void {
    if (frameBoundaryRafScheduled) return;
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => unknown }).requestAnimationFrame;
    if (typeof raf !== 'function') return;
    frameBoundaryRafScheduled = true;
    raf.call(globalThis, () => {
        frameBoundaryRafScheduled = false;
        flushWebTranscriptPostReadWrites();
        frameCachedWebTranscriptScrollMetrics = null;
    });
}

function flushPendingWritesIfNoRafAndUnscoped(): void {
    if (dirtyPostReadWriteElements.size === 0) return;
    if (lazyScopedWebTranscriptScrollMetricsDepth > 0 || scopedWebTranscriptScrollMetrics !== null) return;
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => unknown }).requestAnimationFrame;
    if (typeof raf === 'function') {
        scheduleFrameBoundaryFlush();
        return;
    }
    flushWebTranscriptPostReadWrites();
}

/**
 * Resolves only the connected transcript scroll element inside `resolveWebTranscriptScrollMetrics`
 * without reading `scrollTop`/`scrollHeight`/`clientHeight` (preventing forced Blink layout reflows
 * on callers that only inspect `.element`, such as document pointerdown/focusin ownership checks).
 */
export function withWebTranscriptScrollElementOnly<T>(fn: () => T): T {
    elementOnlyWebTranscriptScrollLookupDepth += 1;
    try {
        return fn();
    } finally {
        elementOnlyWebTranscriptScrollLookupDepth -= 1;
    }
}

/**
 * Invalidates the active synchronous and frame-scoped scroll-metrics caches when a programmatic
 * scroll write or new native scroll event mutates the scroller, ensuring subsequent reads observe
 * live geometry.
 */
export function invalidateScopedWebTranscriptScrollMetrics(element?: unknown): void {
    if (scopedWebTranscriptScrollMetrics !== null) {
        if (element === undefined || scopedWebTranscriptScrollMetrics.element === element) {
            scopedWebTranscriptScrollMetrics = null;
        }
    }
    if (frameCachedWebTranscriptScrollMetrics !== null) {
        if (element === undefined || frameCachedWebTranscriptScrollMetrics.element === element) {
            frameCachedWebTranscriptScrollMetrics = null;
        }
    }
}

/**
 * Retains an already-read `WebTranscriptScrollMetrics` snapshot across separate callbacks within
 * the same animation frame (e.g. scroll -> ResizeObserver -> React effects), automatically
 * clearing on the next `requestAnimationFrame` boundary or immediately on any write invalidation.
 */
export function retainWebTranscriptScrollMetricsForFrame(metrics: WebTranscriptScrollMetrics | null): void {
    if (!metrics || !metrics.element.isConnected) return;
    const raf = (globalThis as { requestAnimationFrame?: (cb: () => void) => unknown }).requestAnimationFrame;
    if (typeof raf !== 'function') return;
    frameCachedWebTranscriptScrollMetrics = metrics;
    scheduleFrameBoundaryFlush();
}

/**
 * Queues a DOM write keyed by `(element, key)` so repeated updates in one frame coalesce
 * (last-write-wins) and execute after all layout reads, preventing Read -> Write -> Read reflows.
 */
export function scheduleWebTranscriptPostReadWrite(
    element: HTMLElement,
    key: string,
    write: () => void,
): void {
    let writes = pendingPostReadWritesByElement.get(element);
    if (!writes) {
        writes = new Map<string, () => void>();
        pendingPostReadWritesByElement.set(element, writes);
    }
    writes.set(key, write);
    dirtyPostReadWriteElements.add(element);
    flushPendingWritesIfNoRafAndUnscoped();
}

/**
 * Cancels one or all pending post-read DOM writes for `element` (e.g. on unmount cleanup).
 */
export function cancelWebTranscriptPostReadWrite(element: HTMLElement, key?: string): void {
    const writes = pendingPostReadWritesByElement.get(element);
    if (!writes) return;
    if (key === undefined) {
        writes.clear();
        dirtyPostReadWriteElements.delete(element);
        return;
    }
    writes.delete(key);
    if (writes.size === 0) {
        dirtyPostReadWriteElements.delete(element);
    }
}

/**
 * Executes pending post-read DOM writes (optionally scoped to one element) and invalidates cached
 * scroll geometry for each mutated element.
 */
export function flushWebTranscriptPostReadWrites(element?: unknown): void {
    if (dirtyPostReadWriteElements.size === 0) return;
    if (element !== undefined) {
        if (!(typeof HTMLElement !== 'undefined' && element instanceof HTMLElement)) return;
        if (!dirtyPostReadWriteElements.has(element)) return;
        dirtyPostReadWriteElements.delete(element);
        const writes = pendingPostReadWritesByElement.get(element);
        if (!writes || writes.size === 0) return;
        const tasks = Array.from(writes.values());
        writes.clear();
        for (const task of tasks) {
            task();
        }
        invalidateScopedWebTranscriptScrollMetrics(element);
        return;
    }

    const targets = Array.from(dirtyPostReadWriteElements);
    dirtyPostReadWriteElements.clear();
    for (const target of targets) {
        const writes = pendingPostReadWritesByElement.get(target);
        if (!writes || writes.size === 0) continue;
        const tasks = Array.from(writes.values());
        writes.clear();
        for (const task of tasks) {
            task();
        }
        invalidateScopedWebTranscriptScrollMetrics(target);
    }
}

/**
 * Preserves the parked scroll range through layout `minHeight` while deferring the DOM style write
 * into the post-read write batch so same-frame scroll/resize readers never hit Read -> Write -> Read
 * forced reflow interleaving.
 */
export function preserveWebParkedScrollRangeForElement(
    element: HTMLElement,
    scrollTop: number,
    heldAtEnd: boolean,
): void {
    const content = element.firstElementChild;
    if (!(content instanceof HTMLElement)) return;
    // A composer/notice resize can enlarge the viewport past the parked tail gap.
    // The browser then clamps scrollTop before Legend can maintain its visible row.
    // Keep that offset in range through layout itself; no competing anchor writer.
    const minHeight = heldAtEnd ? '100%' : `calc(100% + ${scrollTop}px)`;
    if (lastAppliedParkedMinHeightByContent.get(content) === minHeight) {
        cancelWebTranscriptPostReadWrite(element, PARKED_SCROLL_RANGE_WRITE_KEY);
        return;
    }
    scheduleWebTranscriptPostReadWrite(element, PARKED_SCROLL_RANGE_WRITE_KEY, () => {
        if (!element.isConnected) return;
        const liveContent = element.firstElementChild;
        if (!(liveContent instanceof HTMLElement)) return;
        if (lastAppliedParkedMinHeightByContent.get(liveContent) === minHeight) return;
        if (liveContent.style.minHeight !== minHeight) {
            liveContent.style.minHeight = minHeight;
        }
        lastAppliedParkedMinHeightByContent.set(liveContent, minHeight);
    });
}

/**
 * Cancels any pending parked-scroll write for `element` and resets `minHeight` on teardown.
 */
export function resetWebParkedScrollRangeForElement(element: HTMLElement | null | undefined): void {
    if (!element) return;
    cancelWebTranscriptPostReadWrite(element, PARKED_SCROLL_RANGE_WRITE_KEY);
    const content = element.firstElementChild;
    if (content instanceof HTMLElement) {
        lastAppliedParkedMinHeightByContent.delete(content);
        if (content.style.minHeight !== '100%') {
            content.style.minHeight = '100%';
        }
        lastAppliedParkedMinHeightByContent.set(content, '100%');
    }
}

/**
 * Reuses one already-read `WebTranscriptScrollMetrics` snapshot across synchronous consumers
 * inside the same scroll-event dispatch (eliminating duplicate forced layout reflows), always
 * clearing on exit and invalidating immediately on any programmatic DOM scroll write.
 */
export function withScopedWebTranscriptScrollMetrics<T>(
    metrics: WebTranscriptScrollMetrics | null,
    fn: () => T,
): T {
    if (!metrics) return fn();
    const previous = scopedWebTranscriptScrollMetrics;
    scopedWebTranscriptScrollMetrics = metrics;
    try {
        return fn();
    } finally {
        scopedWebTranscriptScrollMetrics = previous;
        flushPendingWritesIfNoRafAndUnscoped();
    }
}

/**
 * Opens a lazy scroll-metrics scope for one synchronous web event dispatch (scroll, wheel,
 * layout, or content-size). Performs zero DOM reads if no consumer queries metrics; otherwise
 * caches the first read for the remainder of the dispatch and clears immediately on any
 * programmatic DOM write via `invalidateScopedWebTranscriptScrollMetrics`.
 */
export function withWebTranscriptScrollMetricsScope<T>(fn: () => T): T {
    const previous = scopedWebTranscriptScrollMetrics;
    lazyScopedWebTranscriptScrollMetricsDepth += 1;
    try {
        return fn();
    } finally {
        lazyScopedWebTranscriptScrollMetricsDepth -= 1;
        scopedWebTranscriptScrollMetrics = previous;
        flushPendingWritesIfNoRafAndUnscoped();
    }
}

function readWebTranscriptScrollMetrics(element: HTMLElement): WebTranscriptScrollMetrics {
    const metrics: WebTranscriptScrollMetrics = {
        element,
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
    };
    if (element.isConnected) {
        if (lazyScopedWebTranscriptScrollMetricsDepth > 0) {
            if (scopedWebTranscriptScrollMetrics === null) {
                scopedWebTranscriptScrollMetrics = metrics;
            }
        } else {
            retainWebTranscriptScrollMetricsForFrame(metrics);
        }
    }
    return metrics;
}

function matchesElementParams(
    candidate: WebTranscriptScrollMetrics | null,
    params: Readonly<{
        root: HTMLElement | null | undefined;
        scrollElement?: unknown;
        cachedElement?: HTMLElement | null | undefined;
    }>,
): WebTranscriptScrollMetrics | null {
    if (!candidate || !candidate.element.isConnected) return null;
    const scrollElement = params.scrollElement;
    if (scrollElement !== undefined && scrollElement !== null) {
        return scrollElement === candidate.element ? candidate : null;
    }
    if (params.cachedElement === candidate.element) return candidate;
    const root = params.root ?? null;
    if (root && (root === candidate.element || (typeof (root as any).contains === 'function' && (root as any).contains(candidate.element)))) {
        return candidate;
    }
    return null;
}

function matchScopedMetrics(
    params: Readonly<{
        root: HTMLElement | null | undefined;
        scrollElement?: unknown;
        cachedElement?: HTMLElement | null | undefined;
    }>,
): WebTranscriptScrollMetrics | null {
    return matchesElementParams(scopedWebTranscriptScrollMetrics, params)
        ?? matchesElementParams(frameCachedWebTranscriptScrollMetrics, params);
}

/**
 * Resolves the connected transcript scroll element without reading `scrollTop`/`scrollHeight`/`clientHeight`
 * when the caller only needs the DOM node (e.g. resetting parked-scroll minHeight while bottom-following).
 */
export function resolveWebTranscriptScrollElement(params: Readonly<{
    root: HTMLElement | null | undefined;
    scrollElement?: unknown;
    cachedElement?: HTMLElement | null | undefined;
    win: Window;
    minOverflowPx?: number;
    maxDescendants?: number;
    maxAncestors?: number;
    pick?: 'first' | 'best';
    score?: (el: HTMLElement) => number;
    allowRootFallback?: boolean;
}>): HTMLElement | null {
    const scrollElement = params.scrollElement;
    if (typeof HTMLElement !== 'undefined' && scrollElement instanceof HTMLElement && scrollElement.isConnected) {
        return scrollElement;
    }
    const root = params.root ?? null;
    if (!root) return null;
    const cachedElement = params.cachedElement ?? null;
    if (
        cachedElement
        && (cachedElement as any).isConnected !== false
        && typeof (root as any).contains === 'function'
        && (root as any).contains(cachedElement)
    ) {
        return cachedElement;
    }
    if (isElementExplicitlyHidden(root)) {
        return params.allowRootFallback === true ? root : null;
    }
    const minOverflowPx =
        typeof params.minOverflowPx === 'number' && Number.isFinite(params.minOverflowPx)
            ? Math.max(0, Math.trunc(params.minOverflowPx))
            : 50;
    const element = resolveWebScrollableElement(root, {
        win: params.win,
        minOverflowPx,
        maxDescendants: params.maxDescendants,
        maxAncestors: params.maxAncestors,
        pick: params.pick ?? 'best',
        score: params.score,
    });
    if (!element) {
        return params.allowRootFallback === true ? root : null;
    }
    return element;
}

export function resolveWebTranscriptScrollMetrics(params: Readonly<{
    root: HTMLElement | null | undefined;
    /**
     * The renderer's own scroll node (`getScrollableNode()`): the element it writes scroll offsets
     * to. It is the transcript scroller whether or not content overflows yet, so it is read
     * directly; discovery below only runs before the renderer has published one.
     */
    scrollElement?: unknown;
    cachedElement?: HTMLElement | null | undefined;
    win: Window;
    minOverflowPx?: number;
    maxDescendants?: number;
    maxAncestors?: number;
    pick?: 'first' | 'best';
    score?: (el: HTMLElement) => number;
    allowRootFallback?: boolean;
}>): WebTranscriptScrollMetrics | null {
    const scoped = matchScopedMetrics(params);
    if (scoped) return scoped;

    if (elementOnlyWebTranscriptScrollLookupDepth > 0) {
        const element = resolveWebTranscriptScrollElement(params);
        return element ? { element, scrollTop: 0, scrollHeight: 0, clientHeight: 0 } : null;
    }

    const scrollElement = params.scrollElement;
    if (typeof HTMLElement !== 'undefined' && scrollElement instanceof HTMLElement && scrollElement.isConnected) {
        return readWebTranscriptScrollMetrics(scrollElement);
    }

    const root = params.root ?? null;
    if (!root) return null;

    const minOverflowPx =
        typeof params.minOverflowPx === 'number' && Number.isFinite(params.minOverflowPx)
            ? Math.max(0, Math.trunc(params.minOverflowPx))
            : 50;

    let rootHidden: boolean | undefined;
    const isRootHidden = (): boolean => {
        if (rootHidden === undefined) rootHidden = isElementExplicitlyHidden(root);
        return rootHidden;
    };
    const cachedElement = params.cachedElement ?? null;
    if (
        cachedElement
        && (cachedElement as any).isConnected !== false
        && typeof (root as any).contains === 'function'
        && (root as any).contains(cachedElement)
    ) {
        // Read cachedElement scroll metrics once: a non-zero scroll box is guaranteed visible
        // (display: none elements always report 0x0), avoiding forced checkVisibility() style
        // recalculations and duplicate scrollHeight/clientHeight reads on warm scroll/resize paths.
        const cachedMetrics = readWebTranscriptScrollMetrics(cachedElement);
        if (cachedMetrics.scrollHeight === 0 && cachedMetrics.clientHeight === 0) {
            if (isRootHidden() || isElementExplicitlyHidden(cachedElement)) {
                return cachedMetrics;
            }
        } else if (cachedMetrics.scrollHeight > cachedMetrics.clientHeight + minOverflowPx) {
            const inlineStyle = (cachedElement as { style?: CSSStyleDeclaration }).style;
            const inlineY = inlineStyle?.overflowY || inlineStyle?.overflow;
            if (inlineY === 'auto' || inlineY === 'scroll') {
                return cachedMetrics;
            }
            const computed = typeof params.win?.getComputedStyle === 'function'
                ? params.win.getComputedStyle(cachedElement)
                : null;
            const overflowY = computed?.overflowY ?? computed?.overflow;
            if (overflowY === 'auto' || overflowY === 'scroll') {
                return cachedMetrics;
            }
        } else if (isWebElementScrollable({ el: cachedElement, win: params.win, minOverflowPx })) {
            return cachedMetrics;
        }
    }

    if (isRootHidden()) {
        if (params.allowRootFallback !== true) return null;
        return readWebTranscriptScrollMetrics(root);
    }

    const element = resolveWebScrollableElement(root, {
        win: params.win,
        minOverflowPx,
        maxDescendants: params.maxDescendants,
        maxAncestors: params.maxAncestors,
        pick: params.pick ?? 'best',
        score: params.score,
    });
    if (!element) {
        if (params.allowRootFallback !== true) return null;
        return readWebTranscriptScrollMetrics(root);
    }

    return readWebTranscriptScrollMetrics(element);
}

export function isWebTranscriptScrollable(metrics: WebTranscriptScrollMetrics, minOverflowPx = 1): boolean {
    const threshold = Number.isFinite(minOverflowPx) ? Math.max(0, Math.trunc(minOverflowPx)) : 1;
    return metrics.scrollHeight > metrics.clientHeight + threshold;
}

export function getWebTranscriptDistanceFromBottom(metrics: WebTranscriptScrollMetrics): number {
    return Math.max(0, metrics.scrollHeight - metrics.clientHeight - metrics.scrollTop);
}

export function resolveWebTranscriptMaxScrollTop(metrics: WebTranscriptScrollMetrics): number {
    return Math.max(0, metrics.scrollHeight - metrics.clientHeight);
}

export function isWebTranscriptAtVisualBottom(
    metrics: WebTranscriptScrollMetrics,
    tolerancePx = 0,
): boolean {
    const tolerance =
        typeof tolerancePx === 'number' && Number.isFinite(tolerancePx)
            ? Math.max(0, tolerancePx)
            : 0;
    return getWebTranscriptDistanceFromBottom(metrics) <= tolerance;
}

// A test that ends with a frame still scheduled must not leave the next one reading this frame's geometry.
(globalThis as unknown as { [key: symbol]: Map<string, () => void> | undefined })[Symbol.for('happier.vitest.testResets')]
    ?.set('webTranscriptScrollMetrics', () => {
        frameBoundaryRafScheduled = false;
        frameCachedWebTranscriptScrollMetrics = null;
        scopedWebTranscriptScrollMetrics = null;
        dirtyPostReadWriteElements.clear();
    });
