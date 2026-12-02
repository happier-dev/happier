import { describe, expect, it } from 'vitest';

import { designJudgeView } from './designJudgeBoard.js';

const ref = (artifactId: string) => ({ serverId: 'home', artifactId, revision: { headerVersion: 1, bodyVersion: 2 } });
const done = (index: number, artifactId: string) => ({ index, status: 'completed' as const, results: { variant: { variant: ref(artifactId), frameIds: [`${artifactId}-frame`] } } });

describe('Judge board view', () => {
    it('orders variants by the judge, keeps its notes, and says which were not ranked or not drawn', () => {
        const view = designJudgeView({
            variants: [done(0, 'centered'), done(1, 'split'), { index: 2, status: 'failed', reason: 'The model stopped.' }, done(3, 'band')],
            critique: { status: 'completed', ranking: [
                { variant: ref('split'), observations: ['Plan comparison sits beside the promise'] },
                { variant: ref('centered'), observations: ['Calm, but the Team plan reads last'] },
            ], missing: [ref('band')] },
        });
        expect(view.judge).toBe('ranked');
        expect(view.entries.map((entry) => [entry.index, entry.rank, entry.status])).toEqual([
            [1, 1, 'ranked'], [0, 2, 'ranked'], [2, null, 'failed'], [3, null, 'unranked'],
        ]);
        expect(view.entries[0]?.notes).toEqual(['Plan comparison sits beside the promise']);
        expect(view.entries[2]?.reason).toBe('The model stopped.');
        expect(view.entries[0]?.frameId).toBe('split-frame');
    });

    it('a failed judge keeps the variants in their own order with the judge reason; no judge draws no board', () => {
        const failed = designJudgeView({ variants: [done(1, 'split'), done(0, 'centered')], critique: { status: 'failed', reason: 'Judge timed out.' } });
        expect(failed.judge).toBe('failed');
        expect(failed.judgeReason).toBe('Judge timed out.');
        expect(failed.entries.map((entry) => entry.index)).toEqual([0, 1]);
        expect(designJudgeView({ variants: [done(0, 'centered')] }).judge).toBe('none');
    });
});
