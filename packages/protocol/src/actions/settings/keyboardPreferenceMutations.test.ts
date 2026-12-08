import { describe, expect, it } from 'vitest';
import { accountSettingsParse } from '../../account/settings/accountSettings';
import { buildKeyboardShortcutResetDelta, buildKeyboardShortcutSetDelta, parseKeybindingRule, type KeybindingRule } from './keyboardPreferenceMutations';

describe('physical punctuation bindings', () => {
    it('keeps the physical slash identity when Option changes the typed character', () => {
        expect(parseKeybindingRule('Mod+Alt+/')).toMatchObject({ key: '/', code: 'Slash', mod: true, alt: true });
    });
    it('represents a shifted plus without confusing the chord separator with the key', () => {
        expect(parseKeybindingRule('Shift+=')).toMatchObject({ code: 'Equal', shift: true });
        expect(parseKeybindingRule('NumpadAdd')).toMatchObject({ code: 'NumpadAdd' });
        expect(parseKeybindingRule('NumpadSubtract')).toMatchObject({ code: 'NumpadSubtract' });
    });
});

describe('single-stroke preference admission', () => {
    it.each(['Ctrl+K Ctrl+C', 'Ctrl+K, Ctrl+C', 'Ctrl+K,Ctrl+C', 'Ctrl+K+C'])('rejects unsupported sequences: %s', (binding) => {
        const parsed = parseKeybindingRule(binding);
        expect(parsed.key).toBeUndefined();
        expect(parsed.code).toBeUndefined();
        expect(buildKeyboardShortcutSetDelta({ commandId: 'composer.focus', binding, disabledCommandIds: [], overrides: {} })).toBeNull();
    });

    it('accepts whitespace around separators and the comma key', () => {
        expect(parseKeybindingRule(' Ctrl + Shift + K ')).toMatchObject({ key: 'k', code: 'KeyK', ctrl: true, shift: true });
        expect(parseKeybindingRule('Mod+,')).toMatchObject({ key: ',', mod: true });
    });
});

describe('host-qualified preference preservation', () => {
    it('round trips each binding target mode while preserving legacy bindings', () => {
        const rules = [{ binding: 'Mod+9', targetMode: 'ask' as const }, { binding: 'Alt+9' }, { binding: 'Mod+8', targetMode: 'current' as const }];
        const settings = accountSettingsParse({ keyboardShortcutOverridesV1: { 'action:review.start': rules } });
        expect(settings.keyboardShortcutOverridesV1['action:review.start']).toEqual(rules);
        const delta = buildKeyboardShortcutSetDelta({ commandId: 'composer.focus', binding: 'Mod+L', disabledCommandIds: [], overrides: settings.keyboardShortcutOverridesV1 });
        expect(accountSettingsParse({ ...settings, ...delta }).keyboardShortcutOverridesV1['action:review.start']).toEqual(rules);
        const changed = buildKeyboardShortcutSetDelta({ commandId: 'action:review.start', bindings: rules, disabledCommandIds: [], overrides: {} });
        expect(changed?.keyboardShortcutOverridesV1['action:review.start']).toEqual(rules);
    });
    it('retains another command’s full rules through set, reset and persisted reads', () => {
        const rules: KeybindingRule[] = [{ binding: 'Mod+P', webHost: 'desktop', platforms: ['macos', 'linux'],
            blockedSurfaces: ['native'], allowInEditable: false, nativeConsumable: true, conflictScope: 'global' },
        { binding: 'Alt+P', webHost: 'browser' }];
        const settings = accountSettingsParse({ keyboardShortcutOverridesV1: { 'commandPalette.open': rules } });
        expect(settings.keyboardShortcutOverridesV1['commandPalette.open']).toEqual(rules);
        const delta = buildKeyboardShortcutSetDelta({ commandId: 'composer.focus', binding: 'Mod+L', disabledCommandIds: [], overrides: settings.keyboardShortcutOverridesV1 });
        expect(delta?.keyboardShortcutOverridesV1['commandPalette.open']).toEqual(rules);
        const updated = accountSettingsParse({ ...settings, ...delta });
        const reset = buildKeyboardShortcutResetDelta({ commandId: 'composer.focus', disabledCommandIds: [], overrides: updated.keyboardShortcutOverridesV1 });
        expect(reset.keyboardShortcutOverridesV1).toEqual({ 'commandPalette.open': rules });
        expect(accountSettingsParse({ ...updated, ...reset }).keyboardShortcutOverridesV1).toEqual({ 'commandPalette.open': rules });
    });
});
