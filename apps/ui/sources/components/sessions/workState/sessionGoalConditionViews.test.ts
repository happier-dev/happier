import { describe, expect, it, vi } from 'vitest';

import type { SessionWorkStateItem } from '@/sync/domains/session/workState/sessionWorkStateTypes';
import type { WorkflowGoalConditionV1 } from '@happier-dev/protocol/workflows/workflowGoalConditionsV1';

import { t } from '@/text';

import { buildSessionGoalConditionViews, goalConditionDrafts, goalConditionsFromDrafts } from './sessionGoalConditionViews';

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

describe('the conditions of a Goal', () => {
    it('counts only an answer to the Goal as it reads now', () => {
        const open = vi.fn();
        const answer = { conditionId: 'offer', invocation, verdict: 'met' as const, condition: { kind: 'qualitative' as const, name: words.name, words: words.words } };
        const old = buildSessionGoalConditionViews({ ...goal, conditionAnswers: [{ ...answer, revision: 'r1' }] }, open);
        expect(old.items.map(item => item.state.kind)).toEqual(['notKnown', 'notKnown']);
        expect(old.items[0]!.onOpen).toBeUndefined();

        const current = buildSessionGoalConditionViews({ ...goal, conditionAnswers: [{ ...answer, revision: 'r2' }] }, open);
        expect(current.items.map(item => item.state.kind)).toEqual(['met', 'notKnown']);
        current.items[0]!.onOpen!();
        expect(open).toHaveBeenCalledWith(invocation);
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

    it('keeps what earlier words were told, newest first, with those words', () => {
        const past = (text: string, changedAt: number) => ({ changedAt, answer: {
            conditionId: 'offer', revision: 'r1', invocation, verdict: 'met' as const,
            condition: { kind: 'qualitative' as const, name: 'Offer', words: text },
        } });
        const views = buildSessionGoalConditionViews({ ...goal, conditionHistory: [past('10%', 1), past('20%', 2)] }, () => {});
        expect(views.past.map(entry => entry.target)).toEqual(['20%', '10%']);
    });

    it('keeps a condition that was taken out as left out and not known, with the reason somebody gave', () => {
        const removed = { changedAt: 3, reason: 'The sale is over', conditionId: 'orders',
            condition: { kind: 'measure' as const, name: orders.name, unit: 'orders', comparator: 'gte' as const, target: '120' } };
        const left = goal.conditions!.filter(condition => condition.id !== 'orders');
        const [entry] = buildSessionGoalConditionViews({ ...goal, conditions: left, conditionHistory: [removed] }, () => {}, 3).past;
        expect(entry).toMatchObject({ name: orders.name, target: t('goalControl.conditions.targetGte', { value: '120 orders' }), reason: 'The sale is over' });
        expect(entry).toMatchObject({ leftOut: true, state: { kind: 'notKnown' } });
        expect(entry!.onOpen).toBeUndefined();
        // Put back later, it is a condition again and the old entry is only history.
        expect(buildSessionGoalConditionViews({ ...goal, conditions: [...left, { ...left[0]!, id: 'orders' }], conditionHistory: [removed] }, () => {}, 3).past[0]!.leftOut).toBeUndefined();
    });

    it('saves nothing when the person changed nothing', () => {
        expect(goalConditionsFromDrafts(goal.conditions!, goalConditionDrafts(goal))).toBeNull();
        expect(goalConditionsFromDrafts([], [{ id: 'condition-1', name: ' ', target: '' }])).toBeNull();
    });

    it('keeps measuring a line whose name or number changes, and reads other words as words', () => {
        const [first, second] = goalConditionDrafts(goal);
        const save = (patch: object) => goalConditionsFromDrafts(goal.conditions!, [first!, { ...second!, ...patch }]);
        expect(save({ name: 'Orders' })).toEqual([words, { ...orders, name: 'Orders' }]);
        expect(save({ target: 'At least 200.5 orders' })).toEqual([words, { ...orders, target: '200.5', precision: 1 }]);
        expect(save({ target: 'more than 99 orders' })).toEqual([words, { ...orders, comparator: 'gt', target: '99' }]);
        expect(save({ target: 'More than last year' })).toEqual([words, {
            id: 'orders', name: 'Orders from the sale', kind: 'qualitative', words: 'More than last year', mustStay: true, proof: 'person',
        }]);
    });

    it('takes a line out', () => {
        expect(goalConditionsFromDrafts(goal.conditions!, goalConditionDrafts(goal).slice(1))).toEqual([orders]);
    });
});
