import { describe, expect, it } from 'vitest';

import { formatKeybindingCondensed, splitKeybindingLabel } from './shortcutLabels';

describe('splitKeybindingLabel', () => {
    it('splits a written combination into one keycap per key', () => {
        expect(splitKeybindingLabel('Ctrl+Shift+Enter')).toEqual(['Ctrl', 'Shift', 'Enter']);
    });

    it('draws a Mac combination\'s modifiers as their glyphs, as the keyboard prints them', () => {
        expect(splitKeybindingLabel('Cmd+Enter')).toEqual(['⌘', 'Enter']);
        expect(splitKeybindingLabel('Cmd+Shift+Enter')).toEqual(['⇧', '⌘', 'Enter']);
        expect(splitKeybindingLabel('Ctrl+Option+K')).toEqual(['⌃', '⌥', 'K']);
    });

    it('keeps a literal plus key as one keycap', () => {
        expect(splitKeybindingLabel('Ctrl++')).toEqual(['Ctrl', '+']);
    });

    it('splits a Mac glyph combination into one keycap per modifier and key', () => {
        expect(splitKeybindingLabel('⇧⌘2')).toEqual(['⇧', '⌘', '2']);
        expect(splitKeybindingLabel('⌃⌥⇧⌘K')).toEqual(['⌃', '⌥', '⇧', '⌘', 'K']);
    });

    it('keeps a lone modifier glyph as its own keycap', () => {
        expect(splitKeybindingLabel('⌘')).toEqual(['⌘']);
    });
});

describe('formatKeybindingCondensed', () => {
    it('writes a Mac chord as the menu glyphs, run together', () => {
        expect(formatKeybindingCondensed('Cmd+Option+Shift+1')).toBe('⌥⇧⌘1');
        expect(formatKeybindingCondensed('Cmd+Shift+Enter')).toBe('⇧⌘↵');
    });

    it('draws Ctrl and Shift as their key glyphs elsewhere, keeping Alt as a word set apart', () => {
        expect(formatKeybindingCondensed('Ctrl+Alt+Shift+1')).toBe('⌃\u2009Alt\u2009⇧1');
        expect(formatKeybindingCondensed('Ctrl+K')).toBe('⌃K');
        expect(formatKeybindingCondensed('Alt+B')).toBe('Alt\u2009B');
        expect(formatKeybindingCondensed('Ctrl+Alt+ArrowLeft')).toBe('⌃\u2009Alt\u2009←');
    });

    it('sets a named key apart from the glyphs before it', () => {
        expect(formatKeybindingCondensed('Ctrl+Shift+Escape')).toBe('⌃⇧\u2009Esc');
    });
});
