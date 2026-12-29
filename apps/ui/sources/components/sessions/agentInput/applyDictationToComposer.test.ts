import { describe, expect, it, vi } from 'vitest';

import { applyDictationToComposer } from './applyDictationToComposer';

describe('applyDictationToComposer', () => {
    it.each([
        ['word', 0, 'hello word', 6],
        ['selectedword', 8, 'hello word', 6],
        [', word', 0, 'hello, word', 5],
    ])('preserves the suffix when dictating before %s', (text, end, expected, cursor) => {
        expect(applyDictationToComposer({
            input: null,
            state: { text, selection: { start: 0, end } },
            text: 'hello',
        })).toEqual({ text: expected, selection: { start: cursor, end: cursor } });
    });

    it.each([
        ['你好世界', 2, '呀', '你好呀世界', 3],
        ['text', 4, 'こんにちは', 'textこんにちは', 9],
        ['你好世界', 2, 'hello', '你好hello世界', 7],
    ])('keeps script joins unspaced when dictating into %s at %i', (text, start, dictated, expected, cursor) => {
        expect(applyDictationToComposer({
            input: null,
            state: { text, selection: { start, end: start } },
            text: dictated,
        })).toEqual({ text: expected, selection: { start: cursor, end: cursor } });
    });

    it('replaces only the live selection, collapses the cursor after dictation, and restores focus', () => {
        const input = {
            focus: vi.fn(),
            setTextAndSelection: vi.fn(),
        };

        const result = applyDictationToComposer({
            input,
            state: {
                text: 'before selected after',
                selection: { start: 7, end: 15 },
            },
            text: 'dictated',
        });

        expect(result).toEqual({
            text: 'before dictated after',
            selection: { start: 15, end: 15 },
        });
        expect(input.setTextAndSelection).toHaveBeenCalledWith(
            result.text,
            result.selection,
        );
        expect(input.focus).toHaveBeenCalledTimes(1);
    });
});
