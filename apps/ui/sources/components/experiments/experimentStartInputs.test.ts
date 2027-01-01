import { describe, expect, it } from 'vitest';

import { describeExperimentEndsAt, describeExperimentLimits, describeExperimentRequest } from './experimentCopy';
import { listExperimentEnds, readExperimentEndsAt, readExperimentStartProblem } from './experimentStartDraft';
import { readExperimentMeasurement, readExperimentStart, writeExperimentStartInputs, readExperimentRunMovedFrom } from './experimentStartInputs';

const goal = { kind: 'measure', id: 'speed', name: 'Product page', mustStay: false, proof: 'self', measure: 'load', subject: 'product page', unit: 'seconds', comparator: 'lt', target: '2', precision: 1 } as const;
const paying = { kind: 'measure', id: 'paying', name: 'Paying with a card works', mustStay: true, proof: 'self', measure: 'failed payments', subject: 'checkout', unit: 'payments', comparator: 'eq', target: '0', precision: 0 } as const;
const proposed = {
    objective: 'Get the product page under 2 seconds', conditions: [goal, paying], measurement: './scripts/measure.sh', confirmation: '/checks/independent', mode: 'keep_trying',
    versions: [], goodEnough: goal, aimFor: '10 times as good as today', boldness: 'big_steps', repeats: 5, strikes: 4, maxTries: 12, maxElapsedMs: 28_800_000, note: 'Leave the checkout alone',
};

describe('the window and the inputs of the experiment', () => {
    it('requires both labels before offering a repair example for the measurement command', () => {
        expect(readExperimentMeasurement(proposed)).toMatchObject({
            command: proposed.measurement, asked: { measure: goal.measure, subject: goal.subject, unit: goal.unit },
        });
        const { measure: _measure, subject: _subject, ...criterion } = goal;
        const unnamed = { ...criterion, source: { kind: 'command', input: { command: proposed.measurement }, report: { kind: 'reading' } } };
        expect(readExperimentMeasurement({ ...proposed, goodEnough: unnamed, conditions: [unnamed] })).toBeNull();
    });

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

    it('asks between two tries where the person wants that, and keeps it when the start is opened again', () => {
        const start = readExperimentStart(proposed)!;
        const inputs = writeExperimentStartInputs(start.subject, { ...start.draft, afterRound: 'ask_me' }, proposed);
        expect(inputs).toMatchObject({ mode: 'keep_trying', afterRound: 'ask_me' });
        const again = readExperimentStart(inputs)!;
        expect(again.draft.afterRound).toBe('ask_me');
        expect(writeExperimentStartInputs(again.subject, { ...again.draft, afterRound: 'continue' }, inputs).afterRound).toBe('continue');
    });

    it('leaves visitor timing for Run admission while preserving the chosen answer', () => {
        const visitor = { ...proposed, answer: { kind: 'visitors', serverId: 'home', environmentId: 'site', key: 'signup' },
            roundDays: 2, readingAfterDays: 1, maxRounds: 3, endsAtMs: 1_800_000_000_000 };
        const now = 1_798_272_000_000;
        const start = readExperimentStart(visitor, undefined, now)!;
        const written = writeExperimentStartInputs(start.subject, start.draft, visitor, now + 1, 'crossing');
        expect(writeExperimentStartInputs(start.subject, start.draft, visitor).endsAtMs).toBe(visitor.endsAtMs);
        expect(written.answer).toEqual(visitor.answer);
        expect(written).not.toHaveProperty('endsAtMs');
        expect(written.visitorDurationMs).toBe(visitor.endsAtMs - now);
        expect(readExperimentStart(written, undefined, now + 2000)?.draft.visitors).toMatchObject({
            durationMs: visitor.endsAtMs - now, endsAtMs: visitor.endsAtMs + 2000,
        });
    });

    it('offers the full hours of the night and one of the next day, and starts with what is left until the chosen one', () => {
        const at = (day: number, hour: number, minute = 0) => new Date(2026, 4, day, hour, minute).getTime();
        const now = at(4, 22, 40);
        expect(listExperimentEnds(readExperimentEndsAt(8, now), now)).toEqual([at(5, 23), at(5, 7), at(5, 5), at(5, 3)]);
        // A length that was agreed on elsewhere keeps its own time among them.
        expect(listExperimentEnds(readExperimentEndsAt(2, now), now)).toEqual([at(5, 23), at(5, 7), at(5, 5), at(5, 3), at(5, 0, 40)]);
        // The clock alone would be nearly the time it is now.
        expect(describeExperimentEndsAt(at(5, 23), now)).toContain('5');
        expect(describeExperimentEndsAt(at(5, 23), at(5, 0))).toBe(describeExperimentEndsAt(at(5, 23), now));

        const start = readExperimentStart(proposed)!;
        const draft = { ...start.draft, endsAtMs: at(5, 5) };
        // The window stood open for twenty minutes: what counts is the press on Start.
        expect(writeExperimentStartInputs(start.subject, draft, proposed, at(4, 23)).maxElapsedMs).toBe(6 * 3_600_000);
        expect(writeExperimentStartInputs(start.subject, { ...draft, when: 'schedule' }, proposed, at(4, 23)).maxElapsedMs).toBe(proposed.maxElapsedMs);
        expect(readExperimentStartProblem(start.subject, draft, at(4, 23))).toBeNull();
        expect(readExperimentStartProblem(start.subject, draft, at(5, 5))).toBe('time_over');
        expect(describeExperimentRequest(start.subject, draft, at(4, 23))).toContain('6 hours');
        // Comparing and one change have no further tries that a time could end.
        for (const way of ['compare', 'try_one_change'] as const) {
            const single = { ...draft, way };
            expect(describeExperimentLimits(single, at(4, 23))).toBeNull();
            expect(readExperimentStartProblem(start.subject, single, at(5, 6))).not.toBe('time_over');
            expect(writeExperimentStartInputs(start.subject, single, proposed, at(5, 6)).maxElapsedMs).toBe(proposed.maxElapsedMs);
        }
    });

    it('goes on past a number that is good enough where the person wants that, and says so when it is opened again', () => {
        const start = readExperimentStart(proposed)!;
        expect(start.draft.whenEnough).toBe('stop');
        const inputs = writeExperimentStartInputs(start.subject, { ...start.draft, whenEnough: 'go_on' }, proposed);
        expect(inputs).toEqual({ ...proposed, goodEnough: null });
        const again = readExperimentStart(inputs)!;
        expect(again.draft).toMatchObject({ whenEnough: 'go_on', goodEnough: '2', comparator: 'lt', unit: 'seconds' });
        expect(writeExperimentStartInputs(again.subject, { ...again.draft, whenEnough: 'stop' }, inputs)).toEqual(proposed);
        // One change ends by itself, and a start that never said it keeps its number.
        expect(writeExperimentStartInputs(again.subject, { ...again.draft, way: 'try_one_change' }, inputs).goodEnough).toEqual(goal);
        const { goodEnough: _goodEnough, ...unsaid } = proposed;
        expect(readExperimentStart(unsaid)!.draft.whenEnough).toBe('stop');
        // An agent that works out the measurement first proposes the start; it has to hear of the choice.
        expect(describeExperimentRequest(start.subject, { ...start.draft, whenEnough: 'go_on' })).toContain('Go on towards the aim');
        expect(describeExperimentRequest(start.subject, { ...start.draft, afterRound: 'ask_me' })).toContain('Who picks: I choose');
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

    it('keeps the unit on numeric advice for the Agent and reopens the editable number', () => {
        const { subject, draft } = readExperimentStart(proposed)!;
        const edited = { ...draft, aim: 'own' as const, ownAim: '001.50' };
        expect(readExperimentStartProblem(subject, edited)).toBeNull();
        const saved = writeExperimentStartInputs(subject, edited, proposed);
        expect(saved.aimFor).toBe('001.50 seconds');
        expect(saved.goodEnough).toEqual(proposed.goodEnough);
        expect(readExperimentStart(saved)?.draft.ownAim).toBe('001.50');
    });

    it('preserves personal advice in words and refuses a number no further than good enough', () => {
        const { subject, draft } = readExperimentStart(proposed)!;
        const ownAim = '  Keep the main checkout under load  ';
        const own = { ...draft, aim: 'own' as const, ownAim };
        expect(readExperimentStartProblem(subject, own)).toBeNull();
        const saved = writeExperimentStartInputs(subject, own, proposed);
        expect(saved.aimFor).toBe(ownAim);
        expect(readExperimentStart(saved)?.draft.ownAim).toBe(ownAim);
        expect(readExperimentStartProblem(subject, { ...own, ownAim: '2' })).toBe('aim_not_further');
        expect(readExperimentStartProblem(subject, { ...own, ownAim: '003.50' })).toBe('aim_not_further');
    });

    it('reopens a deliberately selected baseline ahead of the other versions and preserves its evidence', () => {
        const first = { revision: 'a'.repeat(40), name: 'First', invocations: [] };
        const baseline = { revision: 'b'.repeat(40), name: 'Baseline', invocations: [{
            runId: 'earlier-run', invocationRecordId: 'earlier-sample', invocationAttempt: '1',
        }] };
        const compare = { ...proposed, mode: 'compare', versions: [first, baseline] };
        const { subject, draft } = readExperimentStart(compare)!;
        const saved = writeExperimentStartInputs(subject, { ...draft, baselineVersion: baseline.revision }, compare);
        expect(saved.versions).toEqual([baseline, first]);
        expect(readExperimentStart(saved)?.draft).toMatchObject({ baselineVersion: baseline.revision });
    });

});

describe('a round that goes on from another one', () => {
    const before = (context: object) => readExperimentRunMovedFrom({ previousRoundContext: { runId: 'run-1', ...context } });

    it('says that it moved only when the computer was replaced', () => {
        expect(before({ continuation: { revision: 'abc', replacementComputer: false } })).toBeNull();
        expect(before({ continuation: { revision: 'abc', replacementComputer: true } })).toBe('run-1');
        expect(before({})).toBeNull();
        expect(readExperimentRunMovedFrom({})).toBeNull();
    });

    it('still reads a round from before the choice was recorded', () => {
        expect(before({ replacement: { revision: 'abc' } })).toBe('run-1');
    });
});
