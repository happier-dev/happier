import { expect, it } from 'vitest';

import type { WorkPiece } from '@/components/sessions/work/workPieces';

import { describeHandOverSummary, type HandOverFacts } from './handOverFacts';

const piece = (title: string) => ({ title }) as WorkPiece;
const facts = (parts: Partial<HandOverFacts>): HandOverFacts => ({ helpers: [], goal: null, back: [], todo: [], paused: [], asking: [], question: null, ...parts });
const summary = (parts: Partial<HandOverFacts>) => describeHandOverSummary({ facts: facts(parts), title: 'Summer window', names: 'Awnings' }).split('\n').slice(1);

it('counts what is done only once something came back', () => {
    expect(summary({ todo: [piece('Awnings')] })).toEqual(['Still to do: Awnings.']);
    expect(summary({ back: [piece('Flower boxes')], todo: [piece('Awnings')] })).toEqual(['Done: 1 of 2 pieces.', 'Still to do: Awnings.']);
});
