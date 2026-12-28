// @vitest-environment jsdom

import * as React from 'react';
import { act, create } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';

import { installAgentInputCommonModuleMocks } from '../agentInputTestHelpers';

installAgentInputCommonModuleMocks();
const { AgentInputScrollableChipRow } = await import('./AgentInputScrollableChipRow');

import { attachActionBarMouseDragScroll } from './attachActionBarMouseDragScroll';

describe('attachActionBarMouseDragScroll', () => {
    it('drags horizontally by updating scrollLeft', () => {
        const node = document.createElement('div');
        node.scrollLeft = 0;

        const onScroll = vi.fn();
        const cleanup = attachActionBarMouseDragScroll({ node, onScroll });

        node.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 40, bubbles: true }));

        expect(node.scrollLeft).toBe(60);
        expect(onScroll).toHaveBeenCalled();

        window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 40, bubbles: true }));
        cleanup();
    });

    it('suppresses click after a drag gesture', () => {
        const node = document.createElement('div');
        node.scrollLeft = 0;

        const cleanup = attachActionBarMouseDragScroll({ node, onScroll: () => {} });

        node.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mousemove', { clientX: 30, bubbles: true }));
        window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 30, bubbles: true }));

        const click = new MouseEvent('click', { bubbles: true, cancelable: true });
        node.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);

        // Next click is not suppressed (didDrag reset).
        const click2 = new MouseEvent('click', { bubbles: true, cancelable: true });
        node.dispatchEvent(click2);
        expect(click2.defaultPrevented).toBe(false);

        cleanup();
    });

    it('does not suppress click after a non-drag click', () => {
        const node = document.createElement('div');
        node.scrollLeft = 0;

        const cleanup = attachActionBarMouseDragScroll({ node, onScroll: () => {} });

        node.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100, bubbles: true }));
        // No movement above threshold.
        window.dispatchEvent(new MouseEvent('mouseup', { button: 0, clientX: 100, bubbles: true }));

        const click = new MouseEvent('click', { bubbles: true, cancelable: true });
        node.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(false);

        cleanup();
    });
});

it('continues dragging the composer rail across a fade change and suppresses the release click', async () => {
    const node = document.createElement('div');
    let contentWidth = 100;
    Object.defineProperties(node, {
        clientWidth: { value: 100 },
        scrollWidth: { get: () => contentWidth },
    });
    let tree: ReturnType<typeof create> | undefined;
    try {
        await act(async () => {
            tree = create(React.createElement(AgentInputScrollableChipRow, { indicatorColor: '#888', children: null }), {
                createNodeMock: ({ props }) => (
                    typeof props === 'object' && props !== null && 'accessibilityRole' in props && props.accessibilityRole === 'toolbar'
                        ? node
                        : {}
                ),
            });
        });
        // Let the rail measure and install the real DOM drag handlers.
        await act(async () => { await new Promise<void>(resolve => requestAnimationFrame(() => resolve())); });
        contentWidth = 400;
        node.dispatchEvent(new MouseEvent('mousedown', { button: 0, clientX: 100 }));
        await act(async () => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 70, cancelable: true })); });
        expect(node.scrollLeft).toBe(30);
        await act(async () => { window.dispatchEvent(new MouseEvent('mousemove', { clientX: 10, cancelable: true })); });
        expect(node.scrollLeft).toBe(90);

        window.dispatchEvent(new MouseEvent('mouseup', { clientX: 10 }));
        const click = new MouseEvent('click', { cancelable: true });
        node.dispatchEvent(click);
        expect(click.defaultPrevented).toBe(true);
    } finally {
        await act(async () => tree?.unmount());
    }
});
