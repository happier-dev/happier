import { describe, expect, it } from 'vitest';

import { readExperimentStart, writeExperimentStartInputs } from './experimentStartInputs';

const goal = { kind: 'measure', id: 'speed', name: 'Product page', mustStay: false, proof: 'self', measure: 'load', subject: 'product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1 } as const;
const paying = { kind: 'measure', id: 'paying', name: 'Paying with a card works', mustStay: true, proof: 'self', measure: 'failed payments', subject: 'checkout', unit: 'payments', comparator: 'eq', target: '0', precision: 0 } as const;
const proposed = {
    objective: 'Get the product page under 2 seconds', conditions: [goal, paying], measurement: './scripts/measure.sh', confirmation: '/checks/independent', mode: 'keep_trying',
    versions: [], goodEnough: goal, aimFor: '10 times as good as today', boldness: 'big_steps', repeats: 5, strikes: 4, maxTries: 12, maxElapsedMs: 28_800_000, note: 'Leave the checkout alone',
};

describe('the window and the inputs of the experiment', () => {
    it('gives a proposal back unchanged when nothing was changed', () => {
        const start = readExperimentStart(proposed)!;
        expect(writeExperimentStartInputs(start.subject, start.draft, proposed)).toEqual(proposed);
        expect(readExperimentStart({ ...proposed, aimFor: '2 times as good as today' })!.draft.aim).toBe('2');
    });

    it('changes what the person chose and keeps every check and setting the window does not show', () => {
        const start = readExperimentStart(proposed, { now: 3.4 })!;
        const inputs = writeExperimentStartInputs(start.subject, { ...start.draft, goodEnough: '1,5', aim: '10', maxTries: '20', hours: 3,
            mustStay: ['Paying with a card works', 'The page looks the same'] }, proposed);
        expect(inputs).toMatchObject({ objective: 'Get the product page under 1.5 seconds', goodEnough: { ...goal, target: '1.5' }, aimFor: '0.34 seconds', maxTries: 20, maxElapsedMs: 10_800_000,
            repeats: 5, strikes: 4, confirmation: '/checks/independent' });
        expect(inputs.conditions).toEqual([{ ...goal, target: '1.5' }, paying,
            { kind: 'qualitative', id: 'must-stay-1', name: 'The page looks the same', words: 'The page looks the same', mustStay: true, proof: 'independent' }]);
    });

    it('asks for the number that is good enough where a place only knows what it measured', () => {
        const start = readExperimentStart({ objective: 'How fast the product page opens', now: { value: 3.4, unit: 'seconds' } })!;
        expect(start.subject).toMatchObject({ heading: null, now: null, stated: '3.4 seconds' });
        expect(start.draft).toMatchObject({ objective: 'How fast the product page opens', unit: 'seconds', goodEnough: '', measurement: null });
    });

    it('drops a check only when the person took it away', () => {
        const start = readExperimentStart(proposed)!;
        expect(writeExperimentStartInputs(start.subject, { ...start.draft, mustStay: [] }, proposed).conditions).toEqual([goal]);
    });

    it('measures only the versions that were chosen, by the names they were given', () => {
        const compare = { ...proposed, mode: 'compare', versions: [{ revision: 'a'.repeat(40), name: 'Smaller pictures', invocations: [] }, { revision: 'b'.repeat(40) }, { revision: 'c'.repeat(40), name: 'Reviews later' }] };
        const start = readExperimentStart(compare)!;
        expect(start.subject.versions.map((version) => version.name)).toEqual(['Smaller pictures', 'bbbbbbb', 'Reviews later']);
        const inputs = writeExperimentStartInputs(start.subject, { ...start.draft, versions: ['a'.repeat(40), 'c'.repeat(40)] }, compare);
        expect(inputs.versions).toEqual([compare.versions[0], compare.versions[2]]);
    });
});
