// @vitest-environment jsdom

import { expect, it, vi } from 'vitest';

import { createPageSelectionRect } from './selectionRectPage';

it('reveals the pressed part clear of the sheet below and moves its outline when the viewport gets shorter', async () => {
    vi.stubGlobal('innerHeight', 640);
    // jsdom provides the resize event but has no layout or observer delivery.
    vi.stubGlobal('ResizeObserver', class {
        observe() {}
        disconnect() {}
    });
    const part = document.body.appendChild(document.createElement('button'));
    let bounds = new DOMRect(30, 430, 80, 40);
    vi.spyOn(part, 'getBoundingClientRect').mockImplementation(() => bounds);
    const scrollIntoView = vi.fn(({ block }: ScrollIntoViewOptions) => {
        const lowest = window.innerHeight - bounds.height;
        bounds = new DOMRect(bounds.x, block === 'center' ? lowest / 2 : lowest, bounds.width, bounds.height);
    });
    Object.defineProperty(part, 'scrollIntoView', { value: scrollIntoView });
    const selection = createPageSelectionRect(document, () => {});

    try {
        // The button is visible when tapped, then falls below the resized viewport.
        selection.pick('pressed', part, bounds, true);
        const outline = selection.follow('pressed');
        vi.stubGlobal('innerHeight', 300);
        window.dispatchEvent(new Event('resize'));

        expect(scrollIntoView).toHaveBeenCalledOnce();
        await expect(outline).resolves.toEqual({ x: 30, y: 130, width: 80, height: 40 });
    } finally {
        selection.clear();
        part.remove();
        vi.unstubAllGlobals();
    }
});
