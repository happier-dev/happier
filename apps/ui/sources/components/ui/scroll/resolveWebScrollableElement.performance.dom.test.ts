/** @vitest-environment jsdom */
import { describe, expect, it, vi } from 'vitest';

import {
    isWebElementScrollable,
    resolveWebScrollableElement,
    resolveWebScrollableElementWithin,
} from './resolveWebScrollableElement';

function setBox(
    el: HTMLElement,
    box: Readonly<{
        scrollHeight: number;
        clientHeight: number;
        scrollWidth?: number;
        clientWidth?: number;
        overflowY?: string;
        overflowX?: string;
    }>,
) {
    Object.defineProperty(el, 'scrollHeight', { configurable: true, value: box.scrollHeight });
    Object.defineProperty(el, 'clientHeight', { configurable: true, value: box.clientHeight });
    Object.defineProperty(el, 'scrollWidth', { configurable: true, value: box.scrollWidth ?? 300 });
    Object.defineProperty(el, 'clientWidth', { configurable: true, value: box.clientWidth ?? 300 });
    if (box.overflowY !== undefined) el.style.overflowY = box.overflowY;
    if (box.overflowX !== undefined) el.style.overflowX = box.overflowX;
}

function buildDeepTree(nodeCount: number) {
    const root = document.createElement('div');
    setBox(root, { scrollHeight: 500, clientHeight: 500 });
    const nodes: HTMLElement[] = [];
    for (let i = 0; i < nodeCount; i += 1) {
        const el = document.createElement('div');
        setBox(el, { scrollHeight: 40, clientHeight: 40 });
        root.appendChild(el);
        nodes.push(el);
    }
    document.body.appendChild(root);
    return { root, nodes, cleanup: () => root.remove() };
}

describe('resolveWebScrollableElement performance and caching contracts', () => {
    it('calls getComputedStyle 0 times on a 600-node non-overflowing tree (New Session shape)', () => {
        const { root, cleanup } = buildDeepTree(600);
        const computedSpy = vi.spyOn(window, 'getComputedStyle');
        try {
            const found = resolveWebScrollableElement(root, { win: window, maxDescendants: 600 });
            expect(found).toBeNull();
            expect(computedSpy).toHaveBeenCalledTimes(0);
        } finally {
            computedSpy.mockRestore();
            cleanup();
        }
    });

    it('calls getComputedStyle 0 times when the scrollable container declares inline overflow-y: auto', () => {
        const { root, nodes, cleanup } = buildDeepTree(600);
        const scroller = nodes[550]!;
        setBox(scroller, { scrollHeight: 2400, clientHeight: 600, overflowY: 'auto' });

        const computedSpy = vi.spyOn(window, 'getComputedStyle');
        try {
            const found = resolveWebScrollableElementWithin(root, { win: window, maxDescendants: 600 });
            expect(found).toBe(scroller);
            expect(computedSpy).toHaveBeenCalledTimes(0);
        } finally {
            computedSpy.mockRestore();
            cleanup();
        }
    });

    it('calls getComputedStyle only on overflowing candidates when overflow comes from a CSS class', () => {
        const { root, nodes, cleanup } = buildDeepTree(600);
        const scroller = nodes[480]!;
        setBox(scroller, { scrollHeight: 2400, clientHeight: 600 });
        const originalGetComputedStyle = window.getComputedStyle.bind(window);
        const computedSpy = vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
            if (el === scroller) {
                return { overflow: 'auto', overflowY: 'auto', overflowX: 'visible' } as CSSStyleDeclaration;
            }
            return originalGetComputedStyle(el);
        });

        try {
            const found = resolveWebScrollableElementWithin(root, { win: window, maxDescendants: 600 });
            expect(found).toBe(scroller);
            // Must inspect ONLY the single overflowing node, never the 599 non-overflowing nodes.
            expect(computedSpy).toHaveBeenCalledTimes(1);
            expect(computedSpy).toHaveBeenCalledWith(scroller);
        } finally {
            computedSpy.mockRestore();
            cleanup();
        }
    });

    it('uses an O(1) fast path for [data-happier-scroll-container] without walking 600 descendants', () => {
        const { root, nodes, cleanup } = buildDeepTree(600);
        const marked = nodes[599]!;
        marked.setAttribute('data-happier-scroll-container', '');
        setBox(marked, { scrollHeight: 3000, clientHeight: 700, overflowY: 'auto' });

        const walkerSpy = vi.spyOn(document, 'createTreeWalker');
        const computedSpy = vi.spyOn(window, 'getComputedStyle');
        try {
            const found = resolveWebScrollableElement(root, { win: window, maxDescendants: 600 });
            expect(found).toBe(marked);
            expect(walkerSpy).toHaveBeenCalledTimes(0);
            expect(computedSpy).toHaveBeenCalledTimes(0);
        } finally {
            walkerSpy.mockRestore();
            computedSpy.mockRestore();
            cleanup();
        }
    });

    it('caches resolved scroll containers per root and invalidates cleanly when disconnected or non-scrollable', () => {
        const { root, nodes, cleanup } = buildDeepTree(400);
        const firstScroller = nodes[350]!;
        const fallbackScroller = nodes[100]!;
        setBox(firstScroller, { scrollHeight: 2000, clientHeight: 500, overflowY: 'auto' });
        setBox(fallbackScroller, { scrollHeight: 1500, clientHeight: 400, overflowY: 'auto' });

        const walkerSpy = vi.spyOn(document, 'createTreeWalker');
        try {
            // First resolution discovers the best scroller (larger viewport + overflow).
            const first = resolveWebScrollableElement(root, { win: window, maxDescendants: 600, pick: 'best' });
            expect(first).toBe(firstScroller);
            expect(walkerSpy).toHaveBeenCalledTimes(1);

            // Second resolution hits the WeakMap cache without walking the DOM again.
            const second = resolveWebScrollableElement(root, { win: window, maxDescendants: 600, pick: 'best' });
            expect(second).toBe(firstScroller);
            expect(walkerSpy).toHaveBeenCalledTimes(1);

            // Disconnect the cached scroller — cache MUST invalidate and discover fallbackScroller.
            firstScroller.remove();
            const third = resolveWebScrollableElement(root, { win: window, maxDescendants: 600, pick: 'best' });
            expect(third).toBe(fallbackScroller);
            expect(walkerSpy).toHaveBeenCalledTimes(2);

            // Shrink fallbackScroller so it no longer overflows — cache MUST invalidate and return null.
            setBox(fallbackScroller, { scrollHeight: 400, clientHeight: 400, overflowY: 'auto' });
            const fourth = resolveWebScrollableElement(root, { win: window, maxDescendants: 600, pick: 'best' });
            expect(fourth).toBeNull();
        } finally {
            walkerSpy.mockRestore();
            cleanup();
        }
    });

    it('returns false when win.getComputedStyle is unavailable', () => {
        const el = document.createElement('div');
        setBox(el, { scrollHeight: 1000, clientHeight: 200, overflowY: 'auto' });
        expect(isWebElementScrollable({ el, win: {} as Window })).toBe(false);
    });
});
