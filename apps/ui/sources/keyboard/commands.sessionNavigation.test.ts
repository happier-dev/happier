import { describe, expect, it, vi } from 'vitest';

import { buildKeyboardShortcutSettingsModel } from '@/components/settings/keyboard/keyboardShortcutsSettingsModel';

import { createKeyboardShortcutDispatcher } from './runtime';
import type { KeyboardPlatform, KeyboardSurface, KeyboardWebHost, NormalizedKeyboardEvent } from './types';

const event: NormalizedKeyboardEvent = {
    key: '', code: '', altKey: false, ctrlKey: false, metaKey: false, shiftKey: false,
    repeat: false, isComposing: false,
};
const settings = {
    keyboardSingleKeyShortcutsEnabled: true,
    keyboardShortcutDisabledCommandIdsV1: [],
    keyboardShortcutOverridesV1: {},
};

function sessionNavigation(platform: KeyboardPlatform, surface: KeyboardSurface = 'web', webHost: KeyboardWebHost = 'browser') {
    const next = vi.fn();
    const previous = vi.fn();
    const dispatch = createKeyboardShortcutDispatcher({
        platform, surface, webHost, singleKeyShortcutsEnabled: true,
        disabledCommandIds: [], overrides: {},
        handlers: { 'session.visible.next': next, 'session.visible.previous': previous, 'session.mru.next': next, 'session.mru.previous': previous },
        getContext: () => ({ isEditableTarget: true, isComposerTarget: true, isComposing: false }),
    });
    return { next, previous, dispatch };
}

describe('session navigation while typing', () => {
    it.each(['windows', 'linux'] as const)('dispatches both visible session directions from the composer on %s', platform => {
        const { next, previous, dispatch } = sessionNavigation(platform);
        expect(dispatch({ ...event, key: 'ArrowDown', code: 'ArrowDown', altKey: true })).toBe(true);
        expect(dispatch({ ...event, key: 'ArrowUp', code: 'ArrowUp', altKey: true })).toBe(true);
        expect(next).toHaveBeenCalledOnce();
        expect(previous).toHaveBeenCalledOnce();
    });

    it('preserves native Option-arrow paragraph movement on macOS and offers an editable alternative', () => {
        const { next, previous, dispatch } = sessionNavigation('macos');
        expect(dispatch({ ...event, key: 'ArrowDown', code: 'ArrowDown', altKey: true })).toBe(false);
        expect(dispatch({ ...event, key: 'ArrowUp', code: 'ArrowUp', altKey: true })).toBe(false);
        expect(next).not.toHaveBeenCalled();
        expect(previous).not.toHaveBeenCalled();
        expect(dispatch({ ...event, key: 'PageDown', code: 'PageDown', altKey: true, ctrlKey: true })).toBe(true);
        expect(dispatch({ ...event, key: 'PageUp', code: 'PageUp', altKey: true, ctrlKey: true })).toBe(true);
        expect(next).toHaveBeenCalledOnce();
        expect(previous).toHaveBeenCalledOnce();
    });

    it.each(['macos', 'windows', 'linux'] as const)('dispatches both native MRU directions from the composer on %s', platform => {
        const { next, previous, dispatch } = sessionNavigation(platform, 'native');
        expect(dispatch({ ...event, key: 'Tab', code: 'Tab', ctrlKey: true })).toBe(true);
        expect(dispatch({ ...event, key: 'Tab', code: 'Tab', ctrlKey: true, shiftKey: true })).toBe(true);
        expect(next).toHaveBeenCalledOnce();
        expect(previous).toHaveBeenCalledOnce();
    });

    it.each(['browser', 'desktop'] as const)('reports no Mac alternative conflicts on the %s host', webHost => {
        const overrides = {
            'session.visible.next': [{ binding: 'Ctrl+Alt+PageDown', platforms: ['macos'], allowInEditable: true }],
            'session.visible.previous': [{ binding: 'Ctrl+Alt+PageUp', platforms: ['macos'], allowInEditable: true }],
        } satisfies Parameters<typeof buildKeyboardShortcutSettingsModel>[0]['settings']['keyboardShortcutOverridesV1'];
        const model = buildKeyboardShortcutSettingsModel({
            settings: { ...settings, keyboardShortcutOverridesV1: overrides },
            platform: 'macos', surface: 'web', webHost,
        });
        expect(model.conflicts.filter(conflict => conflict.commandIds.some(id => id === 'session.visible.next' || id === 'session.visible.previous'))).toEqual([]);
    });
});
