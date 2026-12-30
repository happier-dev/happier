import { describe, expect, it } from 'vitest';

import { hearAnswers } from './hearAnswers';

const QUESTIONS = [['The breakfast mug', 'The tall vase'], ['Yes, for €24', 'Not yet'], ['Tuesday 7 April', 'Friday 10 April'], ['€186, like February', 'Only €100']];

describe('hearAnswers', () => {
    it.each([
        ['Tuesday and only €100', [null, null, 0, 1]],
        ['the vase, not yet and Tuesday', [1, 1, 0, null]],
        ['Mug, yes for 24, Friday the 10th', [0, 0, 1, null]],
        ['', [null, null, null, null]],
    ])('fills in what "%s" names and leaves the rest open', (words, answers) => {
        expect(hearAnswers(words, QUESTIONS)).toEqual(answers);
    });

    it('fills in nothing that could mean two choices or two questions', () => {
        expect(hearAnswers('the mug or the vase', QUESTIONS)[0]).toBeNull();
        expect(hearAnswers('in April', QUESTIONS)).toEqual([null, null, null, null]);
        expect(hearAnswers('yes', [['Yes', 'Later'], ['Yes', 'Never']])).toEqual([null, null]);
    });

    it('takes the longer of two choices when one says the other', () => {
        expect(hearAnswers('yes, with a note', [['Yes', 'Yes, with a note']])).toEqual([1]);
    });

    it('hears a language that writes without spaces, and accents typed or not', () => {
        expect(hearAnswers('背の高い花瓶でお願いします', [['マグカップ', '背の高い花瓶']])).toEqual([1]);
        expect(hearAnswers('cafe creme', [['Thé vert', 'Café crème']])).toEqual([1]);
    });
});
