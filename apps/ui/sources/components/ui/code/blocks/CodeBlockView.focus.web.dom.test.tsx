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
