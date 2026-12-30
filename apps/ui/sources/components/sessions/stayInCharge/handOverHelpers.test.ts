import { describe, expect, it, vi } from 'vitest';

import { describeHelperPiles, readHelperHandOver } from './handOverHelpers';

const helpers = ['page', 'checkout', 'email', 'tests'].map(key => ({ key, title: key }));
const nobody: ReadonlySet<string> = new Set();

describe('helpers in a hand over', () => {
    it('tells a refused helper from one whose answer was lost and from one that waits for an approval', () => {
        expect(readHelperHandOver({ ok: true, result: { ok: true, managerSessionId: 'next' } }).state).toBe('over');
        expect(readHelperHandOver({ ok: false, errorCode: 'manager_cas_conflict', error: 'x' }).state).toBe('failed');
        expect(readHelperHandOver({ ok: false, errorCode: 'action_outcome_unknown', error: 'x' }).state).toBe('maybe');
    });

    it('keeps the one that failed on this side with its own retry, and leaves who was taken out alone', () => {
        const onTryAgain = vi.fn();
        const piles = describeHelperPiles({ helpers, stays: new Set(['tests']), onTryAgain, moves: new Map([
            ['page', { state: 'over' }], ['checkout', { state: 'over' }], ['email', { state: 'failed', reason: 'changed' }],
        ]) });
        expect(piles.map(pile => [pile.state, pile.helpers?.map(helper => helper.key)])).toEqual([
            ['here', ['tests']], ['failed', ['email']], ['over', ['page', 'checkout']],
        ]);
        piles[1]!.onTryAgain?.();
        expect(onTryAgain).toHaveBeenCalledWith(['email']);
    });

    it('is one pile before the press', () => {
        expect(describeHelperPiles({ helpers, stays: nobody, moves: new Map(), onTryAgain: vi.fn() })).toHaveLength(1);
    });
});
