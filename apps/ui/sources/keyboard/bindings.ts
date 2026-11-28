import type {
    KeyboardContext,
    KeyboardPlatform,
    KeyboardSurface,
    KeybindingRule,
    NormalizedKeyboardEvent,
    ParsedKeybindingRule,
} from './types';

export const browserShortcutConflicts: readonly Readonly<{
    binding: string;
    platforms: readonly KeyboardPlatform[];
    reason: 'browser-reserved';
}>[] = [
    { binding: 'Mod+N', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+Shift+N', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+S', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+T', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+W', platforms: ['web'], reason: 'browser-reserved' },
    // Downloads (Ctrl+J) / jump to selection (Safari ⌘J): Jump to a terminal binds Alt+J there.
    { binding: 'Mod+J', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Ctrl+Tab', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Ctrl+Shift+Tab', platforms: ['web'], reason: 'browser-reserved' },
    // The host browser owns address-bar focus, reload and history on the web surface, so the
    // in-app browser chrome binds Alt there instead (see `browser.*` in `commands.ts`).
    { binding: 'Mod+L', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+R', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+[', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+]', platforms: ['web'], reason: 'browser-reserved' },
];


const semanticKeyFallbacks = new Set([
    'Enter',
    'Escape',
    'Tab',
    'Space',
    'ArrowUp',
    'ArrowDown',
    'ArrowLeft',
    'ArrowRight',
    'Home',
    'End',
    'PageUp',
    'PageDown',
    'Backspace',
    'Delete',
    'Slash',
]);

const labelByCode: Readonly<Record<string, string>> = {
    Enter: 'Enter',
    Escape: 'Escape',
    Tab: 'Tab',
    Space: 'Space',
    ArrowUp: 'ArrowUp',
    ArrowDown: 'ArrowDown',
    ArrowLeft: 'ArrowLeft',
    ArrowRight: 'ArrowRight',
    Home: 'Home',
    End: 'End',
    PageUp: 'PageUp',
    PageDown: 'PageDown',
    Backspace: 'Backspace',
    Delete: 'Delete',
    Period: '.',
    BracketLeft: '[',
    BracketRight: ']',
    Slash: '/',
    Backquote: '`',
    Backslash: '\\',
};

export function resolveModModifier(platform: KeyboardPlatform): 'meta' | 'ctrl' {
    return platform === 'macos' || platform === 'ios' ? 'meta' : 'ctrl';
}

import { parseKeybindingRule } from '@happier-dev/protocol/actions/settings/accountSettingBindings';
export { parseKeybindingRule };

function modifierMatches(
    rule: ParsedKeybindingRule,
    event: NormalizedKeyboardEvent,
    platform: KeyboardPlatform,
): boolean {
    const requiredMod = rule.mod ? resolveModModifier(platform) : null;
    const expectedMeta = rule.meta === true || requiredMod === 'meta';
    const expectedCtrl = rule.ctrl === true || requiredMod === 'ctrl';
    return event.metaKey === expectedMeta
        && event.ctrlKey === expectedCtrl
        && event.altKey === (rule.alt === true)
        && event.shiftKey === (rule.shift === true || rule.key === '?');
}

function platformMatches(
    rule: ParsedKeybindingRule,
    options: Readonly<{ platform: KeyboardPlatform; surface?: KeyboardSurface }>,
): boolean {
    return !rule.platforms
        || rule.platforms.includes(options.platform)
        || (options.surface === 'web' && rule.platforms.includes('web'));
}

export type KeybindingMatchFailure = 'key' | 'modifiers' | 'platform' | 'composing' | 'repeat' | 'editable';

/** Chord identity is evaluated first so diagnostics can include unavailable matching rules. */
export function getKeybindingMatchFailure(
    rule: ParsedKeybindingRule,
    event: NormalizedKeyboardEvent,
    options: Readonly<{ platform: KeyboardPlatform; surface?: KeyboardSurface; context: KeyboardContext }>,
): KeybindingMatchFailure | null {
    if (!modifierMatches(rule, event, options.platform)) return 'modifiers';
    if (rule.code) {
        const matches = event.code === rule.code || (semanticKeyFallbacks.has(rule.code)
            && event.code.length === 0
            && event.key.toLowerCase() === String(rule.key ?? rule.code).toLowerCase());
        if (!matches) return 'key';
    } else if (event.key.toLowerCase() !== String(rule.key ?? '').toLowerCase()) {
        return 'key';
    }
    if (!platformMatches(rule, options)) return 'platform';
    if (options.context.isComposing || event.isComposing) return 'composing';
    if (event.repeat) return 'repeat';
    if (options.context.isEditableTarget && rule.allowInEditable !== true) return 'editable';
    return null;
}

export function matchKeybindingRule(
    rule: ParsedKeybindingRule,
    event: NormalizedKeyboardEvent,
    options: Readonly<{ platform: KeyboardPlatform; surface?: KeyboardSurface; context: KeyboardContext }>,
): boolean {
    return getKeybindingMatchFailure(rule, event, options) === null;
}

function displayKey(rule: ParsedKeybindingRule): string {
    if (rule.key === '?') return '?';
    if (rule.code?.startsWith('Key')) return rule.code.slice(3);
    if (rule.code?.startsWith('Digit')) return rule.code.slice(5);
    const label = labelByCode[rule.code ?? rule.key ?? ''];
    if (label) return label;
    return String(rule.key ?? rule.code ?? '').toUpperCase();
}

export function formatKeybindingLabel(rule: ParsedKeybindingRule | KeybindingRule, platform: KeyboardPlatform): string {
    const parsed = 'code' in rule || 'key' in rule ? rule as ParsedKeybindingRule : parseKeybindingRule(rule);
    const labels: string[] = [];
    if (parsed.mod) labels.push(resolveModModifier(platform) === 'meta' ? 'Cmd' : 'Ctrl');
    if (parsed.ctrl) labels.push('Ctrl');
    if (parsed.meta) labels.push('Cmd');
    if (parsed.alt) labels.push(platform === 'macos' || platform === 'ios' ? 'Option' : 'Alt');
    if (parsed.shift && parsed.key !== '?') labels.push('Shift');
    labels.push(displayKey(parsed));
    return labels.join('+');
}

type KeybindingCaptureNativeEvent = Readonly<{
    key?: string;
    code?: string;
    altKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    shiftKey?: boolean;
    isComposing?: boolean;
    repeat?: boolean;
}>;

export type KeybindingCaptureEvent = KeybindingCaptureNativeEvent & Readonly<{
    nativeEvent?: KeybindingCaptureNativeEvent;
}>;

const modifierOnlyKeys = new Set([
    'Alt',
    'AltGraph',
    'Command',
    'Control',
    'Meta',
    'OS',
    'Shift',
]);

function readCaptureEventValue<TKey extends keyof KeybindingCaptureNativeEvent>(
    event: KeybindingCaptureEvent,
    key: TKey,
): KeybindingCaptureNativeEvent[TKey] {
    return event[key] ?? event.nativeEvent?.[key];
}

function keyTokenFromCaptureEvent(event: KeybindingCaptureEvent): string | null {
    const key = readCaptureEventValue(event, 'key') ?? '';
    const code = readCaptureEventValue(event, 'code') ?? '';
    if (modifierOnlyKeys.has(key) || modifierOnlyKeys.has(code.replace(/Left$|Right$/, ''))) return null;
    if (key === '?' || (code === 'Slash' && key === '?')) return '?';
    if (code.startsWith('Key') && code.length === 4) return code.slice(3).toUpperCase();
    if (code.startsWith('Digit') && code.length === 6) return code.slice(5);
    if (labelByCode[code]) return labelByCode[code];
    if (key === ' ') return 'Space';
    if (key.length === 1) return key.toUpperCase();
    return key.length > 0 ? key : null;
}

export function formatKeybindingCaptureEvent(
    event: KeybindingCaptureEvent,
    platform: KeyboardPlatform,
): string | null {
    if (readCaptureEventValue(event, 'isComposing') === true || readCaptureEventValue(event, 'repeat') === true) return null;

    const keyToken = keyTokenFromCaptureEvent(event);
    if (!keyToken) return null;

    const primaryModifier = resolveModModifier(platform);
    const metaKey = readCaptureEventValue(event, 'metaKey') === true;
    const ctrlKey = readCaptureEventValue(event, 'ctrlKey') === true;
    const altKey = readCaptureEventValue(event, 'altKey') === true;
    const shiftKey = readCaptureEventValue(event, 'shiftKey') === true;
    const parts: string[] = [];

    if ((primaryModifier === 'meta' && metaKey) || (primaryModifier === 'ctrl' && ctrlKey)) {
        parts.push('Mod');
    }
    if (ctrlKey && primaryModifier !== 'ctrl') parts.push('Ctrl');
    if (metaKey && primaryModifier !== 'meta') parts.push('Cmd');
    if (altKey) parts.push('Alt');
    if (shiftKey && keyToken !== '?') parts.push('Shift');
    parts.push(keyToken);

    return parts.join('+');
}

export function keybindingRulesAreSemanticallyEqual(
    left: KeybindingRule | string,
    right: KeybindingRule | string,
    platform: KeyboardPlatform,
): boolean {
    return formatKeybindingLabel(parseKeybindingRule(left), platform) === formatKeybindingLabel(parseKeybindingRule(right), platform);
}
