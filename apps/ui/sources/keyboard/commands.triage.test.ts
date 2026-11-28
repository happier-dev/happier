import { describe, expect, it } from 'vitest';
import { createKeyboardShortcutDispatcher } from './runtime';
import type { KeyboardCommandId, NormalizedKeyboardEvent } from './types';

describe('focused triage shortcuts', () => {
    it.each(['sessions.triage', 'inbox.item'] as const)('dispatches %s verbs only with a focused handler and respects preferences', scope => {
        const calls: string[] = [];
        const verbs = scope === 'sessions.triage'
            ? ['settle', 'snooze', 'toggleRead', 'archive', 'open']
            : ['settle', 'snooze', 'read.toggle', 'archive', 'open'];
        const handlers = Object.fromEntries(verbs.map(verb => [`${scope}.${verb}`, () => { calls.push(verb); }])) as Partial<Record<KeyboardCommandId, () => void>>;
        const options = { platform: 'linux' as const, surface: 'web' as const, singleKeyShortcutsEnabled: true,
            disabledCommandIds: [], overrides: {}, handlers,
            getContext: () => ({ isEditableTarget: false, isComposing: false }) };
        const event = (key: string, shiftKey = false): NormalizedKeyboardEvent => ({ key, code: /^[a-z]$/.test(key) ? `Key${key.toUpperCase()}` : key, shiftKey,
            metaKey: false, ctrlKey: false, altKey: false, repeat: false, isComposing: false });
        const dispatch = createKeyboardShortcutDispatcher(options);
        for (const key of ['e', 'h', 'u', '#', 'Enter']) expect(dispatch(event(key)), key).toBe(true);
        expect(dispatch(event('#', true))).toBe(true);
        expect(calls).toEqual([...verbs, 'archive']);
        expect(createKeyboardShortcutDispatcher({ ...options, handlers: {} })(event('e'))).toBe(false);
        expect(createKeyboardShortcutDispatcher({ ...options, singleKeyShortcutsEnabled: false })(event('e'))).toBe(false);
        expect(createKeyboardShortcutDispatcher({ ...options, getContext: () => ({ isEditableTarget: true, isComposing: false }) })(event('u'))).toBe(false);
        expect(createKeyboardShortcutDispatcher({ ...options, overrides: { [`${scope}.settle`]: [{ binding: 'q' }] } })(event('e'))).toBe(false);
    });
});
