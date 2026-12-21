/** @vitest-environment jsdom */
import * as React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it, vi } from 'vitest';

import { useSubmenuHoverIntent, type SubmenuHoverIntent } from './useSubmenuHoverIntent';

afterEach(() => { vi.useRealTimers(); });

function move(x: number, y: number) {
    window.dispatchEvent(new MouseEvent('pointermove', { clientX: x, clientY: y, bubbles: true }));
}

it('opens no submenu for the row under a resting pointer until the pointer moves', async () => {
    vi.useFakeTimers();
    let intent: SubmenuHoverIntent | null = null;
    function Menu() {
        intent = useSubmenuHoverIntent({ activeItemId: null, enabled: true, closeSubmenu: () => {} });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(<Menu />); });
    const open = vi.fn();

    // The menu opened over its trigger: the row under the pointer reports a hover, and the browser reports
    // where the pointer rests (twice, as content moves under it).
    act(() => { intent!.hoverItem('workflows', open); });
    act(() => { move(548, 531); move(548, 531); vi.advanceTimersByTime(1000); });
    expect(open).not.toHaveBeenCalled();

    // The person moves the pointer: the row they are on opens after the usual dwell.
    act(() => { move(552, 529); vi.advanceTimersByTime(1000); });
    expect(open).toHaveBeenCalledOnce();
    await act(async () => { root.unmount(); });
});

it('discards the resting row hover when the pointer leaves the menu', async () => {
    vi.useFakeTimers();
    let intent: SubmenuHoverIntent | null = null;
    function Menu() {
        intent = useSubmenuHoverIntent({ activeItemId: null, enabled: true, closeSubmenu: () => {} });
        return null;
    }
    const root = createRoot(document.createElement('div'));
    await act(async () => { root.render(<Menu />); });
    const open = vi.fn();

    try {
        act(() => { intent!.hoverItem('workflows', open); });
        // The first move is the event that leaves the menu. Move again over the page outside it.
        act(() => {
            move(552, 529);
            intent!.scheduleClose();
            move(560, 525);
            vi.advanceTimersByTime(1000);
        });
        expect(open).not.toHaveBeenCalled();

        // The same submenu remains available when the pointer intentionally returns to its row.
        act(() => { move(548, 531); intent!.hoverItem('workflows', open); vi.advanceTimersByTime(1000); });
        expect(open).toHaveBeenCalledOnce();
    } finally {
        await act(async () => { root.unmount(); });
    }
});
