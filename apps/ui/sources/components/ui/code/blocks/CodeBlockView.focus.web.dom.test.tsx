/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';

vi.mock('react-native', async () => vi.importActual('react-native-web'));

const { CodeBlockView } = await import('./CodeBlockView.web');

it('keeps keyboard focus on the block when the last part removes its own button', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const showMore = () => container.querySelector<HTMLElement>('[role="button"][aria-label="Show more"]');
    const press = async () => {
        showMore()!.focus();
        await act(async () => { showMore()!.click(); });
    };
    try {
        await act(async () => root.render(<CodeBlockView code={'x'.repeat(500_000)} showHeaderRow={false} />));
        await press();
        expect(document.activeElement).toBe(showMore());
        await press();
        expect(showMore()).toBeNull();
        const block = container.querySelector('[data-happier-code-block]');
        expect(block).not.toBeNull();
        expect(document.activeElement).toBe(block);
    } finally {
        await act(async () => root.unmount());
        container.remove();
    }
});

it('brings the current Find match into a sideways scroll, and leaves one that already shows', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    // jsdom lays nothing out: the well is 280 wide, every character 8, and marks move with the well's scroll.
    const code = `const a = 1; ${'x'.repeat(100)} flour`;
    const scroller = () => container.querySelector<HTMLElement>('[data-testid="code"]')!;
    const rect = vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
        const mark = (this as HTMLElement).dataset?.testid === 'find-match-current';
        const text = this.textContent ?? '';
        return mark ? new DOMRect(code.indexOf(text) * 8 - scroller().scrollLeft, 0, text.length * 8, 20) : new DOMRect(0, 0, 280, 20);
    });
    const show = async (match: string) => {
        const start = code.indexOf(match);
        await act(async () => root.render(<CodeBlockView code={code} showHeaderRow={false} scrollTestID="code"
            findRanges={[{ start, end: start + match.length, current: true }]} />));
        return container.querySelector('[data-testid="find-match-current"]')!.getBoundingClientRect();
    };
    try {
        await show('const');
        expect(scroller().scrollLeft).toBe(0);
        const mark = await show('flour');
        expect(mark.left).toBeGreaterThanOrEqual(0);
        expect(mark.right).toBeLessThanOrEqual(280);
    } finally {
        rect.mockRestore();
        await act(async () => root.unmount());
        container.remove();
    }
});
