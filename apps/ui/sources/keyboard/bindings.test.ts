import { describe, expect, it } from 'vitest';

import {
    browserShortcutConflicts,
    formatKeybindingCaptureEvent,
    formatKeybindingLabel,
    matchKeybindingRule,
    parseKeybindingRule,
    resolveModModifier,
} from './bindings';
import type { KeyboardContext, NormalizedKeyboardEvent } from './types';

const baseContext: KeyboardContext = {
    isEditableTarget: false,
    isComposing: false,
};

function keyEvent(event: Partial<NormalizedKeyboardEvent>): NormalizedKeyboardEvent {
    return {
        key: '',
        code: '',
        altKey: false,
        ctrlKey: false,
        metaKey: false,
        shiftKey: false,
        repeat: false,
        isComposing: false,
        ...event,
    };
}

describe('keyboard bindings', () => {
    it('matches the physical model-picker slash chord while displaying the slash character', () => {
        const rule = parseKeybindingRule({ binding: 'Mod+Alt+/', allowInEditable: true });
        expect(matchKeybindingRule(rule, keyEvent({ key: '÷', code: 'Slash', metaKey: true, altKey: true }), {
            platform: 'macos', context: { isEditableTarget: true, isComposing: false },
        })).toBe(true);
        expect(formatKeybindingLabel(rule, 'macos')).toBe('Cmd+Option+/');
    });
    it('ignores repeated shortcut capture events while keeping Tab bindable', () => {
        expect(formatKeybindingCaptureEvent({ key: 'h', code: 'KeyH', metaKey: true, repeat: true }, 'macos')).toBeNull();
        expect(formatKeybindingCaptureEvent({ nativeEvent: { key: 'h', ctrlKey: true, repeat: true } }, 'windows')).toBeNull();
        expect(formatKeybindingCaptureEvent({ key: 'Tab', code: 'Tab' }, 'macos')).toBe('Tab');
    });

    it('resolves mod to the platform primary modifier', () => {
        expect(resolveModModifier('macos')).toBe('meta');
        expect(resolveModModifier('ios')).toBe('meta');
        expect(resolveModModifier('windows')).toBe('ctrl');
        expect(resolveModModifier('linux')).toBe('ctrl');
        expect(resolveModModifier('android')).toBe('ctrl');
    });

    it('matches layout-independent shortcuts by code with platform-correct mod', () => {
        const rule = parseKeybindingRule('Mod+K');

        expect(matchKeybindingRule(rule, keyEvent({ code: 'KeyK', key: 'ø', metaKey: true }), {
            platform: 'macos',
            context: baseContext,
        })).toBe(true);
        expect(matchKeybindingRule(rule, keyEvent({ code: 'KeyK', key: 'k', ctrlKey: true }), {
            platform: 'windows',
            context: baseContext,
        })).toBe(true);
        expect(matchKeybindingRule(rule, keyEvent({ code: 'KeyK', key: 'k', ctrlKey: true }), {
            platform: 'macos',
            context: baseContext,
        })).toBe(false);
    });

    it('keeps single-key shortcuts out of editable targets', () => {
        const rule = parseKeybindingRule('?');

        expect(matchKeybindingRule(rule, keyEvent({ key: '?', code: 'Slash', shiftKey: true }), {
            platform: 'macos',
            context: { ...baseContext, isEditableTarget: true },
        })).toBe(false);
    });

    it('treats web-only binding platform rules as web surface rules', () => {
        const rule = parseKeybindingRule({ binding: 'Mod+K', platforms: ['web'] });
        const event = keyEvent({ code: 'KeyK', key: 'k', metaKey: true });

        expect(matchKeybindingRule(rule, event, {
            platform: 'macos',
            surface: 'web',
            context: baseContext,
        })).toBe(true);
        expect(matchKeybindingRule(rule, event, {
            platform: 'macos',
            surface: 'native',
            context: baseContext,
        })).toBe(false);
    });

    it('matches semantic Enter Escape and Tab bindings without physical key codes', () => {
        expect(matchKeybindingRule(parseKeybindingRule('Enter'), keyEvent({ key: 'Enter' }), {
            platform: 'macos',
            context: baseContext,
        })).toBe(true);
        expect(matchKeybindingRule(parseKeybindingRule('Escape'), keyEvent({ key: 'Escape' }), {
            platform: 'macos',
            context: baseContext,
        })).toBe(true);
        expect(matchKeybindingRule(parseKeybindingRule('Tab'), keyEvent({ key: 'Tab' }), {
            platform: 'macos',
            context: baseContext,
        })).toBe(true);
    });

    it('matches the question mark shortcut when the browser event omits a physical key code', () => {
        expect(matchKeybindingRule(parseKeybindingRule('?'), keyEvent({ key: '?', shiftKey: true }), {
            platform: 'macos',
            surface: 'web',
            context: baseContext,
        })).toBe(true);
    });

    it('accepts Shift+Slash from a native bridge reporting an unshifted key', () => {
        expect(matchKeybindingRule(parseKeybindingRule('?'), keyEvent({ key: '/', code: 'Slash', shiftKey: true }), {
            platform: 'android',
            surface: 'native',
            context: baseContext,
        })).toBe(true);
    });

    it('formats display labels from the parsed binding and current platform', () => {
        expect(formatKeybindingLabel(parseKeybindingRule('Mod+K'), 'macos')).toBe('Cmd+K');
        expect(formatKeybindingLabel(parseKeybindingRule('Mod+K'), 'windows')).toBe('Ctrl+K');
        expect(formatKeybindingLabel(parseKeybindingRule('CmdOrCtrl+Shift+2'), 'macos')).toBe('Cmd+Shift+2');
        expect(formatKeybindingLabel(parseKeybindingRule('CmdOrCtrl+Shift+2'), 'windows')).toBe('Ctrl+Shift+2');
        expect(formatKeybindingLabel(parseKeybindingRule('?'), 'linux')).toBe('?');
    });

    it.each(['macos', 'ios', 'windows', 'linux', 'android', 'web'] as const)(
        'formats named and literal backslash chords with the modifiers for %s',
        (platform) => {
            const alt = platform === 'macos' || platform === 'ios' ? 'Option' : 'Alt';
            const mod = platform === 'macos' || platform === 'ios' ? 'Cmd' : 'Ctrl';
            for (const key of ['Backslash', '\\']) {
                expect(formatKeybindingLabel({ binding: `Alt+${key}` }, platform)).toBe(`${alt}+\\`);
                expect(formatKeybindingLabel(parseKeybindingRule(`Alt+Shift+${key}`), platform)).toBe(`${alt}+Shift+\\`);
                expect(formatKeybindingLabel({ binding: `Mod+${key}` }, platform)).toBe(`${mod}+\\`);
            }
        },
    );

    it.each([
        ['Period', '.'],
        ['BracketLeft', '['],
        ['BracketRight', ']'],
        ['Backquote', '`'],
        ['Enter', 'Enter'],
        ['ArrowDown', 'ArrowDown'],
        ['Slash', '/'],
    ])('uses the same display label for the named %s key and its physical code', (key, label) => {
        expect(formatKeybindingLabel({ binding: `Alt+${key}` }, 'linux')).toBe(`Alt+${label}`);
        expect(formatKeybindingLabel({ binding: `Alt+${key}`, code: key, alt: true }, 'linux')).toBe(`Alt+${label}`);
    });

    it('formats captured keyboard events into editable shortcut bindings', () => {
        expect(formatKeybindingCaptureEvent({ key: 'h', code: 'KeyH', metaKey: true }, 'macos')).toBe('Mod+H');
        expect(formatKeybindingCaptureEvent({ key: 'h', code: 'KeyH', ctrlKey: true }, 'windows')).toBe('Mod+H');
        expect(formatKeybindingCaptureEvent({ key: 'ArrowDown', code: 'ArrowDown', altKey: true }, 'macos')).toBe('Alt+ArrowDown');
        expect(formatKeybindingCaptureEvent({ key: 'Tab', code: 'Tab', shiftKey: true }, 'macos')).toBe('Shift+Tab');
        expect(formatKeybindingCaptureEvent({ key: '?', code: 'Slash', shiftKey: true }, 'macos')).toBe('?');
    });

    it.each([
        ['+', 'Equal', true, 'Shift+='],
        ['=', 'Equal', false, '='],
        ['+', 'NumpadAdd', false, 'NumpadAdd'],
        ['-', 'NumpadSubtract', false, 'NumpadSubtract'],
        ['-', 'Minus', false, '-'],
    ] as const)('captures %s on %s as a shortcut only that key triggers', (key, code, shiftKey, binding) => {
        const captured = formatKeybindingCaptureEvent({ key, code, shiftKey, ctrlKey: true }, 'windows');
        expect(captured).toBe(`Mod+${binding}`);
        const rule = parseKeybindingRule(captured!);
        const matches = (pressed: string) => matchKeybindingRule(rule, keyEvent({ key, code: pressed, shiftKey, ctrlKey: true }),
            { platform: 'windows', context: baseContext });
        expect(matches(code)).toBe(true);
        for (const other of ['Equal', 'Minus', 'NumpadAdd', 'NumpadSubtract']) if (other !== code) expect(matches(other), other).toBe(false);
    });

    it('ignores modifier-only captured keyboard events', () => {
        expect(formatKeybindingCaptureEvent({ key: 'Meta', code: 'MetaLeft', metaKey: true }, 'macos')).toBeNull();
        expect(formatKeybindingCaptureEvent({ key: 'Shift', code: 'ShiftLeft', shiftKey: true }, 'windows')).toBeNull();
    });

    it('declares browser-reserved defaults as data', () => {
        expect(browserShortcutConflicts.some((conflict) => conflict.binding === 'Mod+N')).toBe(true);
        expect(browserShortcutConflicts.some((conflict) => conflict.binding === 'Mod+Shift+N')).toBe(true);
        expect(browserShortcutConflicts.some((conflict) => conflict.binding === 'Mod+S')).toBe(true);
        expect(browserShortcutConflicts.every((conflict) => conflict.platforms.includes('web'))).toBe(true);
    });
});
