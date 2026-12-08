import { describe, expect, it, vi } from 'vitest';
import { createKeyboardShortcutDispatcher } from './runtime';
import type { KeyboardCommandId, KeyboardPlatform, KeyboardWebHost } from './types';

describe('workspace navigation defaults', () => {
    it.each(['macos', 'windows', 'linux'] as const)('delivers navigation from editors on %s without taking browser-owned chords', (platform: KeyboardPlatform) => {
        for (const webHost of ['browser', 'desktop'] as const satisfies readonly KeyboardWebHost[]) {
            const cases: Array<[KeyboardCommandId, string, string, boolean, boolean, boolean, boolean]> = webHost === 'desktop' ? [
                ['workspace.history.back', '-', 'Minus', true, false, false, false],
                ['workspace.history.forward', '_', 'Minus', true, false, false, true],
                ['workspace.tab.next', 'PageDown', 'PageDown', true, false, false, false],
                ['workspace.tab.previous', 'PageUp', 'PageUp', true, false, false, false],
            ] : [
                ['workspace.history.back', '[', 'BracketLeft', false, false, true, true],
                ['workspace.history.forward', ']', 'BracketRight', false, false, true, true],
                ['workspace.tab.next', 'PageDown', 'PageDown', platform !== 'macos', platform === 'macos', true, false],
                ['workspace.tab.previous', 'PageUp', 'PageUp', platform !== 'macos', platform === 'macos', true, false],
            ];
            for (const [id, key, code, ctrlKey, metaKey, altKey, shiftKey] of cases) {
                const handler = vi.fn();
                const dispatch = createKeyboardShortcutDispatcher({ platform, surface: 'web', webHost,
                    singleKeyShortcutsEnabled: false, disabledCommandIds: [], overrides: {}, handlers: { [id]: handler },
                    getContext: () => ({ isEditableTarget: true, isComposing: false }) });
                const event = { key, code, ctrlKey, metaKey, altKey, shiftKey, repeat: false, isComposing: false };
                expect(dispatch(event), `${webHost} ${id}`).toBe(true);
                expect(handler).toHaveBeenCalledOnce();
                expect(dispatch({ ...event, isComposing: true })).toBe(false);
                expect(dispatch({ ...event, repeat: true })).toBe(false);
                if (webHost === 'browser') {
                    expect(dispatch({ ...event, key: 'Tab', code: 'Tab', ctrlKey: true, metaKey: false, altKey: false, shiftKey: false })).toBe(false);
                    expect(dispatch({ ...event, key: 'ArrowLeft', code: 'ArrowLeft', ctrlKey: false, metaKey: false, altKey: true, shiftKey: false })).toBe(false);
                    expect(dispatch({ ...event, key: '[', code: 'BracketLeft', ctrlKey: platform !== 'macos', metaKey: platform === 'macos', altKey: false, shiftKey: false })).toBe(false);
                }
            }
        }
    });
});
