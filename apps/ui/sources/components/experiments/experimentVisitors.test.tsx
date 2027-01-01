import * as React from 'react';
import { describe, expect, it } from 'vitest';

import { renderScreen } from '@/dev/testkit';

import type { ExperimentVisitorRecord } from '@/sync/domains/workflows/experimentVisitorRecord';

import { countExperimentRounds, initialExperimentVisitorDraft, listExperimentEnds, readExperimentVisitorProblem } from './experimentVisitorDraft';
import { readExperimentVisitorView } from './experimentVisitorRun';
import type { ExperimentView } from './experimentView';

const NOW = Date.UTC(2026, 2, 23, 9);
const DAY = 86_400_000;

const VIEW: ExperimentView = {
    title: 'More visitors sign up', measure: { lowerIsBetter: false, target: 10, targetIncluded: true, aim: null, format: (value) => `${value} of 100`, formatBare: String, formatSpelled: (value) => `${value} of 100`, formatChange: () => '', formatTarget: String },
    before: { value: null, readings: [] }, tries: [], current: null, bestId: null, maxTries: null, reached: false, paused: false, end: null, confirmed: null,
};
const words = { outcome: (outcome: string) => outcome, short: (kind: string) => kind, said: (kind: string) => kind, few: () => 'few', before: () => 'Before', limitOpen: 'open', refused: (code: string) => code, numbers: (numbers: { value: string; before: string; visitors: string }) => `${numbers.value} instead of ${numbers.before}, ${numbers.visitors} visitors` };
const version = (id: string) => ({ id, name: `Version ${id}`, value: { kind: 'text' as const, text: id } });
const read = (record: Partial<ExperimentVisitorRecord>, view = VIEW) => readExperimentVisitorView(view, { versions: ['today', 'a', 'b', 'c', 'd'].map(version), rounds: [], ...record }, words);
const FIRST = { round: 1, bestVersionId: 'today', shown: ['a', 'b'], shares: [50, 25, 25], results: [
    { versionId: 'a', outcome: 'kept' as const, value: 10, baseValue: 3, assigned: 1851, baseAssigned: 3702 }, { versionId: 'b', outcome: 'too_few' as const },
] };

describe('an experiment whose visitors decide', () => {
    it('counts only the rounds that are over by the end', () => {
        const draft = initialExperimentVisitorDraft(NOW);
        expect(countExperimentRounds({ ...draft, laterDays: 7, endsAtMs: NOW + 27 * DAY }, NOW)).toBe(1);
        expect(readExperimentVisitorProblem(draft, NOW)).toBeNull();
        expect(readExperimentVisitorProblem({ ...draft, endsAtMs: NOW + 6 * DAY }, NOW)).toBe('end_too_early');
        expect(readExperimentVisitorProblem({ ...draft, maxRounds: '1.5' }, NOW)).toBe('rounds_missing');
    });

    it('still offers the end that was chosen before', () => {
        const endsAtMs = NOW + 45 * DAY;
        expect(listExperimentEnds({ ...initialExperimentVisitorDraft(NOW), endsAtMs }, NOW)).toContain(endsAtMs);
    });

    it('keeps the number of rounds when a round gets longer', async () => {
        const { ExperimentVisitorOptions } = await import('./ExperimentVisitorFields');
        const changes: object[] = [];
        const screen = await renderScreen(<ExperimentVisitorOptions draft={initialExperimentVisitorDraft(NOW)} nowMs={NOW} place="Shop" onChange={(patch) => changes.push(patch)} />);
        const length = screen.findAll((node) => node.props.testID === 'experiment-start-length' && typeof node.props.onSelect === 'function')[0]!;
        length.props.onSelect('14');
        expect(changes).toEqual([{ roundDays: 14, endsAtMs: NOW + 8 * 14 * DAY, durationMs: 8 * 14 * DAY }]);
    });

    it('hands over one answer for the winner and the next versions, and takes no second one', async () => {
        const { ExperimentVisitorsSpecimen } = await import('@/components/dev/experiments/ExperimentVisitorsSpecimen');
        const screen = await renderScreen(<ExperimentVisitorsSpecimen part="question" />);
        expect(screen.getTextContent()).toContain('1,851 visitors');
        await screen.pressByTestIdAsync('experiment-visitor-keep_and_show');
        for (const id of ['leave_out', 'keep']) expect(screen.findByTestId(`experiment-visitor-${id}`)?.props.disabled, id).toBe(true);
    });

    it('says that everybody is back only once that is confirmed', async () => {
        const { ExperimentVisitorsSpecimen } = await import('@/components/dev/experiments/ExperimentVisitorsSpecimen');
        const text = async (part: string) => (await renderScreen(<ExperimentVisitorsSpecimen part={part} />)).getTextContent();
        const back = 'Everybody sees today’s version again';
        expect(await text('stopping')).not.toContain(back);
        expect(await text('unconfirmed')).not.toContain(back);
        expect(await text('back')).toContain(back);
    });

    it.each([
        ['deployment_unavailable', 'Your Home can’t be reached right now.'],
        ['deployment_access_denied', 'You can’t change what visitors get in Shop, live.'],
        ['something_new', 'That didn’t work.'],
    ])('says why a Stop was not confirmed, as the page of the site does (%s)', async (code, words) => {
        const { ExperimentVisitorsNow } = await import('./ExperimentVisitorsNow');
        const { now } = read({ rounds: [FIRST], restore: { state: 'unconfirmed', place: 'Shop, live', code } }).visitors!;
        let again = 0;
        const screen = await renderScreen(<ExperimentVisitorsNow now={now!} onTryAgain={() => { again += 1; }} onLook={() => {}} />);
        expect(screen.getTextContent()).toContain('Shop, live didn’t confirm that everybody sees today’s version again.');
        expect(screen.getTextContent()).toContain(words);
        await screen.pressByTestIdAsync('experiment-visitor-try-again');
        expect(again).toBe(1);
        expect(screen.findByTestId('experiment-visitor-look')).toBeTruthy();
    });

    it('shows only what the Run says about a round', () => {
        const bare = read({ stage: 'visitors', rounds: [{ round: 1, shown: ['a', 'gone'] }] });
        // Without the days nobody is told a date, and without a share nobody is told a number.
        expect(bare.visitors?.now).toBeNull();
        expect(bare.visitors?.rounds[0]).toMatchObject({ best: null, shown: [{ id: 'a', name: 'Version a' }] });
        expect(bare.visitors?.rounds[0]!.shown[0]).not.toHaveProperty('percent');
        expect(bare.visitors?.rounds[0]!.shown[0]).not.toHaveProperty('reading');
        expect(bare).toMatchObject({ bestId: null, tries: [], current: { name: 'Version a', order: 1, stage: 'measuring' } });

        const waiting = read({ stage: 'visitors', rounds: [{ round: 1, shown: ['a'], enrollmentStartsAtMs: NOW, newVisitorsUntilMs: NOW + 5 * DAY, resultOnMs: NOW + 7 * DAY }] });
        expect(waiting.visitors?.now).toEqual({ kind: 'waiting', startedAtMs: NOW, newVisitorsUntilMs: NOW + 5 * DAY, resultOnMs: NOW + 7 * DAY });
    });

    it('says a better version did better, and leaves it to the person, until it was decided', () => {
        const results = [{ versionId: 'a', value: 10, baseValue: 3, assigned: 1851, limits: [{ id: 'speed', name: 'As fast as today', judgment: 'within' as const }, { id: 'errors', name: 'No more errors', judgment: 'uncertain' as const }] }, { versionId: 'b', value: 4, baseValue: 3, assigned: 1844 }];
        const question = { asks: ['winner' as const], favouredVersionId: 'a', nextVersionIds: [], answerUntilMs: NOW + DAY };
        const open = read({ rounds: [{ ...FIRST, results }], question });
        expect(open.visitors?.now).toMatchObject({ kind: 'question', nothingBetter: false, favoured: { id: 'a' } });
        expect(open.bestId).toBe(open.tries[0]!.id);
        expect(open.tries[0]).toMatchObject({ verdict: { word: 'did_better' }, mustStay: [{ name: 'As fast as today', state: 'held' }, { name: 'No more errors', state: 'unsure' }] });
        expect(open.tries[0]!.verdict!.said).toContain('you_decide');
        // The site said nothing about the other one, so nobody is told that it was better or worse.
        expect(open.tries[1]).toMatchObject({ outcome: 'unresolved', value: 4 });
        expect(open.tries[1]).not.toHaveProperty('verdict');
        expect(read({ rounds: [{ ...FIRST, results }], question: { ...question, expired: true } }).tries[0]!.verdict!.said).not.toContain('you_decide');
    });

    it('lets the person keep any version when the results name no winner, also the one from before', async () => {
        const { ExperimentVisitorsNow } = await import('./ExperimentVisitorsNow');
        const results = [{ versionId: 'a', outcome: 'too_close' as const, value: 4, baseValue: 3, assigned: 1851 }, { versionId: 'b', outcome: 'too_few' as const, value: 5, baseValue: 3, assigned: 84 }];
        const { now } = read({ rounds: [{ ...FIRST, results }], question: { asks: ['winner'], nextVersionIds: [], answerUntilMs: NOW + DAY } }).visitors!;
        expect(now).toMatchObject({ kind: 'question', favoured: null, next: [], choices: [{ id: 'today' }, { id: 'a' }, { id: 'b' }] });
        const answers: unknown[] = [];
        function Asked() {
            const [chosenId, onChoose] = React.useState<string | null>(null);
            return <ExperimentVisitorsNow now={now!} answering={{ onAnswer: (...answer) => answers.push(answer), answering: null, problem: null, chosenId, onChoose }} />;
        }
        const screen = await renderScreen(<Asked />);
        expect(screen.findByTestId('experiment-visitor-keep')?.props.disabled).toBe(true);
        // One with fewer sign-ups than the others is not called the best.
        expect(screen.getTextContent()).toContain('Before');
        expect(screen.getTextContent()).not.toContain('The best so far');
        for (const id of ['show', 'keep_and_show', 'leave_out', 'not_now']) expect(screen.findByTestId(`experiment-visitor-${id}`), id).toBeNull();
        for (const id of ['today', 'a', 'b']) {
            await screen.pressByTestIdAsync(`experiment-visitor-choice-${id}`);
            await screen.pressByTestIdAsync('experiment-visitor-keep');
        }
        expect(answers).toEqual([['keep', 'today'], ['keep', 'a'], ['keep', 'b']]);
    });

    it('makes up no favourite where the results have none, and still asks about the next versions', () => {
        const results = [{ versionId: 'a', outcome: 'too_close' as const, value: 4, baseValue: 3, assigned: 1851 }];
        const question = { asks: ['winner' as const, 'next_round' as const], nextVersionIds: ['c', 'd'], answerUntilMs: NOW + DAY };
        expect(read({ rounds: [{ ...FIRST, results }], question }).visitors?.now).toMatchObject({ kind: 'question', nothingBetter: true, favoured: null, choices: [{ id: 'today' }, { id: 'a' }, { id: 'b' }], next: [{ id: 'c' }, { id: 'd' }] });
        expect(read({ rounds: [{ ...FIRST, results }], question }).tries[0]).toMatchObject({ reason: 'better', verdict: { word: 'too_close' } });
    });

    it('shows every idea the Run names, also before it has a picture or anybody judged it', () => {
        const [round] = read({ stage: 'comparing', rounds: [{ round: 1, bestVersionId: 'today', ideas: [{ versionId: 'a' }, { versionId: 'b', fate: 'broken' }, { versionId: 'gone' }] }] }).visitors!.rounds;
        expect(round!.ideas).toEqual([{ id: 'a', value: { kind: 'text', text: 'a' }, picture: null }, { id: 'b', value: { kind: 'text', text: 'b' }, picture: null, fate: 'broken' }]);
    });

    it('stands the next round on the version that was kept', () => {
        const view = read({ rounds: [FIRST, { round: 2, bestVersionId: 'a', shown: ['c'], results: [{ versionId: 'c', outcome: 'kept', value: 12, baseValue: 10 }] }] });
        const [a, b, c] = view.tries;
        expect(b).toMatchObject({ outcome: 'unresolved', reason: 'too_few', verdict: { word: 'too_few' }, value: null });
        expect(c).toMatchObject({ order: 2, baseId: a!.id });
        expect(view).toMatchObject({ bestId: c!.id, before: { value: 3 }, current: null });
    });

    it('says how the next round came about before anybody has seen it', () => {
        const view = read({ rounds: [FIRST, { round: 2, bestVersionId: 'a', made: 8, dropped: [{ name: 'x', reason: 'too slow' }] }], question: { asks: ['next_round'], nextVersionIds: ['c', 'd'], answerUntilMs: NOW + DAY } });
        const round = view.visitors!.rounds.find(({ tryIds }) => tryIds.includes(view.current!.id));
        expect(round).toMatchObject({ order: 2, shown: [], ready: 2, made: 8, working: 7 });
    });

    it.each([['before the next round is recorded', []], ['once the next round is recorded', [{ round: 2, bestVersionId: 'a', shown: ['c', 'd'] }]]])('asks about the winner and the next versions %s', (_when, next) => {
        const view = read({ rounds: [FIRST, ...next], question: { asks: ['winner', 'next_round'], favouredVersionId: 'a', nextVersionIds: ['c', 'd'], answerUntilMs: NOW + DAY } });
        expect(view.visitors?.now).toMatchObject({ kind: 'question', nothingBetter: false, favoured: { id: 'a', numbers: '10 instead of 3 of 100, 1,851 visitors' }, next: [{ id: 'c' }, { id: 'd' }], nextPercent: 50, nextResultOnMs: null, answerUntilMs: NOW + DAY });
        expect(view.current).toMatchObject({ order: 2, name: 'Version c', stage: 'needs_you', baseId: view.tries[0]!.id });
    });

    it('offers nothing more once the day of the question has passed, and tells what was published', () => {
        const question = { asks: ['winner' as const], favouredVersionId: 'a', nextVersionIds: [], answerUntilMs: NOW, expired: true };
        expect(read({ rounds: [FIRST], question }).visitors?.now).toEqual({ kind: 'too_late' });
        expect(read({ rounds: [FIRST], keep: { by: 'results', versionId: 'a', state: 'refused', problem: 'Not allowed' } }).visitors?.now)
            .toEqual({ kind: 'kept', by: 'results', name: 'Version a', line: '10 instead of 3 of 100, 1,851 visitors', state: 'refused', problem: 'Not allowed' });
        expect(read({ rounds: [FIRST], keep: { by: 'person', versionId: 'a', state: 'confirmed' }, restore: { state: 'unconfirmed' } }).visitors?.now).toEqual({ kind: 'back', state: 'unconfirmed' });
    });
});
