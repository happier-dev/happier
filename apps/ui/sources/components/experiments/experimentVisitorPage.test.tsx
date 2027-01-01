import * as React from 'react';
import { act } from 'react-test-renderer';
import { describe, expect, it, vi } from 'vitest';
import { prepareWorkflowVisitorQuestionV1 } from '@happier-dev/protocol/workflows/workflowVisitorRoundsV1';

import { AppPaneProvider } from '@/components/appShell/panes/AppPaneProvider';
import { EXPERIMENT_VISITOR_STATES } from '@/components/dev/experiments/ExperimentVisitorsSpecimen';
import { renderScreen } from '@/dev/testkit';
import type { ExperimentRun } from '@/sync/domains/workflows/experimentRun';

import { readExperimentStartProblem } from './experimentStartDraft';
import { readExperimentStart, writeExperimentStartInputs } from './experimentStartInputs';
import { describeExperimentHeadline, EXPERIMENT_VISITOR_WORDS } from './experimentCopy';
import { layoutExperimentPath } from './experimentPathLayout';
import { readExperimentVisitorView } from './experimentVisitorRun';
import { useExperimentVisitorAnswer } from './useExperimentVisitorAnswer';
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
        for (const key of ['answer', 'winner', 'nextRound', 'maxRounds', 'roundDays', 'readingAfterDays', 'endsAtMs', 'visitorDurationMs', 'shares']) expect(inputs, key).not.toHaveProperty(key);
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
        const asked = await renderScreen(<ExperimentNow view={{ ...view, visitors: { now: EXPERIMENT_VISITOR_STATES.question!, rounds: [], pictures: {} } }} visitorQuestion={{ onAnswer: (value) => answers.push(value), answering: null, problem: null, chosenId: null, onChoose: () => {} }} />);
        await asked.pressByTestIdAsync('experiment-visitor-keep_and_show');
        expect(answers).toEqual(['keep_and_show']);
    });

    it('only offers answers the issued wait accepts when its version cards are unavailable', async () => {
        const { ExperimentNow } = await import('./ExperimentNow');
        const answers: string[] = [];
        const record = { versions: [{ id: 'next', name: 'Next', value: { kind: 'text' as const, text: 'next' } }], rounds: [] };
        for (const askWinner of [true, false]) {
            const question = prepareWorkflowVisitorQuestionV1({
                askWinner, nextRound: 'ask', nextVersionIds: ['next'], nextResultOnMs: NOW + DAY, answerUntilMs: NOW + 2 * DAY,
            })!;
            const view = readExperimentVisitorView(BARE, { ...record, question }, EXPERIMENT_VISITOR_WORDS);
            const screen = await renderScreen(<ExperimentNow view={view} visitorQuestion={{
                onAnswer: answer => answers.push(answer), answering: null, problem: null, chosenId: null, onChoose: () => {},
            }} />);
            if (askWinner) {
                expect(screen.findByTestId('experiment-visitor-show')).toBeNull();
                expect(screen.findByTestId('experiment-visitor-not_now')).toBeNull();
                await screen.pressByTestIdAsync('experiment-visitor-leave_out');
            } else {
                expect(screen.findByTestId('experiment-visitor-leave_out')).toBeNull();
                await screen.pressByTestIdAsync('experiment-visitor-show');
            }
        }
        expect(answers).toEqual(['leave_out', 'show']);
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

    it('says how many rounds helped in words, and on a phone the number only of a version that was worse', async () => {
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const view = readExperimentVisitorView(BARE, { versions: ['now', 'a', 'b', 'c', 'd'].map((id) => ({ id, name: `Version ${id}`, value: { kind: 'text', text: id } })), rounds: [
            { round: 1, bestVersionId: 'now', shown: ['a', 'b'], favouredVersionId: 'a', results: [{ versionId: 'a', outcome: 'kept', value: 5, baseValue: 3, assigned: 1851 }, { versionId: 'b', outcome: 'worse', value: 2, baseValue: 3, assigned: 1844 }] },
            { round: 2, bestVersionId: 'a', shown: ['c', 'd'], results: [{ versionId: 'c', outcome: 'too_close', value: 6, baseValue: 5, assigned: 1838 }, { versionId: 'd', outcome: 'too_few', value: 8, baseValue: 5, assigned: 84 }] },
        ] }, EXPERIMENT_VISITOR_WORDS);
        expect(describeExperimentHeadline(view).tally).toBe('Two rounds, one of them helped.');
        const phone = await renderScreen(<ExperimentLadder view={view} onOpen={() => {}} />);
        const line = (id: string) => phone.findByTestId(`experiment-rung-round:${id}`)?.props.accessibilityLabel;
        expect(line('1:b')).toMatch(/^Version b, 2\. /);
        expect(line('2:c')).toBe('Version c, A bit better, can be chance');
        expect(line('2:d')).toBe('Version d, Too few visitors');
    });

    it('shows the same versions on a wide page as on a phone when nobody was counted, each with its reason', async () => {
        const { ExperimentLadder } = await import('./ExperimentLadder');
        const { ExperimentPath } = await import('./ExperimentPath');
        const { describeExperimentTryHeader } = await import('./ExperimentTryDetails');
        const view = readExperimentVisitorView({ ...BARE, before: { value: null, readings: [] } }, { versions: ['now', 'a', 'b', 'c'].map((id) => ({ id, name: `Version ${id}`, value: { kind: 'text', text: id } })),
            rounds: [{ round: 1, bestVersionId: 'now', shown: ['a', 'b'], results: [{ versionId: 'a', outcome: 'too_few' }, { versionId: 'b', outcome: 'too_few' }] }],
            question: { asks: ['winner', 'next_round'], nextVersionIds: ['c'], answerUntilMs: NOW + DAY } }, EXPERIMENT_VISITOR_WORDS);
        const opened: string[] = [];
        const wide = await renderScreen(<ExperimentPath view={view} openId={null} onOpen={(id) => opened.push(id)} />);
        await act(async () => { for (const node of wide.findAll((entry) => typeof entry.type === 'string' && typeof entry.props.onLayout === 'function')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 900, height: 500 } } }); });
        const phone = await renderScreen(<ExperimentLadder view={view} onOpen={() => {}} />);
        for (const words of ['Before', 'No measurements', 'Version a', 'Version b', 'Too few visitors', 'Version c']) {
            expect(phone.getTextContent(), words).toContain(words);
            expect(wide.getTextContent(), words).toContain(words);
        }
        await wide.pressByTestIdAsync('experiment-step-before');
        await wide.pressByTestIdAsync('experiment-post-round:1:b');
        await wide.pressByTestIdAsync('experiment-step-round:2:c');
        expect(opened).toEqual(['before', 'round:1:b', 'round:2:c']);
        expect(describeExperimentTryHeader(view, 'before').subtitle).toContain('No measurements');
    });

    it('says that a round helped or not only once it was counted and decided', () => {
        const read = (results: Parameters<typeof readExperimentVisitorView>[1]['rounds'][number]['results'], before: number | null = null) => describeExperimentHeadline(readExperimentVisitorView({ ...BARE, before: { value: before, readings: [] } },
            { versions: ['now', 'a', 'b'].map((id) => ({ id, name: id, value: { kind: 'text', text: id } })), rounds: [{ round: 1, bestVersionId: 'now', shown: ['a', 'b'], results }] }, EXPERIMENT_VISITOR_WORDS));
        // Kept by a person although nobody was counted.
        expect(read([{ versionId: 'a', outcome: 'kept' }, { versionId: 'b', outcome: 'too_few' }])).toEqual({ sentence: null, tally: 'One round.' });
        // Both did better than before, and the person hasn’t said yet which one stays.
        expect(read([{ versionId: 'a', value: 75, baseValue: 25, assigned: 4 }, { versionId: 'b', value: 60, baseValue: 25, assigned: 5 }], 25).tally).toBe('One round.');
        expect(read([{ versionId: 'a', outcome: 'worse', value: 2, baseValue: 3, assigned: 1844 }], 3).tally).toBe('One round, and it didn’t help.');
        expect(read(undefined).sentence).toBe('Measuring how it is now.');
    });

    it('calls a version without a picture by its name, never by its ID, and opens a round nobody was counted in with both of them', async () => {
        const { Dimensions } = await import('react-native');
        const { ExperimentPage } = await import('./ExperimentPage');
        const made = (id: string, name = id) => ({ id, name, value: { kind: 'branch' as const, name: id } });
        const versions = [made('original'), made('73af4b01-1', 'New paper first'), made('73af4b01-2', 'A letter a month')];
        const shown = { round: 1, bestVersionId: 'original', shown: ['73af4b01-1', '73af4b01-2'], shares: [50, 25, 25] };
        const read = (record: Partial<Parameters<typeof readExperimentVisitorView>[1]>) => readExperimentVisitorView({ ...BARE, before: { value: null, readings: [] } }, { versions, rounds: [shown], ...record }, EXPERIMENT_VISITOR_WORDS);
        const asked = read({ rounds: [{ ...shown, results: [{ versionId: '73af4b01-1', outcome: 'too_few' }, { versionId: '73af4b01-2', outcome: 'too_few' }] }], question: { asks: ['winner'], nextVersionIds: [], answerUntilMs: NOW + DAY } });
        const get = Dimensions.get;
        Dimensions.get = () => ({ width: 1440, height: 900, scale: 1, fontScale: 1 });
        try {
            for (const view of [read({ stage: 'visitors' }), asked]) {
                const screen = await renderScreen(<AppPaneProvider><ExperimentPage view={view} steps={() => null} onBack={() => {}} /></AppPaneProvider>);
                await act(async () => { for (const node of screen.findAll((entry) => typeof entry.type === 'string' && typeof entry.props.onLayout === 'function')) node.props.onLayout({ nativeEvent: { layout: { x: 0, y: 0, width: 1000, height: 500 } } }); });
                for (const words of ['Before', 'New paper first', 'A letter a month']) expect(screen.getTextContent(), words).toContain(words);
                expect(screen.findByTestId('experiment-visitor-round')).not.toBeNull();
                expect(screen.getTextContent()).not.toMatch(/73af4b01|original/);
            }
        } finally {
            Dimensions.get = get;
        }
    });

    it('keeps the version that was picked when the window gets narrow, and only for that question', async () => {
        const { Dimensions } = await import('react-native');
        const { ExperimentPage } = await import('./ExperimentPage');
        const view = readExperimentVisitorView(BARE, { versions: ['now', 'a'].map((id) => ({ id, name: id, value: { kind: 'text', text: id } })), rounds: [{ round: 1, bestVersionId: 'now', shown: ['a'], results: [{ versionId: 'a', outcome: 'too_few' }] }],
            question: { asks: ['winner'], nextVersionIds: [], answerUntilMs: NOW + DAY } }, EXPERIMENT_VISITOR_WORDS);
        const accountLifetime = { scope: { serverId: 'home', accountId: 'me' }, isCurrent: () => true } as unknown as Parameters<typeof useExperimentVisitorAnswer>[0]['accountLifetime'];
        function Page(props: Readonly<{ record: string }>) {
            const experiment = { visitorAnswer: { blockId: 'visitor-answer', address: { runId: 'run', invocationRecordId: props.record }, contentRevision: 1 } } as unknown as ExperimentRun;
            return <AppPaneProvider><ExperimentPage view={view} steps={() => null} onBack={() => {}} visitorQuestion={useExperimentVisitorAnswer({ experiment, accountLifetime, canAnswer: true })} /></AppPaneProvider>;
        }
        const get = Dimensions.get;
        let width = 1440;
        Dimensions.get = () => ({ width, height: 900, scale: 1, fontScale: 1 });
        try {
            const screen = await renderScreen(<Page record="first" />);
            expect(screen.findByTestId('experiment-list') ?? screen.findByTestId('experiment-path')).not.toBeNull();
            await screen.pressByTestIdAsync('experiment-visitor-choice-a');
            width = 390;
            await screen.update(<Page record="first" />);
            expect(screen.findByTestId('experiment-ladder')).not.toBeNull();
            expect(screen.findByTestId('experiment-visitor-choice-a')?.props.accessibilityState?.checked ?? screen.findByTestId('experiment-visitor-choice-a')?.props['aria-checked']).toBe(true);
            expect(screen.findByTestId('experiment-visitor-keep')?.props.disabled).toBe(false);
            // Another question asks anew, also where the same version stands in it.
            await screen.update(<Page record="second" />);
            expect(screen.findByTestId('experiment-visitor-keep')?.props.disabled).toBe(true);
        } finally {
            Dimensions.get = get;
        }
    });

    it('ends with the number only where a round brought one, and offers a failed round again', async () => {
        const { ExperimentPage } = await import('./ExperimentPage');
        const versions = ['now', 'a'].map((id) => ({ id, name: `Version ${id}`, value: { kind: 'text' as const, text: id } }));
        const ended = (end: 'failed' | 'stopped', results?: Parameters<typeof readExperimentVisitorView>[1]['rounds'][number]['results']) => readExperimentVisitorView({ ...BARE, before: { value: 3, readings: [] }, end, endReason: 'The image build failed.' },
            { versions, rounds: [{ round: 1, bestVersionId: 'now', shown: ['a'], ...(results ? { favouredVersionId: 'a', results } : {}) }], ...(results ? { keep: { by: 'person', versionId: 'a', state: 'confirmed' } } : {}) }, EXPERIMENT_VISITOR_WORDS);
        expect(describeExperimentHeadline(ended('stopped')).sentence).toBeNull();
        expect(describeExperimentHeadline({ ...ended('stopped'), before: { value: null, readings: [] } })).toEqual({ sentence: null, tally: 'One round.' });
        expect(describeExperimentHeadline(ended('failed')).sentence).toBeNull();
        const kept = ended('failed', [{ versionId: 'a', outcome: 'kept', value: 5, baseValue: 3 }]);
        expect(describeExperimentHeadline(kept)).toEqual({ sentence: expect.stringMatching(/5.*3/), tally: 'One round, and it helped.' });
        const again = vi.fn();
        const screen = await renderScreen(<AppPaneProvider><ExperimentPage view={kept} steps={() => null} onBack={() => {}} onRunAgain={again} /></AppPaneProvider>);
        expect(screen.getTextContent()).toContain('The image build failed.');
        expect(screen.findByTestId('experiment-visitor-facts')).not.toBeNull();
        await screen.pressByTestIdAsync('experiment-run-again');
        expect(again).toHaveBeenCalledTimes(1);
    });

    it('keeps the line of good enough in the picture while the rounds are still well below it', () => {
        const view = readExperimentVisitorView(BARE, { versions: ['now', 'a', 'b'].map((id) => ({ id, name: id, value: { kind: 'text', text: id } })), rounds: [{ round: 1, bestVersionId: 'now', shown: ['a', 'b'],
            results: [{ versionId: 'a', outcome: 'kept', value: 5, baseValue: 3 }, { versionId: 'b', outcome: 'too_close', value: 4, baseValue: 3 }] }] }, EXPERIMENT_VISITOR_WORDS);
        const layout = layoutExperimentPath(view, { width: 900, height: 500, topRoom: 84 })!;
        expect(layout.targetY).not.toBeNull();
        expect(layout.steps.at(-1)!.y).toBeGreaterThan(layout.targetY!);
    });
});
