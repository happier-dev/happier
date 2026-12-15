import { afterEach, describe, expect, it, vi } from 'vitest';
import { JSDOM } from 'jsdom';

import {
    ESCAPE_LAYER_PRIORITIES,
    dispatchEscapeToLayerStack,
    getMaxEscapeKeyBlockerPriority,
    isEscapeEventHandled,
    registerEscapeKeyBlocker,
    registerEscapeLayer,
} from './escape';

afterEach(() => {
    vi.resetModules();
});

describe('escape layer stack', () => {
    it.each([{ isComposing: true }, { keyCode: 229 }])('leaves composition Escape to the input method (%j)', (composition) => {
        const onEscape = vi.fn();
        const unregister = registerEscapeLayer({
            priority: ESCAPE_LAYER_PRIORITIES.modal,
            allowEditableTarget: true,
            onEscape,
        });
        const event = { key: 'Escape', ...composition, preventDefault: vi.fn() };
        try {
            expect(dispatchEscapeToLayerStack(event)).toBe(false);
            expect(onEscape).not.toHaveBeenCalled();
            expect(event.preventDefault).not.toHaveBeenCalled();
        } finally {
            unregister();
        }
    });

    it('dispatches Escape to the highest-priority layer and marks the event handled', () => {
        const low = vi.fn();
        const high = vi.fn();
        const event = {
            key: 'Escape',
            preventDefault: vi.fn(),
            stopPropagation: vi.fn(),
            stopImmediatePropagation: vi.fn(),
        };

        const unregisterLow = registerEscapeLayer({ priority: 10, onEscape: low });
        const unregisterHigh = registerEscapeLayer({ priority: 20, onEscape: high });

        expect(dispatchEscapeToLayerStack(event)).toBe(true);
        expect(high).toHaveBeenCalledTimes(1);
        expect(low).not.toHaveBeenCalled();
        expect(isEscapeEventHandled(event)).toBe(true);
        expect(event.preventDefault).toHaveBeenCalledTimes(1);

        unregisterLow();
        unregisterHigh();
    });

    it('skips editable targets unless the layer explicitly allows them', () => {
        const blocked = vi.fn();
        const allowed = vi.fn(() => false);
        const event = {
            key: 'Escape',
            target: { tagName: 'TEXTAREA' },
        };

        const unregisterBlocked = registerEscapeLayer({ priority: 10, onEscape: blocked });
        const unregisterAllowed = registerEscapeLayer({ priority: 20, allowEditableTarget: true, onEscape: allowed });

        expect(dispatchEscapeToLayerStack(event)).toBe(false);
        expect(allowed).toHaveBeenCalledTimes(1);
        expect(blocked).not.toHaveBeenCalled();

        unregisterBlocked();
        unregisterAllowed();
    });

    it('lets Escape from a code editor reach the enclosing pane, while a field keeps it', () => {
        const pane = vi.fn(() => true);
        const unregister = registerEscapeLayer({ priority: 10, onEscape: pane });
        // Monaco on Chromium: a plain div with role="textbox", and the line under the caret inside it.
        const editorLine = new JSDOM('<div role="textbox" tabindex="0"><span>select 1</span></div>').window.document.querySelector('span');
        try {
            expect(dispatchEscapeToLayerStack({ key: 'Escape', target: { tagName: 'TEXTAREA' } })).toBe(false);
            expect(pane).not.toHaveBeenCalled();
            expect(dispatchEscapeToLayerStack({ key: 'Escape', target: editorLine, preventDefault: vi.fn(), stopPropagation: vi.fn() })).toBe(true);
            expect(pane).toHaveBeenCalledTimes(1);
        } finally {
            unregister();
        }
    });

    it('includes registered layers and blockers in max priority', () => {
        const unregisterBlocker = registerEscapeKeyBlocker(300);
        const unregisterLayer = registerEscapeLayer({ priority: 200, onEscape: () => undefined });

        try {
            expect(getMaxEscapeKeyBlockerPriority()).toBe(300);
            unregisterBlocker();
            expect(getMaxEscapeKeyBlockerPriority()).toBe(200);
            unregisterLayer();
            expect(getMaxEscapeKeyBlockerPriority()).toBe(0);
        } finally {
            unregisterBlocker();
            unregisterLayer();
        }
    });

    it('places session-list selection below panes and overlays but above ordinary focus layers', () => {
        expect(ESCAPE_LAYER_PRIORITIES.sessionListSelection).toBeGreaterThan(ESCAPE_LAYER_PRIORITIES.focusSessionSurface);
        expect(ESCAPE_LAYER_PRIORITIES.sessionListSelection).toBeLessThan(ESCAPE_LAYER_PRIORITIES.pane);
        expect(ESCAPE_LAYER_PRIORITIES.sessionListSelection).toBeLessThan(ESCAPE_LAYER_PRIORITIES.overlay);
    });
});
