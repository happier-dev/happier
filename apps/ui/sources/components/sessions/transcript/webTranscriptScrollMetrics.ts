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

let scopedWebTranscriptScrollMetrics: WebTranscriptScrollMetrics | null = null;
let lazyScopedWebTranscriptScrollMetricsDepth = 0;
let elementOnlyWebTranscriptScrollLookupDepth = 0;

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
 * Invalidates the active synchronous scroll-metrics scope when a programmatic scroll write
 * mutates the scroller inside a scroll callback, ensuring subsequent reads observe live geometry.
 */
export function invalidateScopedWebTranscriptScrollMetrics(element?: unknown): void {
    if (scopedWebTranscriptScrollMetrics === null) return;
    if (element === undefined || scopedWebTranscriptScrollMetrics.element === element) {
        scopedWebTranscriptScrollMetrics = null;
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
    }
}

function readWebTranscriptScrollMetrics(element: HTMLElement): WebTranscriptScrollMetrics {
    const metrics: WebTranscriptScrollMetrics = {
        element,
        scrollTop: element.scrollTop,
        scrollHeight: element.scrollHeight,
        clientHeight: element.clientHeight,
    };
    if (
        lazyScopedWebTranscriptScrollMetricsDepth > 0
        && scopedWebTranscriptScrollMetrics === null
        && element.isConnected
    ) {
        scopedWebTranscriptScrollMetrics = metrics;
    }
    return metrics;
}

function matchScopedMetrics(
    params: Readonly<{
        root: HTMLElement | null | undefined;
        scrollElement?: unknown;
        cachedElement?: HTMLElement | null | undefined;
    }>,
): WebTranscriptScrollMetrics | null {
    const scoped = scopedWebTranscriptScrollMetrics;
    if (!scoped || !scoped.element.isConnected) return null;
    const scrollElement = params.scrollElement;
    if (scrollElement !== undefined && scrollElement !== null) {
        return scrollElement === scoped.element ? scoped : null;
    }
    if (params.cachedElement === scoped.element) return scoped;
    const root = params.root ?? null;
    if (root && (root === scoped.element || (typeof (root as any).contains === 'function' && (root as any).contains(scoped.element)))) {
        return scoped;
    }
    return null;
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
