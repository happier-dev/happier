import * as React from 'react';
import type { StoreApi } from 'zustand/vanilla';

import type { KeyboardCommandId } from './types';

export type KeyboardShortcutLabels = Partial<Record<KeyboardCommandId, string>>;

export const NO_KEYBOARD_SHORTCUT_LABELS: KeyboardShortcutLabels = {};

type KeyboardShortcutLabelsSource = Pick<StoreApi<KeyboardShortcutLabels>, 'subscribe' | 'getState'>;
/** The provider's existing label store; each control selects its own binding. */
export const KeyboardShortcutLabelsContext = React.createContext<KeyboardShortcutLabelsSource | null>(null);
const subscribeNoLabels = () => () => {};
const readNoLabels = () => NO_KEYBOARD_SHORTCUT_LABELS;

/** Menu builders that display several bindings consume the complete projection. */
export function useKeyboardShortcutLabels(): KeyboardShortcutLabels {
    const source = React.use(KeyboardShortcutLabelsContext);
    return React.useSyncExternalStore(source?.subscribe ?? subscribeNoLabels,
        source?.getState ?? readNoLabels, source?.getState ?? readNoLabels);
}

/**
 * The key combination that runs a command here, as the person has bound it (for a tooltip beside
 * the control that does the same thing), or undefined when nothing runs it.
 */
export function useKeyboardShortcutLabel(commandId: KeyboardCommandId | undefined): string | undefined {
    const source = commandId === undefined ? null : React.use(KeyboardShortcutLabelsContext);
    const read = React.useCallback(() => commandId === undefined ? undefined : source?.getState()[commandId], [source, commandId]);
    return React.useSyncExternalStore(source?.subscribe ?? subscribeNoLabels, read, read);
}

type KeyboardShortcutHintsShownSource = Readonly<{ subscribe: (listener: () => void) => () => void; getState: () => boolean }>;

/** Provided by `KeyboardShortcutProvider`: whether the primary modifier is held alone, showing every control's key. */
export const KeyboardShortcutHintsShownContext = React.createContext<KeyboardShortcutHintsShownSource | null>(null);

const subscribeNoHints = () => () => {};
const readHintsHidden = () => false;

/**
 * Whether held-modifier key hints are showing. Only the hint beside a control with a command
 * subscribes, so showing and hiding re-renders those hints and nothing else.
 */
export function useKeyboardShortcutHintsShown(): boolean {
    const source = React.use(KeyboardShortcutHintsShownContext);
    return React.useSyncExternalStore(source?.subscribe ?? subscribeNoHints,
        source?.getState ?? readHintsHidden, source?.getState ?? readHintsHidden);
}

/** Mac modifier glyphs, written without separators ("⇧⌘2"). */
const MODIFIER_GLYPHS = new Set(['⌃', '⌥', '⇧', '⌘']);

/**
 * "Ctrl+Shift+Enter" → ["Ctrl", "Shift", "Enter"]; "Cmd+Shift+Enter" and "⇧⌘↵" → ["⇧", "⌘", …]: one keycap per key.
 * A literal "+" key stays one keycap.
 */
export function splitKeybindingLabel(label: string): readonly string[] {
    const parts = label.split('+');
    const keys: string[] = [];
    for (let index = 0; index < parts.length; index += 1) {
        const part = parts[index];
        if (part === '') {
            if (index === parts.length - 1 && keys.length > 0) keys.push('+');
            continue;
        }
        let rest = part;
        while (rest.length > 1 && MODIFIER_GLYPHS.has(rest[0])) {
            keys.push(rest[0]);
            rest = rest.slice(1);
        }
        keys.push(rest);
    }
    return keys.length > 0 ? macModifierGlyphs(keys) : [label];
}

/** A Mac combination, written in words ("Cmd+Shift+Enter"), as the Mac keyboard prints it: ⇧ ⌘ Enter. */
const MAC_MODIFIER_WORDS: Readonly<Record<string, string>> = { Ctrl: '⌃', Option: '⌥', Shift: '⇧', Cmd: '⌘' };
const MAC_MODIFIER_ORDER = ['⌃', '⌥', '⇧', '⌘'];

function macModifierGlyphs(keys: string[]): string[] {
    // Only a Mac label names Cmd or Option, so their presence is the platform; elsewhere the words stay.
    if (!keys.includes('Cmd') && !keys.includes('Option')) return keys;
    const modifiers = keys.filter((key) => key in MAC_MODIFIER_WORDS).map((key) => MAC_MODIFIER_WORDS[key]!);
    modifiers.sort((left, right) => MAC_MODIFIER_ORDER.indexOf(left) - MAC_MODIFIER_ORDER.indexOf(right));
    return [...modifiers, ...keys.filter((key) => !(key in MAC_MODIFIER_WORDS))];
}

/**
 * A combination on one line, as a menu prints it: Mac glyphs run together ("⇧⌘P"), words keep their
 * plus ("Ctrl+Shift+P"). The same keys as the keycaps, for a hint too small for a keycap each.
 */
export function formatKeybindingInline(label: string): string {
    const keys = splitKeybindingLabel(label);
    return keys.map(formatKeycapLabel).join(keys.some(key => MODIFIER_GLYPHS.has(key)) ? '' : '+');
}

/** Keys every keyboard prints as a glyph, on any platform; Alt stays a word off the Mac, as Primer's condensed hints draw it. */
const CONDENSED_MODIFIER_GLYPHS: Readonly<Record<string, string>> = { Ctrl: '⌃', Shift: '⇧' };
const THIN_SPACE = '\u2009';

/**
 * A combination in the fewest characters, for a badge drawn on the control itself while the modifier is held:
 * "⌥⇧⌘1" on a Mac, "⌃ Alt ⇧1" elsewhere. Glyphs run together; a key written as a word stands apart by a thin space.
 * Menus, tooltips and settings keep the full form (`formatKeybindingInline`, the keycaps).
 */
export function formatKeybindingCondensed(label: string): string {
    const keys = splitKeybindingLabel(label).map(key => formatKeycapLabel(CONDENSED_MODIFIER_GLYPHS[key] ?? key));
    return keys.reduce((text, key, index) => {
        if (index === 0) return key;
        const apart = key.length > 1 || keys[index - 1]!.length > 1;
        return text + (apart ? THIN_SPACE : '') + key;
    }, '');
}

const KEYCAP_GLYPHS: Readonly<Record<string, string>> = {
    ArrowUp: '↑',
    ArrowDown: '↓',
    ArrowLeft: '←',
    ArrowRight: '→',
    Enter: '↵',
    Escape: 'Esc',
};

/** One keycap's face for a quiet hint row: arrows and Return as their glyphs ("ArrowDown" → "↓"). */
export function formatKeycapLabel(key: string): string {
    return KEYCAP_GLYPHS[key] ?? key;
}
