// @vitest-environment jsdom
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import { Text } from 'react-native';

// The real RNW host, so `display: none` reaches the DOM.
vi.mock('react-native', async () =>
    (await import('@/dev/testkit/render/measureWebLayout')).createReactNativeWebLayoutMock());

describe('the composer fold under reduced motion', () => {
    it('folds and unfolds the composer at once', async () => {
        // The host's reduced-motion setting, read through the browser's media query (a platform boundary).
        const matchMedia = vi.fn((query: string) => ({ matches: query.includes('prefers-reduced-motion'), addEventListener() {}, removeEventListener() {} }));
        Object.defineProperty(window, 'matchMedia', { configurable: true, value: matchMedia });
        const { FindComposerSlotHost, FindComposerSlotProvider, useFindComposerSlotSeat } = await import('./FindComposerSlot');
        function Fold(props: Readonly<{ folded: boolean }>) {
            useFindComposerSlotSeat(null, props.folded);
            return null;
        }
        const container = document.createElement('div'); document.body.appendChild(container);
        const root = createRoot(container);
        const screen = (folded: boolean) => <FindComposerSlotProvider>
            <Fold folded={folded} />
            <FindComposerSlotHost composer={<Text testID="composer">draft</Text>} />
        </FindComposerSlotProvider>;
        const visible = () => {
            for (let node = container.querySelector<HTMLElement>('[data-testid="composer"]'); node; node = node.parentElement) {
                if (getComputedStyle(node).display === 'none') return false;
            }
            return true;
        };
        try {
            await act(async () => { root.render(screen(false)); });
            await act(async () => { root.render(screen(true)); });
            expect(visible()).toBe(false);
            await act(async () => { root.render(screen(false)); });
            expect(visible()).toBe(true);
        } finally {
            await act(async () => { root.unmount(); }); container.remove();
        }
    });
});
