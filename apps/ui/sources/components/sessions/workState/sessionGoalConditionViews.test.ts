import { describe, expect, it, vi } from 'vitest';

import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import type { WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';

import { t } from '@/text';

import { buildSessionGoalConditionViews, readGoalConditionPeople, goalConditionDrafts, goalConditionDraftsReady, goalConditionsFromDrafts, projectSessionGoalHeadline, type GoalReviewReads } from './sessionGoalConditionViews';

const words: WorkflowGoalConditionV1 = { id: 'offer', name: 'Offer and dates', kind: 'qualitative', words: 'The same everywhere', mustStay: false, proof: 'self' };
const orders: WorkflowGoalConditionV1 = {
    id: 'orders', name: 'Orders from the sale', kind: 'measure', measure: 'orders', subject: 'spring sale', unit: 'orders',
    comparator: 'gte', target: '120', precision: 0, mustStay: true, proof: 'person',
};
const invocation = { runId: 'run-1', invocationRecordId: 'check-1', invocationAttempt: '0' };
const goal: SessionWorkStateItem = {
    id: 'goal', kind: 'goal', origin: 'happier', status: 'active', title: 'Sell the spring sale', updatedAt: 1, revision: 'r2',
    conditions: [words, orders],
};

describe('a condition whose number a connected source reads', () => {
    const from = { kind: 'reading' as const, binding: { action: { pluginId: 'happier.analytics-views', localId: 'read-analytics-selection' }, inputs: { selection: 'signups' },
        measure: 'conversionFromStart', unit: 'ratio', subject: 'env-1', granularity: 'week' as const, rangeInput: 'range' } };
    const draft = { id: 'signups', name: 'Signups', target: '5.5', proof: 'self' as const,
        source: { from, comparator: 'gte' as const, unit: 'ratio', measures: null, chosen: true as const, called: 'Signups per week' } };

    it('is written in percent, stored as the source reports it, and opens again unchanged', () => {
        const [condition] = goalConditionsFromDrafts([], [draft])!;
        expect(condition).toMatchObject({ kind: 'measure', target: '0.055', unit: 'ratio', measure: 'conversionFromStart', subject: 'env-1', source: from });
        // Every check reads the latest complete period, so no period is stored.
        expect(condition).not.toHaveProperty('source.range');
        const saved = { ...goal, conditions: [condition!] };
        expect(buildSessionGoalConditionViews(saved, () => {}).items[0]!.target).toBe(t('goalControl.conditions.targetGte', { value: '5.5%' }));
        const [reopened] = goalConditionDrafts(saved);
        expect(reopened).toMatchObject({ target: '5.5', source: { unit: 'ratio', comparator: 'gte' } });
        expect(goalConditionsFromDrafts([condition!], [reopened!])).toBeNull();
        expect(goalConditionsFromDrafts([condition!], [{ ...reopened!, target: '6' }])).toMatchObject([{ target: '0.06', source: from }]);
    });

    it('keeps a measured share with no source a measure when its number is edited', () => {
        const share: WorkflowGoalConditionV1 = { ...orders, unit: 'ratio', target: '0.05' };
        const [shown] = goalConditionDrafts({ ...goal, conditions: [share] });
        expect(goalConditionsFromDrafts([share], [{ ...shown!, target: shown!.target.replace('5', '7') }])).toMatchObject([{ kind: 'measure', target: '0.07' }]);
    });
});

describe('the conditions of a Goal', () => {
    it('keeps showing what was said about a condition nobody changed, and says that it has to be said again', () => {
        const mine: WorkflowGoalConditionV1 = { ...words, id: 'mine', proof: 'person' };
        const snapshot = { kind: 'qualitative' as const, name: words.name, words: words.words };
        const at = (checked: string, looked: string): SessionWorkStateItem => ({ ...goal, conditions: [words, mine], conditionAnswers: [
            { conditionId: 'offer', revision: checked, invocation, verdict: 'met', condition: snapshot, coverage: { passed: 2, checked: 2, total: 2 } },
            { conditionId: 'mine', revision: looked, verdict: 'met', person: { accountId: 'ana', answeredAt: 1_000, answer: 'yes' }, condition: snapshot },
        ] });
        const lines = (item: SessionWorkStateItem) => buildSessionGoalConditionViews(item, () => {}).items;
        const [offer, looked] = lines(at('r1', 'r1'));
        expect(offer).toMatchObject({ state: { kind: 'met' }, open: 'checkedAgain' });
        // The person sees what they said and can say it again.
        expect(looked).toMatchObject({ state: { kind: 'met', needsYou: true }, open: 'missing', personAnswer: null });
        expect(lines(at('r2', 'r2')).map(line => line.open)).toEqual([undefined, undefined]);
        expect(projectSessionGoalHeadline(at('r1', 'r1')).coverage).toBeUndefined();
    });

    it('preserves the selected Review round when editing a condition’s words', () => {
        const linked = { ...words, proof: 'independent' as const,
            source: { kind: 'review' as const, round: { reviewId: 'review-1', roundOrdinal: 2 } } };
        const drafts = goalConditionDrafts({ ...goal, conditions: [linked] });
        expect(goalConditionsFromDrafts([linked], drafts.map(draft => ({ ...draft, target: 'All findings resolved' }))))
            .toEqual([{ ...linked, words: 'All findings resolved' }]);
        expect(goalConditionsFromDrafts([linked], drafts)).toBeNull();
        expect(goalConditionsFromDrafts([linked], drafts.map(draft => ({ ...draft, review: { reviewId: 'review-1', roundOrdinal: 3 } }))))
            .toEqual([{ ...linked, source: { kind: 'review', round: { reviewId: 'review-1', roundOrdinal: 3 } } }]);
        // Somebody else says so now: the round goes with the Review.
        expect(goalConditionsFromDrafts([linked], drafts.map(({ review: _review, ...draft }) => ({ ...draft, proof: 'person' as const }))))
            .toEqual([{ ...words, proof: 'person' }]);
    });

    it('counts only an answer to the Goal as it reads now', () => {
        const open = vi.fn();
        const answer = { conditionId: 'offer', invocation, verdict: 'met' as const, condition: { kind: 'qualitative' as const, name: words.name, words: words.words } };
        const old = buildSessionGoalConditionViews({ ...goal, conditionAnswers: [{ ...answer, revision: 'r1' }] }, open);
        expect(old.items.map(item => item.open)).toEqual(['checkedAgain', 'missing']);

        const current = buildSessionGoalConditionViews({ ...goal, conditionAnswers: [{ ...answer, revision: 'r2' }] }, open);
        expect(current.items.map(item => item.state.kind)).toEqual(['met', 'notKnown']);
        expect(current.items.map(item => item.open)).toEqual([undefined, 'missing']);
        current.items[0]!.onOpen!();
        expect(open).toHaveBeenCalledWith(invocation);
    });

    it('opens the exact saved Review round for each revision and says when the Goal asks for fewer cases', () => {
        const earlierRound = { reviewId: 'payments-review', roundOrdinal: 1 };
        const currentRound = { reviewId: 'payments-review', roundOrdinal: 2 };
        const suite = { ...words, proof: 'independent' as const, caseIds: ['alpha'], mustStay: true };
        const before = { ...suite, caseIds: ['alpha', 'beta'] };
        const check = (revision: string, scope: typeof suite, round: typeof currentRound) => ({
            conditionId: suite.id, invocation, revision, verdict: 'met' as const,
            evidence: [{ kind: 'review' as const, round }], condition: scope,
            coverage: { passed: scope.caseIds.length, checked: scope.caseIds.length, total: scope.caseIds.length },
        });
        const openRun = vi.fn();
        const openReview = vi.fn();
        const views = buildSessionGoalConditionViews({
            ...goal, conditions: [suite, orders], conditionAnswers: [check('r2', suite, currentRound)],
            conditionHistory: [{ changedAt: 1, reason: 'Beta was retired.', answer: check('r1', before, earlierRound) }],
        }, openRun, undefined, openReview);
        expect(views.items[0]).toMatchObject({
            state: { kind: 'met', detail: t('goalControl.conditions.revisedScope', { covered: t('goalControl.conditions.covered', { passed: 1, total: 1 }) }) },
        });
        expect(views.items[1]?.state.kind).toBe('notKnown');
        expect(views.past[0]).toMatchObject({
            reason: 'Beta was retired.', state: { detail: t('goalControl.conditions.covered', { passed: 2, total: 2 }) },
        });
        views.items[0]?.onOpen?.();
        views.past[0]?.onOpen?.();
        expect(openReview.mock.calls).toEqual([[currentRound], [earlierRound]]);
        expect(openRun).not.toHaveBeenCalled();
    });

    it('lets only a Review that was just read settle its condition, and says why it could not be read', () => {
        const round = { reviewId: 'payments-review', roundOrdinal: 1 };
        const reviewed: WorkflowGoalConditionV1 = { ...words, id: 'reviewed', kind: 'qualitative', words: 'Review is clear', proof: 'independent', source: { kind: 'review', round } };
        const answer = { conditionId: 'reviewed', invocation, revision: 'r2', verdict: 'met' as const,
            condition: { kind: 'qualitative' as const, name: reviewed.name, words: 'Review is clear' } };
        const openReview = vi.fn();
        const line = (conditionAnswers: SessionWorkStateItem['conditionAnswers'], verdicts: GoalReviewReads['verdicts'] = [], reading: GoalReviewReads['reading'] = []) =>
            buildSessionGoalConditionViews({ ...goal, conditions: [reviewed], conditionAnswers }, () => {}, undefined, openReview, { verdicts, reading }).items[0]!;
        expect(line([answer])).toMatchObject({ state: { kind: 'met' }, open: 'checkedAgain' });
        expect(line([answer], [{ conditionId: 'reviewed', status: 'met' }])).not.toHaveProperty('open');
        expect(line([answer], [{ conditionId: 'reviewed', status: 'not_met', reason: 'review_requested_changes' }])).toMatchObject({ state: { kind: 'notMet', detail: t('goalControl.conditions.reviewAsksChanges') }, open: 'missing' });
        expect(line(undefined, [{ conditionId: 'reviewed', status: 'not_known', reason: 'proof_missing' }]).state.detail).toBe(t('goalControl.conditions.reviewUnclear'));
        // A first read says nothing yet, and doesn't hide what a check has said.
        expect(line(undefined, [], ['reviewed'])).toMatchObject({ state: { loading: true } });
        expect(line([answer], [], ['reviewed'])).toMatchObject({ state: { kind: 'met' }, open: 'checkedAgain' });
        const unread = line(undefined, [{ conditionId: 'reviewed', status: 'not_known', reason: 'no_access', detail: 'permission_denied' }]);
        expect(unread).toMatchObject({ open: 'missing', stuck: true, state: { kind: 'notKnown', detail: t('errors.permissionDenied') } });
        expect(unread).not.toHaveProperty('unanswered');
        unread.onOpen?.();
        expect(openReview.mock.calls).toEqual([[round]]);
    });

    it('says what is missing for an answer, and how much of a list holds, instead of the host\'s own reasons', () => {
        const alone: WorkflowGoalConditionV1 = { ...words, id: 'mine', proof: 'person' };
        const measured: WorkflowGoalConditionV1 = { ...orders, proof: 'self' };
        const snapshot = { kind: 'qualitative' as const, name: words.name, words: words.words };
        const details = (saved: SessionWorkStateItem) => buildSessionGoalConditionViews(saved, () => {}).items.map(item => item.state.detail);
        const open = { ...goal, conditions: [measured, alone, words] };
        const missing = [t('goalControl.conditions.noMeasurement'), t('goalControl.conditions.needsPerson')];
        expect(details(open)).toEqual([...missing, undefined]);
        expect(details({ ...open, conditionAnswers: [
            { conditionId: 'orders', revision: 'r2', invocation, verdict: 'not_known', reason: 'Host words', evidenceReason: 'reading_missing',
                condition: { kind: 'measure', name: orders.name, unit: 'orders', comparator: 'gte', target: '120' } },
            { conditionId: 'mine', revision: 'r2', invocation, verdict: 'not_known', reason: 'Host words', evidenceReason: 'proof_missing', condition: snapshot },
            { conditionId: 'offer', revision: 'r2', invocation, verdict: 'not_met', reason: 'Host words', coverage: { passed: 33, checked: 34, total: 34 }, condition: snapshot },
        ] })).toEqual([...missing, t('goalControl.conditions.covered', { passed: 33, total: 34 })]);
    });

    it('says that the first check has yet to read a chosen number, and that a check found none', () => {
        const from = { kind: 'reading' as const, binding: { action: { pluginId: 'happier.views', localId: 'read' }, inputs: {}, measure: 'orders', subject: 'spring sale', unit: 'orders', granularity: 'day' as const, rangeInput: 'range' } };
        const chosen: WorkflowGoalConditionV1 = { ...orders, proof: 'self', source: from };
        const detail = (saved: Partial<SessionWorkStateItem>) => buildSessionGoalConditionViews({ ...goal, conditions: [chosen], ...saved }, () => {}).items[0]!.state.detail;
        expect(detail({})).toBe(t('goalControl.conditions.notReadYet'));
        expect(detail({ conditionAnswers: [{ conditionId: 'orders', revision: 'r2', invocation, verdict: 'not_known', reason: 'Host words', evidenceReason: 'reading_missing',
            condition: { kind: 'measure', name: orders.name, unit: 'orders', comparator: 'gte', target: '120' } }] })).toBe(t('goalControl.conditions.noMeasurement'));
    });

    it('shows what a person said, who and when, and a no leaves the condition open', () => {
        const mine: WorkflowGoalConditionV1 = { ...words, proof: 'person' };
        const said = (answer: 'yes' | 'no') => ({
            conditionId: 'offer', revision: 'r2', verdict: answer === 'yes' ? 'met' as const : 'not_met' as const,
            person: { accountId: 'ana', answeredAt: 1_000, answer }, condition: { kind: 'qualitative' as const, name: words.name, words: words.words },
        });
        const at = (answer?: 'yes' | 'no'): SessionWorkStateItem => ({ ...goal, conditions: [mine, words], ...(answer ? { conditionAnswers: [said(answer)] } : {}) });
        const people = { nameOf: (id: string) => id === 'ana' ? 'Ana' : null, now: 1_000 };
        const first = (item: SessionWorkStateItem) => buildSessionGoalConditionViews(item, () => {}, people).items[0]!;
        expect(first(at())).toMatchObject({ state: { kind: 'notKnown', needsYou: true }, personAnswer: null });
        expect(first(at('yes'))).toMatchObject({ state: { kind: 'met', label: expect.stringMatching(/^Ana ./) }, personAnswer: 'yes' });
        expect(buildSessionGoalConditionViews(at('yes'), () => {}, { ...people, isYou: () => true }).items[0]!.state.label).not.toContain('Ana');
        expect(first(at('no'))).toMatchObject({ state: { kind: 'notKnown', label: t('goalControl.conditions.notYet') }, personAnswer: 'no' });
        expect(first(at('yes')).onOpen).toBeUndefined();
        expect(buildSessionGoalConditionViews(at('yes'), () => {}, people).items[1]).not.toHaveProperty('personAnswer');
        expect(readGoalConditionPeople(at('yes'))).toEqual(['ana']);
        // Reached with that yes: it can be taken back. Finished with something open: nothing is left to say.
        expect(first({ ...at('yes'), conditions: [mine], status: 'complete' })).toMatchObject({ personAnswer: 'yes' });
        expect(first({ ...at(), status: 'complete' })).not.toHaveProperty('personAnswer');
    });

    it('does not let a person\'s yes hide a number that is wrong', () => {
        const snapshot = { kind: 'measure' as const, name: orders.name, unit: 'orders', comparator: 'gte' as const, target: '120' };
        const view = buildSessionGoalConditionViews({ ...goal, conditions: [orders], conditionAnswers: [
            { conditionId: 'orders', revision: 'r2', invocation, verdict: 'not_met', condition: snapshot },
            { conditionId: 'orders', revision: 'r2', verdict: 'met', person: { accountId: 'ana', answeredAt: 1, answer: 'yes' }, condition: snapshot },
        ] }, () => {}).items[0]!;
        expect(view).toMatchObject({ state: { kind: 'notMet' }, personAnswer: 'yes' });
    });

    it('keeps what earlier words were told, newest first, with those words', () => {
        const past = (text: string, changedAt: number) => ({ changedAt, answer: {
            conditionId: 'offer', revision: 'r1', invocation, verdict: 'met' as const,
            condition: { kind: 'qualitative' as const, name: 'Offer', words: text },
        } });
        const views = buildSessionGoalConditionViews({ ...goal, conditionHistory: [past('10%', 1), past('20%', 2)] }, () => {});
        expect(views.past.map(entry => entry.target)).toEqual(['20%', '10%']);
    });

    it('strikes out only what this Goal lost, not what an earlier sentence was about', () => {
        const removed = (id: string, changedAt: number) => ({ changedAt, conditionId: id, condition: { kind: 'qualitative' as const, name: id, words: id } });
        const leftOut = (createdAt?: number) => buildSessionGoalConditionViews({ ...goal, ...(createdAt === undefined ? {} : { createdAt }),
            conditionHistory: [removed('before', 10), removed('since', 11)] }, () => {}).past.filter(entry => entry.leftOut).map(entry => entry.name);
        expect(leftOut(10)).toEqual(['since']);
        // An agent that gives its Goal no date: nothing says which Goal they belonged to.
        expect(leftOut()).toEqual(['since', 'before']);
    });

    it('keeps a condition that was taken out as left out and not known, with the reason somebody gave', () => {
        const removed = { changedAt: 3, reason: 'The sale is over', conditionId: 'orders',
            condition: { kind: 'measure' as const, name: orders.name, unit: 'orders', comparator: 'gte' as const, target: '120' } };
        const left = goal.conditions!.filter(condition => condition.id !== 'orders');
        const [entry] = buildSessionGoalConditionViews({ ...goal, conditions: left, conditionHistory: [removed] }, () => {}, { nameOf: () => null, now: 3 }).past;
        expect(entry).toMatchObject({ name: orders.name, target: t('goalControl.conditions.targetGte', { value: '120 orders' }), reason: 'The sale is over' });
        expect(entry).toMatchObject({ leftOut: true, state: { kind: 'notKnown' } });
        expect(entry!.onOpen).toBeUndefined();
        // Put back later, it is a condition again and the old entry is only history.
        expect(buildSessionGoalConditionViews({ ...goal, conditions: [...left, { ...left[0]!, id: 'orders' }], conditionHistory: [removed] }, () => {}, { nameOf: () => null, now: 3 }).past[0]!.leftOut).toBeUndefined();
    });

    it('saves nothing when the person changed nothing', () => {
        expect(goalConditionsFromDrafts(goal.conditions!, goalConditionDrafts(goal))).toBeNull();
        expect(goalConditionsFromDrafts([], [{ id: 'condition-1', name: ' ', target: '', proof: 'self' }])).toBeNull();
    });

    it('keeps measuring a line whose name or number changes, and reads other words as words', () => {
        const [first, second] = goalConditionDrafts(goal);
        const save = (patch: object) => goalConditionsFromDrafts(goal.conditions!, [first!, { ...second!, ...patch }]);
        expect(save({ name: 'Orders' })).toEqual([words, { ...orders, name: 'Orders' }]);
        expect(save({ target: 'At least 200.5 orders' })).toEqual([words, { ...orders, target: '200.5', precision: 1 }]);
        expect(save({ target: 'more than 99 orders' })).toEqual([words, { ...orders, comparator: 'gt', target: '99' }]);
        expect(save({ proof: 'self' })).toEqual([words, { ...orders, proof: 'self' }]);
        expect(save({ target: 'More than last year' })).toEqual([words, {
            id: 'orders', name: 'Orders from the sale', kind: 'qualitative', words: 'More than last year', mustStay: true, proof: 'person',
        }]);
    });

    it('keeps the fixed case identities when editing the words of a condition', () => {
        const suite = { ...words, caseIds: ['service-a', 'service-b'] };
        const [draft] = goalConditionDrafts({ ...goal, conditions: [suite] });
        expect(goalConditionsFromDrafts([suite], [{ ...draft!, target: 'Each service answers on time' }]))
            .toEqual([{ ...suite, words: 'Each service answers on time' }]);
    });

    it('saves a number a script reads once there is a number and its unit, read or not', () => {
        const from = { kind: 'project_script' as const, report: { kind: 'reading' as const }, input: {
            workspace: { serverId: 's', workspaceId: 'w', machineId: 'm', rootPath: '/repo' }, selection: { kind: 'named' as const, name: 'bench' } } };
        const measures = { measure: 'duration', subject: 'checkout' };
        const draft = (target: string, unit: string, known: typeof measures | null = measures) => ({ id: 'condition-1', name: '', target, proof: 'self' as const,
            source: { from, comparator: 'lte' as const, unit, measures: known } });
        expect([draft('2', ''), draft('fast', 's'), draft('', 's'), draft('2', 's', null)].map(one => goalConditionDraftsReady([one])))
            .toEqual([false, false, false, true]);
        // Saved before it was ever read, as from a phone while the computer is off.
        const [unread] = goalConditionsFromDrafts([], [draft('2', 's', null)])!;
        expect(unread).toMatchObject({ kind: 'measure', name: 'bench', unit: 's', target: '2', source: from });
        expect(unread).not.toHaveProperty('measure');
        expect(unread).not.toHaveProperty('subject');
        expect(goalConditionsFromDrafts([unread!], goalConditionDrafts({ ...goal, conditions: [unread!] }))).toBeNull();
        const [saved] = goalConditionsFromDrafts([], [draft('2,5', 's')])!;
        expect(saved).toMatchObject({ kind: 'measure', name: 'duration', ...measures, unit: 's', comparator: 'lte', target: '2.5', source: from, proof: 'self' });
        // A value just over the target must not be rounded down to it.
        expect(saved).toHaveProperty('precision', 6);
        const kept: SessionWorkStateItem = { ...goal, conditions: [saved!] };
        const [again] = goalConditionDrafts(kept);
        expect(goalConditionsFromDrafts(kept.conditions!, [again!])).toBeNull();
        expect(goalConditionsFromDrafts(kept.conditions!, [{ ...again!, target: '3' }])).toEqual([{ ...saved, target: '3' }]);
        // Without its script the number can't be read any more: what is left is words.
        const { source: _taken, ...words } = again!;
        expect(goalConditionsFromDrafts(kept.conditions!, [{ ...words, target: 'At most 2.5 s' }]))
            .toEqual([expect.objectContaining({ kind: 'qualitative', words: 'At most 2.5 s' })]);
    });

    it('says why a number could not be read, and opens that reading', () => {
        const failed = { ...invocation, invocationRecordId: 'reading-1' };
        const open = vi.fn();
        const at = (code: string, evidenceReason: 'source_failed' | 'missing_report') => buildSessionGoalConditionViews({ ...goal, conditions: [orders], conditionAnswers: [{
            conditionId: 'orders', revision: 'r2', invocation, verdict: 'not_known', evidenceReason, sourceFailure: { invocation: failed, code },
            condition: { kind: 'measure', name: orders.name, unit: 'orders', comparator: 'gte', target: '120' },
        }] }, open).items[0]!;
        expect(at('machine_offline', 'source_failed').state).toMatchObject({ kind: 'notKnown', detail: t('goalControl.conditions.readingFailed') });
        expect(at('project_command_step_failed', 'source_failed').state.detail).toBe(t('goalControl.conditions.scriptFailed'));
        expect(at('command_failed', 'source_failed').state.detail).toBe(t('goalControl.conditions.scriptFailed'));
        expect(at('approval_rejected', 'source_failed').state.detail).toBe(t('goalControl.conditions.notAllowed'));
        expect(at('x', 'missing_report').state.detail).toBe(t('goalControl.conditions.noReport'));
        at('x', 'source_failed').onOpen!();
        expect(open).toHaveBeenCalledWith(failed);
    });

    it('takes a line out', () => {
        expect(goalConditionsFromDrafts(goal.conditions!, goalConditionDrafts(goal).slice(1))).toEqual([orders]);
    });
});
