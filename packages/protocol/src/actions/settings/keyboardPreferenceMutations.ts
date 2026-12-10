import type { AccountSettings } from '../../account/settings/accountSettings.js';
type PersistedKeybindingRule = AccountSettings['keyboardShortcutOverridesV1'][string][number];
export type KeybindingRule = Readonly<Omit<PersistedKeybindingRule, 'platforms' | 'blockedSurfaces'> & {
    platforms?: readonly NonNullable<PersistedKeybindingRule['platforms']>[number][];
    blockedSurfaces?: readonly NonNullable<PersistedKeybindingRule['blockedSurfaces']>[number][];
}>;
export type ParsedKeybindingRule = KeybindingRule & Readonly<{ key?: string; code?: string; mod?: boolean; alt?: boolean; ctrl?: boolean; meta?: boolean; shift?: boolean }>;
type KeyboardPlatform = NonNullable<KeybindingRule['platforms']>[number];
type KeyboardSurface = NonNullable<KeybindingRule['blockedSurfaces']>[number];
type Mutable<T> = { -readonly [K in keyof T]: T[K] };

type KeyboardShortcutToggleDelta =
    Mutable<Pick<AccountSettings, 'keyboardShortcutDisabledCommandIdsV1'>>;

type KeyboardShortcutResetDelta =
    Mutable<Pick<AccountSettings, 'keyboardShortcutDisabledCommandIdsV1' | 'keyboardShortcutOverridesV1'>>;

type KeyboardShortcutSetDelta =
    Mutable<Pick<AccountSettings, 'keyboardShortcutDisabledCommandIdsV1' | 'keyboardShortcutOverridesV1'>>;

const codeByDisplayKey: Readonly<Record<string, string | undefined>> = Object.assign(Object.create(null), {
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
    '.': 'Period',
    '-': 'Minus',
    '[': 'BracketLeft',
    ']': 'BracketRight',
    Slash: 'Slash',
    '/': 'Slash',
    '?': 'Slash',
    '`': 'Backquote',
    '\\': 'Backslash',
    '=': 'Equal',
    NumpadAdd: 'NumpadAdd',
    NumpadSubtract: 'NumpadSubtract',
});

const UNICODE_WHITESPACE_RE = /\s/;

function isAsciiWhitespace(cc: number): boolean {
    return cc === 32 || (cc >= 9 && cc <= 13);
}

function hasWhitespaceFast(token: string): boolean {
    for (let i = 0; i < token.length; i += 1) {
        const cc = token.charCodeAt(i);
        if (cc <= 32) {
            if (isAsciiWhitespace(cc)) return true;
        } else if (cc >= 128) {
            return UNICODE_WHITESPACE_RE.test(token);
        }
    }
    return false;
}

function codeForToken(token: string): string | undefined {
    if (token.length === 1) {
        const cc = token.charCodeAt(0);
        if (cc >= 65 && cc <= 90) return `Key${token}`;
        if (cc >= 48 && cc <= 57) return `Digit${token}`;
    }
    return codeByDisplayKey[token];
}

export function parseKeybindingRule(bindingOrRule: string | KeybindingRule): ParsedKeybindingRule {
    const isString = typeof bindingOrRule === 'string';
    const binding = isString ? bindingOrRule : bindingOrRule.binding;
    const parsed: {
        binding: string;
        platforms?: readonly KeyboardPlatform[];
        blockedSurfaces?: readonly KeyboardSurface[];
        allowInEditable?: boolean;
        key?: string;
        code?: string;
        mod?: boolean;
        alt?: boolean;
        ctrl?: boolean;
        meta?: boolean;
        shift?: boolean;
    } = isString ? { binding } : { ...bindingOrRule, binding };

    const len = binding.length;
    let cursor = 0;
    while (cursor < len) {
        let sep = binding.indexOf('+', cursor);
        if (sep === -1) sep = len;
        let start = cursor;
        let end = sep;
        while (start < end && isAsciiWhitespace(binding.charCodeAt(start))) start += 1;
        while (end > start && isAsciiWhitespace(binding.charCodeAt(end - 1))) end -= 1;
        cursor = sep + 1;
        if (start >= end) continue;
        let part = start === 0 && end === len ? binding : binding.slice(start, end);
        if (part.charCodeAt(0) >= 128 || part.charCodeAt(part.length - 1) >= 128) {
            part = part.trim();
            if (part.length === 0) continue;
        }
        const lower = part.toLowerCase();
        if (lower === 'mod' || lower === 'cmdorctrl') parsed.mod = true;
        else if (lower === 'ctrl' || lower === 'control') parsed.ctrl = true;
        else if (lower === 'cmd' || lower === 'command' || lower === 'meta') parsed.meta = true;
        else if (lower === 'shift') parsed.shift = true;
        else if (lower === 'alt' || lower === 'option') parsed.alt = true;
        else {
            // Only one stroke is supported. Never reinterpret a sequence as its last key.
            if (parsed.key || hasWhitespaceFast(part) || (part.length > 1 && part.indexOf(',') !== -1)) {
                return isString ? { binding } : { ...bindingOrRule };
            }
            if (part.length === 1) {
                parsed.key = lower;
                parsed.code = codeForToken(part.toUpperCase());
            } else {
                parsed.key = part;
                parsed.code = codeForToken(part);
            }
        }
    }

    return parsed;
}

function clonePersistedKeybindingRule(binding: KeybindingRule): AccountSettings['keyboardShortcutOverridesV1'][string][number] {
    return {
        binding: binding.binding,
        ...(binding.platforms ? { platforms: [...binding.platforms] } : {}),
        ...(binding.blockedSurfaces ? { blockedSurfaces: [...binding.blockedSurfaces] } : {}),
        ...(binding.webHost != null ? { webHost: binding.webHost } : {}),
        ...(binding.targetMode != null ? { targetMode: binding.targetMode } : {}),
        ...(binding.allowInEditable != null ? { allowInEditable: binding.allowInEditable } : {}),
        ...(binding.nativeConsumable != null ? { nativeConsumable: binding.nativeConsumable } : {}),
        ...(binding.conflictScope != null ? { conflictScope: binding.conflictScope } : {}),
    };
}

export function buildKeyboardShortcutToggleDelta(
    disabledCommandIds: readonly string[],
    commandId: string,
    disabled: boolean,
): KeyboardShortcutToggleDelta {
    const next = new Set(disabledCommandIds);
    if (disabled) {
        next.add(commandId);
    } else {
        next.delete(commandId);
    }
    const delta: KeyboardShortcutToggleDelta = {
        keyboardShortcutDisabledCommandIdsV1: Array.from(next),
    };
    return delta;
}

export function buildKeyboardShortcutResetDelta(params: Readonly<{
    disabledCommandIds: readonly string[];
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    commandId: string;
}>): KeyboardShortcutResetDelta {
    const nextOverrides = { ...params.overrides };
    delete nextOverrides[params.commandId];
    const keyboardShortcutOverridesV1 = Object.fromEntries(
        Object.entries(nextOverrides).map(([commandId, bindings]) => [
            commandId,
            bindings.map(clonePersistedKeybindingRule),
        ]),
    ) satisfies AccountSettings['keyboardShortcutOverridesV1'];
    return {
        ...buildKeyboardShortcutToggleDelta(params.disabledCommandIds, params.commandId, false),
        keyboardShortcutOverridesV1,
    };
}

export function buildKeyboardShortcutSetDelta(params: Readonly<{
    disabledCommandIds: readonly string[];
    overrides: Readonly<Record<string, readonly KeybindingRule[]>>;
    commandId: string;
} & ({ binding: string; bindings?: never } | { binding?: never; bindings: readonly KeybindingRule[] })>): KeyboardShortcutSetDelta | null {
    const bindings = (params.bindings !== undefined ? params.bindings : [{ binding: params.binding }]).map((rule) => ({ ...rule, binding: rule.binding.trim() }));
    if (bindings.length === 0 || bindings.some((rule) => {
        const parsed = parseKeybindingRule(rule);
        return !parsed.key && !parsed.code;
    })) return null;

    const keyboardShortcutOverridesV1 = Object.fromEntries([
        ...Object.entries(params.overrides).map(([commandId, bindings]) => [
            commandId,
            bindings.map(clonePersistedKeybindingRule),
        ] as const),
        [params.commandId, bindings.map(clonePersistedKeybindingRule)],
    ]) satisfies AccountSettings['keyboardShortcutOverridesV1'];


    return {
        ...buildKeyboardShortcutToggleDelta(params.disabledCommandIds, params.commandId, false),
        keyboardShortcutOverridesV1,
    };
}
