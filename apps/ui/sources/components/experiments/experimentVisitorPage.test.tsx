import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { EXPERIMENT_VISITOR_STATES } from '@/components/dev/experiments/ExperimentVisitorsSpecimen';
import { renderScreen } from '@/dev/testkit';

import { readExperimentStartProblem } from './experimentStartDraft';
import { readExperimentStart, writeExperimentStartInputs } from './experimentStartInputs';
import { EXPERIMENT_VISITOR_WORDS } from './experimentCopy';
import { layoutExperimentPath } from './experimentPathLayout';
import { readExperimentVisitorView } from './experimentVisitorRun';
import type { ExperimentView } from './experimentView';

const NOW = Date.UTC(2026, 2, 23, 9);
const DAY = 86_400_000;
const goal = { kind: 'measure', id: 'signup', name: 'Sign-ups', mustStay: false, proof: 'self', measure: 'sign-ups', subject: 'start page', unit: 'of 100', comparator: 'gte', target: '10', precision: 0 } as const;
const proposed = { objective: 'Get at least 10 of 100 visitors to sign up', conditions: [goal], goodEnough: goal, mode: 'keep_trying', versions: [], maxTries: 12, maxElapsedMs: 28_800_000 };
const answer = { kind: 'visitors', serverId: 'home', environmentId: 'shop', key: 'headline', ruleId: 'everybody' };
const chosen = { ...proposed, answer, winner: 'results', nextRound: 'continue', maxRounds: 3, roundDays: 14, readingAfterDays: 2, endsAtMs: NOW + 60 * DAY, shares: [60, 20, 20] };

const BARE: ExperimentView = {
    title: 'More sign-ups', measure: { lowerIsBetter: false, target: 10, targetIncluded: true, aim: null, format: String, formatBare: String, formatSpelled: String, formatChange: () => '', formatTarget: String },
    before: { value: 3, readings: [] }, tries: [], current: null, bestId: null, maxTries: null, reached: false, paused: false, end: null, confirmed: null,
};

describe('an experiment whose visitors decide, from its window to its page', () => {
    it('gives back every choice, and the site it is for, when nothing was changed', () => {
        const start = readExperimentStart(chosen, undefined, NOW)!;
        expect(start.draft).toMatchObject({ answerFrom: 'visitors', visitors: { winner: 'results', next: 'continue', maxRounds: '3', roundDays: 14, laterDays: 2, endsAtMs: NOW + 60 * DAY, shares: [60, 20, 20] } });
        expect(readExperimentStartProblem(start.subject, start.draft, NOW)).toBeNull();
        expect(writeExperimentStartInputs(start.subject, start.draft, chosen)).toMatchObject(chosen);
    });

    it('counts as many rounds from today when the day of an earlier start is over', () => {
        const start = readExperimentStart({ ...chosen, endsAtMs: NOW - DAY }, undefined, NOW)!;
        expect(start.draft.visitors?.endsAtMs).toBe(NOW + 3 * 16 * DAY);
        expect(readExperimentStartProblem(start.subject, start.draft, NOW)).toBeNull();
    });

    it('sends nothing about visitors once a measurement decides, and never offers visitors without a site', () => {
        const start = readExperimentStart(chosen, undefined, NOW)!;
        const inputs = writeExperimentStartInputs(start.subject, { ...start.draft, answerFrom: 'measurement', measurement: './measure.sh' }, chosen);
        for (const key of ['answer', 'winner', 'nextRound', 'maxRounds', 'roundDays', 'readingAfterDays', 'endsAtMs', 'shares']) expect(inputs, key).not.toHaveProperty(key);
        expect(readExperimentStart(proposed, undefined, NOW)!.subject.visitors).toBeUndefined();
    });

    it('does not start where nobody can see a version', () => {
        const start = readExperimentStart(chosen, undefined, NOW)!;
        expect(readExperimentStartProblem({ ...start.subject, visitors: { away: 'test_running' } }, start.draft, NOW)).toBe('visitors_unplanned');
    });

    it('asks its question on the page, and says nothing where the Run does not say what happens now', async () => {
        const { ExperimentNow } = await import('./ExperimentNow');
        const view: ExperimentView = {
            title: 'More sign-ups', measure: { lowerIsBetter: false, target: 10, targetIncluded: true, aim: null, format: String, formatBare: String, formatSpelled: String, formatChange: () => '', formatTarget: String },
            before: { value: 3, readings: [] }, tries: [], current: { id: 'round:1:a', order: 1, name: 'Calm', baseId: null, stage: 'measuring', readings: [], readingsDone: 0, readingsTotal: 0 },
            bestId: null, maxTries: null, reached: false, paused: false, end: null, confirmed: null, visitors: { now: null, rounds: [], pictures: {} },
        };
        expect((await renderScreen(<ExperimentNow view={view} />)).getTextContent()).toBe('');
        const answers: string[] = [];
        const asked = await renderScreen(<ExperimentNow view={{ ...view, visitors: { now: EXPERIMENT_VISITOR_STATES.question!, rounds: [], pictures: {} } }} visitorQuestion={{ onAnswer: (value) => answers.push(value), answering: null, problem: null }} />);
        await asked.pressByTestIdAsync('experiment-visitor-keep_and_show');
        expect(answers).toEqual(['keep_and_show']);
    });

    it('says on the page that a small difference can be chance, and which limit nobody can vouch for', async () => {
        const { ExperimentTryDetails } = await import('./ExperimentTryDetails');
        const view = readExperimentVisitorView(BARE, { versions: ['now', 'a'].map((id) => ({ id, name: id, value: { kind: 'text', text: id } })), rounds: [{ round: 1, bestVersionId: 'now', shown: ['a'],
            results: [{ versionId: 'a', outcome: 'too_close', value: 4, baseValue: 3, assigned: 1851, limits: [{ id: 'e', name: 'No more errors', judgment: 'uncertain' }] }] }] }, EXPERIMENT_VISITOR_WORDS);
        const text = (await renderScreen(<ExperimentTryDetails view={view} openId={view.tries[0]!.id} />)).getTextContent();
        for (const words of ['Too close to call', 'A little better, but that can be chance.', 'No more errors', 'can’t be ruled out']) expect(text).toContain(words);
        expect(text).not.toContain('Not checked');
    });

    it('stands the picture of what visitors saw on its step, and only where the Run has one', async () => {
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const view = readExperimentVisitorView(BARE, { versions: ['now', 'a', 'b', 'c'].map((id) => ({ id, name: id, value: { kind: 'text', text: id }, ...(id === 'b' ? {} : { picture: { uri: `${id}.png` } }) })),
            rounds: [{ round: 1, bestVersionId: 'now', shown: ['a', 'b'], results: [{ versionId: 'a', outcome: 'kept', value: 5, baseValue: 3 }, { versionId: 'b', outcome: 'worse', value: 2, baseValue: 3 }] }],
            question: { asks: ['next_round'], nextVersionIds: ['c'], answerUntilMs: NOW + DAY } }, EXPERIMENT_VISITOR_WORDS);
        const screen = await renderScreen(<ExperimentLadder view={view} onOpen={() => {}} />);
        expect([...new Set(screen.findAll((node) => typeof node.props.version?.picture?.uri === 'string').map((node) => node.props.version.picture.uri))]).toEqual(['c.png', 'a.png', 'now.png']);
    });

    it('keeps the line of good enough in the picture while the rounds are still well below it', () => {
        const view = readExperimentVisitorView(BARE, { versions: ['now', 'a', 'b'].map((id) => ({ id, name: id, value: { kind: 'text', text: id } })), rounds: [{ round: 1, bestVersionId: 'now', shown: ['a', 'b'],
            results: [{ versionId: 'a', outcome: 'kept', value: 5, baseValue: 3 }, { versionId: 'b', outcome: 'too_close', value: 4, baseValue: 3 }] }] }, EXPERIMENT_VISITOR_WORDS);
        const layout = layoutExperimentPath(view, { width: 900, height: 500, topRoom: 84 })!;
        expect(layout.targetY).not.toBeNull();
        expect(layout.steps.at(-1)!.y).toBeGreaterThan(layout.targetY!);
    });
});
