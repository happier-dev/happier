export type WebScrollablePickStrategy = 'first' | 'best';

export type ResolveWebScrollableElementOptions = Readonly<{
    win: Window;
    maxDescendants?: number;
    pick?: WebScrollablePickStrategy;
    score?: (el: HTMLElement) => number;
    minOverflowPx?: number;
}>;

const DEFAULT_MAX_DESCENDANTS = 600;
const SCROLL_CONTAINER_ATTR = 'data-happier-scroll-container';
const SCROLL_CONTAINER_SELECTOR = `[${SCROLL_CONTAINER_ATTR}]`;

const NON_SCROLLABLE_TAGS = new Set([
    'SVG', 'PATH', 'G', 'CIRCLE', 'RECT', 'LINE', 'POLYGON', 'POLYLINE', 'ELLIPSE',
    'DEFS', 'CLIPPATH', 'LINEARGRADIENT', 'RADIALGRADIENT', 'STOP', 'USE', 'SYMBOL',
    'IMG', 'BR', 'HR', 'CANVAS', 'SCRIPT', 'STYLE', 'LINK', 'META',
]);

type CachedResolvedScrollable = Readonly<{
    el: HTMLElement;
    pick: WebScrollablePickStrategy;
    minOverflowPx: number;
    rootChildCount: number;
    parent: HTMLElement | null;
    parentChildCount: number;
}>;

const cachedWithinByRoot = new WeakMap<HTMLElement, CachedResolvedScrollable>();
const cachedResolvedByRoot = new WeakMap<HTMLElement, CachedResolvedScrollable>();

function normalizeMinOverflowPx(minOverflowPx: number | undefined): number {
    return typeof minOverflowPx === 'number' && Number.isFinite(minOverflowPx)
        ? Math.max(0, Math.floor(minOverflowPx))
        : 1;
}

function getComputedStyleSafe(win: Window, el: HTMLElement): CSSStyleDeclaration | null {
    try {
        return typeof win.getComputedStyle === 'function' ? win.getComputedStyle(el) : null;
    } catch {
        return null;
    }
}

function isScrollableOverflowValue(value: string | undefined | null): boolean {
    return value === 'auto' || value === 'scroll';
}

export function isWebElementScrollable(input: Readonly<{ el: HTMLElement; win: Window; minOverflowPx?: number }>): boolean {
    if (typeof input.win?.getComputedStyle !== 'function') return false;

    const tagName = input.el.tagName;
    if (typeof tagName === 'string' && NON_SCROLLABLE_TAGS.has(tagName.toUpperCase())) {
        return false;
    }

    const threshold = normalizeMinOverflowPx(input.minOverflowPx);

    // Check overflow geometry before resolving CSS cascade via getComputedStyle:
    // if neither axis overflows, the element cannot scroll regardless of computed overflow.
    const hasOverflowY = input.el.scrollHeight > input.el.clientHeight + threshold;
    const hasOverflowX = input.el.scrollWidth > input.el.clientWidth + threshold;
    if (!hasOverflowY && !hasOverflowX) return false;

    // Fast path: React Native Web ScrollViews and explicit containers declare overflow inline.
    const inlineStyle = (input.el as { style?: CSSStyleDeclaration }).style;
    if (inlineStyle) {
        const inlineY = inlineStyle.overflowY || inlineStyle.overflow;
        const inlineX = inlineStyle.overflowX || inlineStyle.overflow;
        if (hasOverflowY && isScrollableOverflowValue(inlineY)) return true;
        if (hasOverflowX && isScrollableOverflowValue(inlineX)) return true;
    }

    const style = getComputedStyleSafe(input.win, input.el);
    if (!style) return false;

    const overflowY = style.overflowY ?? style.overflow;
    const overflowX = style.overflowX ?? style.overflow;
    const canScrollY = hasOverflowY && isScrollableOverflowValue(overflowY);
    const canScrollX = hasOverflowX && isScrollableOverflowValue(overflowX);
    return canScrollY || canScrollX;
}

function defaultScrollScore(el: HTMLElement): number {
    const viewport = Math.max(el.clientHeight, 0);
    const verticalOverflow = Math.max(el.scrollHeight - el.clientHeight, 0);
    const horizontalOverflow = Math.max(el.scrollWidth - el.clientWidth, 0);
    return viewport * 1_000_000 + verticalOverflow + horizontalOverflow;
}

function readCachedScrollable(
    cache: WeakMap<HTMLElement, CachedResolvedScrollable>,
    root: HTMLElement,
    params: Readonly<{
        win: Window;
        pick: WebScrollablePickStrategy;
        minOverflowPx: number;
        requireContained: boolean;
    }>,
): HTMLElement | null {
    const cached = cache.get(root);
    if (!cached) return null;
    if (cached.pick !== params.pick || cached.minOverflowPx !== params.minOverflowPx) return null;
    if ((cached.el as { isConnected?: boolean }).isConnected === false) {
        cache.delete(root);
        return null;
    }
    if (params.requireContained) {
        const contained = cached.el === root
            || (typeof (root as { contains?: (node: Node) => boolean }).contains === 'function' && root.contains(cached.el));
        if (!contained) {
            cache.delete(root);
            return null;
        }
    }
    const rootChildCount = typeof root.childElementCount === 'number' ? root.childElementCount : -1;
    const parent = cached.el.parentElement ?? null;
    const parentChildCount = parent && typeof parent.childElementCount === 'number' ? parent.childElementCount : -1;
    if (
        cached.rootChildCount !== rootChildCount
        || cached.parent !== parent
        || cached.parentChildCount !== parentChildCount
    ) {
        cache.delete(root);
        return null;
    }
    if (!isWebElementScrollable({ el: cached.el, win: params.win, minOverflowPx: params.minOverflowPx })) {
        cache.delete(root);
        return null;
    }
    return cached.el;
}

function writeCachedScrollable(
    cache: WeakMap<HTMLElement, CachedResolvedScrollable>,
    root: HTMLElement,
    el: HTMLElement,
    pick: WebScrollablePickStrategy,
    minOverflowPx: number,
): void {
    const parent = el.parentElement ?? null;
    cache.set(root, {
        el,
        pick,
        minOverflowPx,
        rootChildCount: typeof root.childElementCount === 'number' ? root.childElementCount : -1,
        parent,
        parentChildCount: parent && typeof parent.childElementCount === 'number' ? parent.childElementCount : -1,
    });
}

function hasScrollContainerAttr(el: HTMLElement): boolean {
    const candidate = el as {
        hasAttribute?: (name: string) => boolean;
        getAttribute?: (name: string) => string | null;
    };
    if (typeof candidate.hasAttribute === 'function') {
        return candidate.hasAttribute(SCROLL_CONTAINER_ATTR);
    }
    if (typeof candidate.getAttribute === 'function') {
        return candidate.getAttribute(SCROLL_CONTAINER_ATTR) !== null;
    }
    return false;
}

function resolveMarkedScrollableWithin(
    root: HTMLElement,
    params: Readonly<{
        win: Window;
        pick: WebScrollablePickStrategy;
        score: (el: HTMLElement) => number;
        minOverflowPx: number;
    }>,
): HTMLElement | null {
    let best: HTMLElement | null = null;
    let bestScore = -Infinity;

    const consider = (el: HTMLElement): boolean => {
        if (!isWebElementScrollable({ el, win: params.win, minOverflowPx: params.minOverflowPx })) return false;
        if (params.pick === 'first') {
            best = el;
            return true;
        }
        const nextScore = params.score(el);
        if (!best || nextScore >= bestScore) {
            best = el;
            bestScore = nextScore;
        }
        return false;
    };

    if (hasScrollContainerAttr(root)) {
        if (consider(root) && params.pick === 'first') return best;
    }

    if (typeof (root as { querySelectorAll?: (selector: string) => NodeListOf<Element> }).querySelectorAll === 'function') {
        try {
            const marked = root.querySelectorAll(SCROLL_CONTAINER_SELECTOR);
            for (let i = 0; i < marked.length; i += 1) {
                const candidate = marked[i] as HTMLElement | undefined;
                if (candidate && hasScrollContainerAttr(candidate) && consider(candidate) && params.pick === 'first') return best;
            }
        } catch {
            // ignore selector errors on synthetic elements
        }
    }

    return best;
}

export function iterateWebDescendantElements(root: Element, input?: Readonly<{ maxNodes?: number }>): Iterable<HTMLElement> {
    const maxNodes = typeof input?.maxNodes === 'number' && Number.isFinite(input.maxNodes)
        ? Math.max(0, Math.floor(input.maxNodes))
        : DEFAULT_MAX_DESCENDANTS;

    function* generator(): Generator<HTMLElement> {
        if (maxNodes <= 0) return;
        const doc: any = (root as any).ownerDocument ?? (globalThis as any).document;
        if (typeof doc?.createTreeWalker === 'function') {
            // NodeFilter.SHOW_ELEMENT === 1; avoid referencing DOM typings in shared RN build.
            const walker: any = doc.createTreeWalker(root, 1);
            let visited = 0;
            let node: any = walker?.nextNode?.();
            while (node && visited < maxNodes) {
                if (node && typeof node === 'object') {
                    const el = node as HTMLElement;
                    yield el;
                }
                visited += 1;
                node = walker.nextNode();
            }
            return;
        }

        try {
            const descendants = Array.from((root as any).querySelectorAll?.('*') ?? []) as HTMLElement[];
            for (let i = 0; i < descendants.length && i < maxNodes; i += 1) {
                yield descendants[i]!;
            }
        } catch {
            // ignore
        }
    }

    return { [Symbol.iterator]: generator };
}

export function resolveWebScrollableElementWithin(
    root: HTMLElement,
    input: ResolveWebScrollableElementOptions,
): HTMLElement | null {
    const pick = input.pick ?? 'best';
    const score = input.score ?? defaultScrollScore;
    const minOverflowPx = normalizeMinOverflowPx(input.minOverflowPx);
    const maxDescendants =
        typeof input.maxDescendants === 'number' && Number.isFinite(input.maxDescendants)
            ? Math.max(0, Math.floor(input.maxDescendants))
            : DEFAULT_MAX_DESCENDANTS;
    const canUseCache = !input.score && maxDescendants > 0;

    if (canUseCache) {
        const cached = readCachedScrollable(cachedWithinByRoot, root, {
            win: input.win,
            pick,
            minOverflowPx,
            requireContained: true,
        });
        if (cached) return cached;
    }

    if (maxDescendants > 0) {
        const marked = resolveMarkedScrollableWithin(root, {
            win: input.win,
            pick,
            score,
            minOverflowPx,
        });
        if (marked) {
            if (canUseCache) writeCachedScrollable(cachedWithinByRoot, root, marked, pick, minOverflowPx);
            return marked;
        }
    }

    let best: HTMLElement | null = null;
    let bestScore = -Infinity;

    const consider = (el: HTMLElement) => {
        if (!isWebElementScrollable({ el, win: input.win, minOverflowPx })) return false;
        if (pick === 'first') {
            best = el;
            return true;
        }
        const nextScore = score(el);
        if (!best || nextScore >= bestScore) {
            best = el;
            bestScore = nextScore;
        }
        return false;
    };

    if (consider(root) && pick === 'first') {
        if (canUseCache && best) writeCachedScrollable(cachedWithinByRoot, root, best, pick, minOverflowPx);
        return best;
    }

    for (const child of iterateWebDescendantElements(root, { maxNodes: maxDescendants })) {
        if (consider(child) && pick === 'first') {
            if (canUseCache && best) writeCachedScrollable(cachedWithinByRoot, root, best, pick, minOverflowPx);
            return best;
        }
    }

    if (canUseCache && best) {
        writeCachedScrollable(cachedWithinByRoot, root, best, pick, minOverflowPx);
    }

    return best;
}

export function resolveWebScrollableElement(
    root: HTMLElement,
    input: ResolveWebScrollableElementOptions & Readonly<{ maxAncestors?: number }>,
): HTMLElement | null {
    const pick = input.pick ?? 'best';
    const minOverflowPx = normalizeMinOverflowPx(input.minOverflowPx);
    const maxDescendants =
        typeof input.maxDescendants === 'number' && Number.isFinite(input.maxDescendants)
            ? Math.max(0, Math.floor(input.maxDescendants))
            : DEFAULT_MAX_DESCENDANTS;
    const maxAncestors =
        typeof input.maxAncestors === 'number' && Number.isFinite(input.maxAncestors)
            ? Math.max(0, Math.floor(input.maxAncestors))
            : 40;
    const canUseCache = !input.score && maxDescendants > 0;

    if (canUseCache) {
        const cached = readCachedScrollable(cachedResolvedByRoot, root, {
            win: input.win,
            pick,
            minOverflowPx,
            requireContained: false,
        });
        if (cached) return cached;
    }

    const within = resolveWebScrollableElementWithin(root, input);
    if (within) {
        if (canUseCache) writeCachedScrollable(cachedResolvedByRoot, root, within, pick, minOverflowPx);
        return within;
    }

    let cursor: HTMLElement | null = root.parentElement;
    let steps = 0;
    while (cursor && steps < maxAncestors) {
        if (isWebElementScrollable({ el: cursor, win: input.win, minOverflowPx })) {
            if (canUseCache) writeCachedScrollable(cachedResolvedByRoot, root, cursor, pick, minOverflowPx);
            return cursor;
        }
        cursor = cursor.parentElement;
        steps += 1;
    }
    return null;
}
