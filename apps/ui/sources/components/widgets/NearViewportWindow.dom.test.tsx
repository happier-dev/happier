/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

vi.mock('react-native', async () => {
    const { getVitestNodeBuiltin } = await import('@/dev/vitestNodeBuiltins');
    const { createRequire } = getVitestNodeBuiltin<Pick<typeof import('node:module'), 'createRequire'>>('node:module');
    // The package-name RNW request has a Node shim; its absolute entry is the real DOM boundary.
    return await vi.importActual(createRequire(import.meta.url).resolve('react-native-web'));
});

const { PluginUiScrollActivityProvider } = await import('@happier-dev/plugin-ui/advanced');
const { NearViewportWindow } = await import('./NearViewportWindow');
const { createNearViewportTracker } = await import('./nearViewport');

const mounted: Array<() => void> = [];
afterEach(() => { for (const unmount of mounted.splice(0)) unmount(); });

async function renderRow() {
    const container = document.createElement('div');
    let scrollOffset = 0;
    container.getBoundingClientRect = () => DOMRect.fromRect({ y: -scrollOffset, width: 280, height: 52_000 });
    const tracker = createNearViewportTracker({ initialViewportHeight: 1_000, quantum: 40, overscan: false,
        readContentNode: () => container });
    const scroll = (y: number) => {
        scrollOffset = y;
        tracker.onScroll({ nativeEvent: { contentOffset: { x: 0, y } } } as Parameters<typeof tracker.onScroll>[0]);
    };
    document.body.append(container);
    const root = createRoot(container);
    mounted.push(() => { act(() => root.unmount()); container.remove(); });
    await act(async () => {
        root.render(<PluginUiScrollActivityProvider tracker={tracker}>
            <NearViewportWindow id="row" testID="window" pinned={false} estimatedTop={0} estimatedHeight={40}>
                <button data-testid="row">Row</button>
            </NearViewportWindow>
            <button data-testid="elsewhere">Elsewhere</button>
        </PluginUiScrollActivityProvider>);
    });
    await act(async () => {});
    const shell = container.querySelector<HTMLElement>('[data-testid="window"]')!;
    shell.getBoundingClientRect = () => DOMRect.fromRect({ y: -scrollOffset, width: 280, height: 40 });
    await act(async () => tracker.onContentSizeChange(280, 52_000));
    const row = () => container.querySelector<HTMLElement>('[data-testid="row"]');
    const elsewhere = container.querySelector<HTMLElement>('[data-testid="elsewhere"]')!;
    if (!row()) throw new Error('The near row must be built');
    return { scroll, row, elsewhere };
}

describe('NearViewportWindow held rows', () => {
    it('unbuilds an untouched row scrolled off the viewport', async () => {
        const { scroll, row } = await renderRow();
        await act(async () => scroll(50_000));
        expect(row()).toBeNull();
    });

    it('keeps the keyboard-focused row built and focused off the viewport, and releases it when focus leaves', async () => {
        const { scroll, row, elsewhere } = await renderRow();
        const node = row()!;
        await act(async () => { node.focus(); });
        await act(async () => scroll(50_000));
        expect(row()).toBe(node);
        expect(document.activeElement).toBe(node);
        await act(async () => scroll(0));
        expect(document.activeElement).toBe(node);
        await act(async () => { scroll(50_000); elsewhere.focus(); });
        expect(row()).toBeNull();
    });

    it('keeps a row being dragged built off the viewport until its drag ends', async () => {
        const { scroll, row } = await renderRow();
        const node = row()!;
        // The entity drag binding stops its dragstart from bubbling, so only capture sees it.
        node.addEventListener('dragstart', event => event.stopPropagation());
        await act(async () => { node.dispatchEvent(new Event('dragstart', { bubbles: true })); });
        await act(async () => scroll(50_000));
        expect(row()).toBe(node);
        await act(async () => { node.dispatchEvent(new Event('dragend', { bubbles: true })); });
        expect(row()).toBeNull();
    });
});
