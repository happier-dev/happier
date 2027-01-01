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
    hostPlatforms?: readonly KeyboardPlatform[];
    userAgentPattern?: RegExp;
    excludedUserAgentPattern?: RegExp;
}>[] = [
    // GNOME window cycling / legacy workspace switching and KDE numbered desktops.
    // Advisory only: window-manager bindings are configurable and may intercept the event.
    ...['Alt+F6', 'Alt+Shift+F6', 'Ctrl+Alt+ArrowLeft', 'Ctrl+Alt+ArrowRight',
        'Ctrl+Alt+ArrowUp', 'Ctrl+Alt+ArrowDown', 'Ctrl+F1', 'Ctrl+F2', 'Ctrl+F3', 'Ctrl+F4']
        .map(binding => ({ binding, platforms: ['web'] as const, hostPlatforms: ['linux'] as const, reason: 'browser-reserved' as const })),
    { binding: 'Mod+N', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+Shift+N', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+S', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+T', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+W', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+Shift+T', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+Shift+W', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+D', platforms: ['web'], reason: 'browser-reserved' },
    // Firefox Linux uses Alt+digits instead of Ctrl+digits for browser tabs.
    ...Array.from({ length: 9 }, (_, i) => ({ binding: `Mod+${i + 1}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, hostPlatforms: ['macos', 'windows'] as const })),
    ...Array.from({ length: 9 }, (_, i) => ({ binding: `Mod+${i + 1}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, excludedUserAgentPattern: /Firefox\//, hostPlatforms: ['linux'] as const })),
    ...Array.from({ length: 9 }, (_, i) => ({ binding: `Alt+${i + 1}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, userAgentPattern: /Firefox\//, hostPlatforms: ['linux'] as const })),
    // Developer tools and bookmarks have browser/platform-specific chords.
    ...['I', 'J', 'C'].map(key => ({ binding: `Mod+Shift+${key}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, hostPlatforms: ['windows', 'linux'] as const, userAgentPattern: /Chrome\/|Chromium\/|Firefox\/|Edg\// })),
    ...['K', 'E', 'M'].map(key => ({ binding: `Mod+Shift+${key}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, hostPlatforms: ['windows', 'linux'] as const, userAgentPattern: /Firefox\// })),
    ...['K', 'E', 'M'].map(key => ({ binding: `Mod+Alt+${key}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, hostPlatforms: ['macos'] as const, userAgentPattern: /Firefox\// })),
    ...['I', 'J', 'C'].map(key => ({ binding: `Mod+Alt+${key}`, platforms: ['web'] as const,
        reason: 'browser-reserved' as const, hostPlatforms: ['macos'] as const,
        ...(key === 'J' ? { userAgentPattern: /Chrome\/|Chromium\/|Firefox\/|Edg\// } : {}) })),
    { binding: 'Mod+Shift+O', platforms: ['web'], reason: 'browser-reserved', hostPlatforms: ['windows', 'linux'], userAgentPattern: /Chrome\/|Chromium\/|Firefox\/|Edg\// },
    { binding: 'Mod+Shift+O', platforms: ['web'], reason: 'browser-reserved', hostPlatforms: ['macos'], userAgentPattern: /Firefox\// },
    { binding: 'Mod+Alt+B', platforms: ['web'], reason: 'browser-reserved', hostPlatforms: ['macos'], userAgentPattern: /Chrome\/|Chromium\/|Edg\// },
    { binding: 'Mod+Alt+N', platforms: ['web'], reason: 'browser-reserved', hostPlatforms: ['macos'], userAgentPattern: /Chrome\/|Chromium\/|Edg\// },
    { binding: 'Mod+Shift+B', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+Shift+D', platforms: ['web'], reason: 'browser-reserved' },
    { binding: 'Mod+Shift+L', platforms: ['web'], reason: 'browser-reserved', hostPlatforms: ['macos'], userAgentPattern: /Safari\//, excludedUserAgentPattern: /Chrome\/|Chromium\/|Edg\// },
    { binding: 'F12', platforms: ['web'], reason: 'browser-reserved', userAgentPattern: /Chrome\/|Chromium\/|Firefox\/|Edg\// },
    { binding: 'Mod+Shift+M', platforms: ['web'], reason: 'browser-reserved', userAgentPattern: /Chrome\/|Chromium\/|Edg\// },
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
    // Its shifted character is the separator of a binding, so the key itself is written.
    Equal: '=',
    NumpadAdd: 'NumpadAdd',
    NumpadSubtract: 'NumpadSubtract',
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
    matchQuestionMarkByCharacter: boolean,
): boolean {
    const requiredMod = rule.mod ? resolveModModifier(platform) : null;
    const expectedMeta = rule.meta === true || requiredMod === 'meta';
    const expectedCtrl = rule.ctrl === true || requiredMod === 'ctrl';
    return event.metaKey === expectedMeta
        && event.ctrlKey === expectedCtrl
        && event.altKey === (rule.alt === true)
        && ((matchQuestionMarkByCharacter && rule.shift !== true)
            || event.shiftKey === (rule.shift === true || rule.key === '?'));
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
    options: Readonly<{ platform: KeyboardPlatform; surface?: KeyboardSurface; context: KeyboardContext; allowRepeat?: boolean }>,
): KeybindingMatchFailure | null {
    // The browser reports the character produced by the layout. Native bridges can report unshifted Slash.
    const matchQuestionMarkByCharacter = options.surface === 'web' && rule.key === '?';
    // AltGr text entry can expose Ctrl+Alt; it is not an application chord.
    if (event.altGraphKey === true || !modifierMatches(rule, event, options.platform, matchQuestionMarkByCharacter)) return 'modifiers';
    if (rule.code && !matchQuestionMarkByCharacter) {
        // Native Enter consumption uses the semantic key for both Return locations.
        const nativeKeypadEnter = options.surface === 'native' && rule.code === 'Enter'
            && event.key === 'Enter' && event.code === 'NumpadEnter';
        const matches = event.code === rule.code || nativeKeypadEnter || (semanticKeyFallbacks.has(rule.code)
            && event.code.length === 0
            && event.key.toLowerCase() === String(rule.key ?? rule.code).toLowerCase());
        if (!matches) return 'key';
    } else if (event.key.toLowerCase() !== String(rule.key ?? '').toLowerCase()) {
        return 'key';
    }
    if (!platformMatches(rule, options)) return 'platform';
    if (options.context.isComposing || event.isComposing) return 'composing';
    if (event.repeat && options.allowRepeat !== true) return 'repeat';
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

type MouseModifierEvent = Readonly<{
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    button?: number;
    detail?: number;
    pointerType?: string;
    sourceCapabilities?: { firesTouchEvents?: boolean } | null;
}>;

export function isPrimaryModifierMouseEvent(
    event: unknown,
    platform: KeyboardPlatform,
    phase: 'click' | 'mousedown' = 'click',
): boolean {
    if (!event || typeof event !== 'object') return false;
    const mouse = event as MouseModifierEvent & { nativeEvent?: MouseModifierEvent };
    const native = mouse.nativeEvent;
    if (phase === 'click' && !((native?.detail ?? mouse.detail ?? 0) > 0)) return false;
    if ((native?.button ?? mouse.button ?? 0) !== 0) return false;
    const pointerType = native?.pointerType ?? mouse.pointerType;
    if (pointerType && pointerType !== 'mouse') return false;
    if ((native?.sourceCapabilities ?? mouse.sourceCapabilities)?.firesTouchEvents) return false;
    // react-native-web drops onPress for any click with Alt held, so a modified press that
    // waits for its click would never activate. Treat it as an ordinary press instead.
    if ((native?.altKey ?? mouse.altKey) === true) return false;
    const key = resolveModModifier(platform) === 'meta' ? 'metaKey' : 'ctrlKey';
    return (native?.[key] ?? mouse[key]) === true;
}
