import { evaluateWorkflowGoalV1, type WorkflowGoalEvidenceV1 } from '../../../workflows/workflowGoalEvaluationV1.js';
import { describe, expect, it } from 'vitest';

import { createStoredReadSchema } from '../../../json/storedReadSchema.js';
import { readSessionWorkStateV1FromMetadata, SessionWorkStateV1Schema } from './sessionWorkStateV1.js';

import {
  completeSessionGoalByPersonV1,
  completeSessionGoalWithReviewsV1,
  mergeSessionWorkStateMetadataV1,
  mergeSessionWorkStateV1,
  rebaseSessionWorkStateGoalConditionsV1,
  withCheckedCondition,
  writeSessionGoalCheckAnswersV1,
  writeSessionGoalConditionFieldsV1,
  settleSessionGoalEditV1,
} from './sessionWorkStateMerge.js';
import { areSessionGoalConditionsMetV1, readSessionGoalMutationRefusalV1, readSessionWorkStatePrimaryGoalV1 } from './sessionWorkStatePrimary.js';

function readItems(value: unknown): readonly unknown[] {
  if (!value || typeof value !== 'object' || !('items' in value)) {
    return [];
  }
  const items = (value as { items?: unknown }).items;
  return Array.isArray(items) ? items : [];
}

function readRecord(value: unknown): Record<string, unknown> {
  expect(value).toBeTruthy();
  expect(typeof value).toBe('object');
  expect(Array.isArray(value)).toBe(false);
  return value as Record<string, unknown>;
}

describe('mergeSessionWorkStateMetadataV1', () => {
  it.each([null, { v: 1, backendId: 'native', updatedAt: 1, items: [] }])(
    'honours a source primary hint within the winning priority bucket on first and merged publications (%j)', existing => {
      const items = ['first', 'selected'].map(id => ({
        id: `goal:${id}`, kind: 'goal' as const, origin: 'vendor' as const,
        status: 'active' as const, title: id, updatedAt: 2,
      }));
      const merged = mergeSessionWorkStateV1({
        existing,
        nextOwned: { v: 1, backendId: 'native', updatedAt: 2, items, primaryItemId: 'goal:selected' },
      });
      expect(merged.primaryItemId).toBe('goal:selected');
    },
  );

  it('replaces owned item families while preserving unknown future items and envelope fields', () => {
    const merged = mergeSessionWorkStateMetadataV1({
      metadata: {
        sessionWorkStateV1: {
          v: 1,
          backendId: 'codex-app-server',
          updatedAt: 50,
          futureEnvelopeField: true,
          items: [
            {
              id: 'todo:opencode:old',
              kind: 'todo',
              origin: 'vendor',
              status: 'active',
              title: 'Old OpenCode task',
            },
            {
              id: 'future:item',
              kind: 'future-kind',
              origin: 'vendor',
              status: 'active',
              title: 'Future item',
              futureItemField: 'kept',
            },
          ],
        },
      },
      nextOwned: {
        v: 1,
        backendId: 'codex-app-server',
        updatedAt: 100,
        items: [
          {
            id: 'goal:codex:main',
            kind: 'goal',
            origin: 'vendor',
            status: 'active',
            title: 'Current goal',
            updatedAt: 100,
          },
        ],
      },
      ownedItemIdPrefixes: ['todo:opencode:'],
    });

    const workState = merged.sessionWorkStateV1;
    expect(workState).toMatchObject({
      v: 1,
      backendId: 'codex-app-server',
      updatedAt: 100,
      futureEnvelopeField: true,
    });
    expect(readItems(workState)).toEqual([
      {
        id: 'future:item',
        kind: 'future-kind',
        origin: 'vendor',
        status: 'active',
        title: 'Future item',
        futureItemField: 'kept',
      },
      {
        id: 'goal:codex:main',
        kind: 'goal',
        origin: 'vendor',
        status: 'active',
        title: 'Current goal',
        revision: expect.any(String),
        updatedAt: 100,
      },
    ]);
  });

  it('keeps an active task primary when the goal source publishes alongside it (MED-2)', () => {
    // A task/todo source previously made the active task primary.
    const existing = {
      v: 1,
      backendId: 'claude',
      updatedAt: 10,
      primaryItemId: 'task:active',
      items: [
        {
          id: 'task:active',
          kind: 'task',
          origin: 'vendor',
          status: 'active',
          title: 'Active task',
          backendId: 'claude',
          updatedAt: 10,
        },
      ],
    };
    // The goal source publishes its OWN snapshot forcing primaryItemId to the goal.
    const merged = mergeSessionWorkStateV1({
      existing,
      nextOwned: {
        v: 1,
        backendId: 'claude',
        updatedAt: 20,
        primaryItemId: 'goal:claude',
        items: [
          {
            id: 'goal:claude',
            kind: 'goal',
            origin: 'vendor',
            status: 'active',
            title: 'Pursue the goal',
            backendId: 'claude',
            updatedAt: 20,
          },
        ],
      },
      ownedSourceFamilies: ['goal:derived:claude.goal'],
    });

    // The badge must NOT flip to the goal: the active task outranks the active goal,
    // deterministically and regardless of which source published last.
    expect(merged.primaryItemId).toBe('task:active');
    expect(merged.items.map((item) => readRecord(item).id)).toEqual(['task:active', 'goal:claude']);
  });

  it('is independent of source publish order (goal-first vs task-first)', () => {
    const goalSnapshot = {
      v: 1,
      backendId: 'claude',
      updatedAt: 5,
      primaryItemId: 'goal:claude',
      items: [{ id: 'goal:claude', kind: 'goal', origin: 'vendor', status: 'active', title: 'Goal', backendId: 'claude', updatedAt: 5 }],
    } as const;
    const taskSnapshot = {
      v: 1,
      backendId: 'claude',
      updatedAt: 6,
      primaryItemId: 'task:active',
      items: [{ id: 'task:active', kind: 'task', origin: 'vendor', status: 'active', title: 'Task', backendId: 'claude', updatedAt: 6 }],
    } as const;

    // goal published first, then task.
    const goalThenTask = mergeSessionWorkStateV1({
      existing: mergeSessionWorkStateV1({ existing: undefined, nextOwned: goalSnapshot, ownedSourceFamilies: ['goal:derived:claude.goal'] }),
      nextOwned: taskSnapshot,
      ownedSourceFamilies: ['task:derived:claude.task'],
    });
    // task published first, then goal.
    const taskThenGoal = mergeSessionWorkStateV1({
      existing: mergeSessionWorkStateV1({ existing: undefined, nextOwned: taskSnapshot, ownedSourceFamilies: ['task:derived:claude.task'] }),
      nextOwned: goalSnapshot,
      ownedSourceFamilies: ['goal:derived:claude.goal'],
    });

    expect(goalThenTask.primaryItemId).toBe('task:active');
    expect(taskThenGoal.primaryItemId).toBe('task:active');
  });

  it('drops the omitted total once no source reports one and keeps it for a source that says nothing about it', () => {
    const existing = { v: 1, backendId: 'claude', updatedAt: 5, items: [],
      truncated: { reason: 'item_limit', omittedCount: 4 }, sourceTruncations: { tasks: { reason: 'item_limit', omittedCount: 4 } } } as const;
    const nextOwned = { v: 1, backendId: 'claude', updatedAt: 6, items: [] } as const;

    expect(mergeSessionWorkStateV1({ existing, nextOwned: { ...nextOwned, sourceTruncations: {} } }).truncated).toBeUndefined();
    const other = { reason: 'provider_limit', omittedCount: 2 } as const;
    expect(mergeSessionWorkStateV1({ existing, nextOwned: { ...nextOwned, truncated: other, sourceTruncations: { goals: other } } }).truncated)
      .toEqual(other);
    expect(mergeSessionWorkStateV1({ existing, nextOwned }).truncated).toEqual(existing.truncated);
  });
});

describe('Happier Goal conditions on native Goals', () => {
  const condition = {
    id: 'check',
    name: 'Restore service',
    kind: 'qualitative',
    words: 'The service returns a successful response.',
    mustStay: false,
    proof: 'self',
  } as const;
  const goal = {
    id: 'goal:codex:main',
    kind: 'goal',
    origin: 'vendor',
    status: 'active',
    title: 'Restore service',
    updatedAt: 1,
  } as const;
  const snapshot = { v: 1, backendId: 'codex', updatedAt: 1 } as const;

  it('keeps Happier conditions when a native writer pauses or changes the sentence', () => {
    const saved = mergeSessionWorkStateV1({
      existing: undefined,
      nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition] }] },
    });
    const paused = mergeSessionWorkStateV1({
      existing: saved,
      nextOwned: { ...snapshot, items: [{ ...goal, status: 'paused', updatedAt: 2 }] },
    });
    const edited = mergeSessionWorkStateV1({
      existing: paused,
      nextOwned: { ...snapshot, items: [{ ...goal, title: 'Restore both services', updatedAt: 3 }] },
    });
    expect(paused.items[0]).toMatchObject({ conditions: [condition], revision: saved.items[0]?.revision });
    expect(edited.items[0]?.conditions).toEqual([condition]);
    expect(edited.items[0]?.revision).not.toEqual(saved.items[0]?.revision);
    const cleared = mergeSessionWorkStateV1({
      existing: edited,
      nextOwned: { ...snapshot, items: [] },
      ownedItemIds: [goal.id],
    });
    expect(cleared.items).toEqual([]);
  });

  it('accepts a conditionless native completion of a new sentence and reopens it on a rebase', () => {
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {},
      nextOwned: { ...snapshot, items: [{ ...goal, status: 'complete', completedAt: 1 }] },
    });
    const native = mergeSessionWorkStateMetadataV1({
      metadata: initial,
      nextOwned: { ...snapshot, updatedAt: 2, items: [
        { ...goal, title: 'Restore both services', status: 'complete', completedAt: 2, updatedAt: 2 },
      ] },
    });
    const changed = native.sessionWorkStateV1.items[0];
    expect(changed).toMatchObject({ title: 'Restore both services', status: 'complete', completedAt: 2 });
    expect(changed?.revision).not.toBe(initial.sessionWorkStateV1.items[0]?.revision);
    const candidate = readSessionWorkStateV1FromMetadata(native);
    if (!candidate) throw new Error('Native publication was not merged');
    const rebased = rebaseSessionWorkStateGoalConditionsV1(candidate, readSessionWorkStateV1FromMetadata(initial));
    expect(rebased.items[0]).toMatchObject({ title: 'Restore both services', status: 'active' });
    expect(rebased.items[0]).not.toHaveProperty('completedAt');
    const resumed = mergeSessionWorkStateMetadataV1({
      metadata: native,
      nextOwned: { ...snapshot, updatedAt: 3, items: [{ ...goal, title: 'Restore both services', updatedAt: 3 }] },
    });
    expect(resumed.sessionWorkStateV1.items[0]).toMatchObject({ status: 'active' });
  });

  it.each([{ conditions: [] }, { conditions: [condition] }])(
    'reopens a completed managed Goal when its sentence changes with conditions $conditions',
    ({ conditions }) => {
      const managed = { ...goal, origin: 'happier', conditions } as const;
      const initial = mergeSessionWorkStateMetadataV1({ metadata: {}, nextOwned: { ...snapshot, items: [managed] } });
      const manual = completeSessionGoalByPersonV1(initial, initial.sessionWorkStateV1.items[0]?.revision ?? null, 2);
      if (!manual.ok || !manual.workState) throw new Error('Manual Goal completion failed');
      const completed = manual.workState.items[0]!;
      const changed = mergeSessionWorkStateMetadataV1({
        metadata: manual.metadata,
        nextOwned: { ...snapshot, updatedAt: 3, items: [{ ...completed, title: 'Restore both services', updatedAt: 3 }] },
      }).sessionWorkStateV1.items[0];
      expect(changed).toMatchObject({ title: 'Restore both services', status: 'active', conditions });
      expect(changed).not.toHaveProperty('completedAt');
      expect(changed?.revision).not.toBe(completed.revision);
    },
  );

  it('holds an unattended managed completion rebased onto newly saved conditions', () => {
    const managed = { ...goal, origin: 'happier' } as const;
    const initial = mergeSessionWorkStateMetadataV1({ metadata: {}, nextOwned: { ...snapshot, items: [managed] } });
    const candidate = mergeSessionWorkStateV1({ existing: initial.sessionWorkStateV1,
      nextOwned: { ...snapshot, updatedAt: 2, items: [{ ...managed, status: 'complete', completedAt: 2, updatedAt: 2 }] },
    });
    expect(candidate.items[0]).toMatchObject({ status: 'complete' });
    const edited = writeSessionGoalConditionFieldsV1(initial, { conditions: [condition] }, 3);
    if (!edited.ok) throw new Error('Goal scope edit failed');
    const replayed = rebaseSessionWorkStateGoalConditionsV1(candidate, edited.workState);
    expect(replayed.items[0]).toMatchObject({ status: 'active', conditions: [condition], revision: edited.workState?.items[0]?.revision });
    expect(replayed.items[0]).not.toHaveProperty('completedAt');
    expect(replayed.items[0]).not.toHaveProperty('providerStatus');
  });

  it('holds a provider claim open until current evidence settles the Goal', () => {
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition], status: 'paused' }] },
    });
    const providerComplete = { ...goal, updatedAt: 2, status: 'complete', completedAt: 2 } as const;
    const claimed = mergeSessionWorkStateMetadataV1({
      metadata: initial, nextOwned: { ...snapshot, updatedAt: 2, items: [providerComplete] },
    });
    const item = claimed.sessionWorkStateV1.items[0]!;
    expect(item).toMatchObject({ status: 'paused', providerStatus: 'complete' });
    expect(item).not.toHaveProperty('completedAt');
    const revision = item.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const answer = withCheckedCondition({ conditionId: condition.id, revision,
      invocation: { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' }, verdict: 'met' }, condition);
    const batch = { goalId: goal.id, revision, answers: [answer] };
    const resumed = mergeSessionWorkStateMetadataV1({
      metadata: claimed, nextOwned: { ...snapshot, updatedAt: 3, items: [{ ...goal, updatedAt: 3 }] },
    });
    expect(resumed.sessionWorkStateV1.items[0]).toMatchObject({ status: 'active' });
    expect(resumed.sessionWorkStateV1.items[0]).not.toHaveProperty('providerStatus');
    const checkedAfterResume = writeSessionGoalCheckAnswersV1(resumed, batch, 4);
    expect(checkedAfterResume.ok && checkedAfterResume.workState?.items[0]?.status).toBe('active');

    const cancelled = mergeSessionWorkStateMetadataV1({
      metadata: claimed,
      nextOwned: { ...snapshot, updatedAt: 3, items: [{ ...goal, status: 'cancelled', completedAt: 3, updatedAt: 3 }] },
    });
    expect(cancelled.sessionWorkStateV1.items[0]).toMatchObject({ status: 'cancelled', completedAt: 3 });
    expect(cancelled.sessionWorkStateV1.items[0]).not.toHaveProperty('providerStatus');

    const edited = writeSessionGoalConditionFieldsV1(claimed, {
      conditions: [{ ...condition, words: 'The service recovers from timeout.' }],
    }, 3);
    expect(edited.ok && edited.workState?.items[0]).not.toHaveProperty('providerStatus');
    if (!edited.ok) throw new Error('Goal scope edit failed');
    const replayed = rebaseSessionWorkStateGoalConditionsV1(claimed.sessionWorkStateV1, edited.workState);
    expect(replayed.items[0]).toMatchObject({ status: 'paused', revision: edited.workState?.items[0]?.revision });
    expect(replayed.items[0]).not.toHaveProperty('providerStatus');

    const checked = writeSessionGoalCheckAnswersV1(claimed, batch, 4);
    expect(checked.ok && checked.workState?.items[0]).toMatchObject({
      status: 'complete', providerStatus: 'complete', completedAt: 4,
    });
    if (!checked.ok) throw new Error('Goal check failed');
    const refreshed = mergeSessionWorkStateMetadataV1({
      metadata: checked.metadata,
      nextOwned: { ...snapshot, updatedAt: 5, items: [{ ...goal, status: 'complete', updatedAt: 5 }] },
    });
    expect(refreshed.sessionWorkStateV1.items[0]).toMatchObject({
      status: 'complete', providerStatus: 'complete', completedAt: 4,
    });

    const resumedAfterCompletion = mergeSessionWorkStateMetadataV1({
      metadata: refreshed,
      nextOwned: { ...snapshot, updatedAt: 6, items: [{ ...goal, updatedAt: 6 }] },
    });
    expect(resumedAfterCompletion.sessionWorkStateV1.items[0]).toMatchObject({ status: 'active' });
    expect(resumedAfterCompletion.sessionWorkStateV1.items[0]).not.toHaveProperty('providerStatus');
  });

  it.each(['before', 'after'] as const)(
    'keeps a person’s Finish when met evidence arrives %s their Finish and the provider resumes',
    (checkOrder) => {
      const active = { ...goal, createdAt: 1, conditions: [condition] };
      const initial = mergeSessionWorkStateMetadataV1({ metadata: {}, nextOwned: { ...snapshot, items: [active] } });
      const revision = initial.sessionWorkStateV1.items[0]?.revision;
      if (!revision) throw new Error('Goal without a revision');
      const answer = withCheckedCondition({ conditionId: condition.id, revision,
        invocation: { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' }, verdict: 'met' }, condition);
      const batch = { goalId: goal.id, revision, answers: [answer] };

      // In the second order the person finishes over a provider claim held open by the condition.
      const prerequisite = checkOrder === 'before'
        ? writeSessionGoalCheckAnswersV1(initial, batch, 2)
        : { ok: true as const, metadata: mergeSessionWorkStateMetadataV1({
          metadata: initial,
          nextOwned: { ...snapshot, updatedAt: 2, items: [{ ...active, status: 'complete', updatedAt: 2 }] },
        }) };
      if (!prerequisite.ok) throw new Error('Goal setup did not save');
      const manual = completeSessionGoalByPersonV1(prerequisite.metadata, revision, 3);
      if (!manual.ok) throw new Error('Manual Goal completion failed');
      const checked = checkOrder === 'before'
        ? manual
        : writeSessionGoalCheckAnswersV1(manual.metadata, batch, 4);
      if (!checked.ok) throw new Error('Goal check failed');
      const refresh = (metadata: Record<string, unknown>, status: 'active' | 'complete', updatedAt: number) =>
        mergeSessionWorkStateMetadataV1({
          metadata,
          nextOwned: { ...snapshot, updatedAt, items: [{ ...active, status, updatedAt }] },
        });
      const refreshed = refresh(checked.metadata, 'active', 5);
      const completedThenResumed = refresh(refresh(refreshed, 'complete', 6), 'active', 7);
      for (const result of [refreshed, completedThenResumed]) {
        expect(result.sessionWorkStateV1.items[0]).toMatchObject({
          status: 'complete', completedAt: 3, revision, conditionAnswers: [answer],
        });
      }
    },
  );

  describe('with a condition that a Review answers', () => {
    const reviewed = { ...condition, id: 'review', proof: 'independent',
      source: { kind: 'review', round: { reviewId: 'review-1', roundOrdinal: 1 } } } as const;
    const start = () => {
      const metadata = mergeSessionWorkStateMetadataV1({
        metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition, reviewed] }] },
      });
      const revision = metadata.sessionWorkStateV1.items[0]?.revision;
      if (typeof revision !== 'string') throw new Error('Goal without a revision');
      const answer = withCheckedCondition({ conditionId: condition.id, revision,
        invocation: { runId: 'run', invocationRecordId: 'check', invocationAttempt: '0' }, verdict: 'met' }, condition);
      return { metadata, revision, batch: { goalId: goal.id, revision, answers: [answer] } };
    };

    it('still names its Review when the stored Goal is read again', () => {
      const { metadata } = start();
      expect(createStoredReadSchema(SessionWorkStateV1Schema).parse(metadata.sessionWorkStateV1).items[0]?.conditions)
        .toEqual([condition, reviewed]);
    });

    it('finishes only when the saved answers and the freshly read Review both hold', () => {
      const { metadata, revision, batch } = start();
      expect(completeSessionGoalWithReviewsV1(metadata, revision, ['review'], 2))
        .toEqual({ ok: false, errorCode: 'goal_conditions_open' });
      const checked = writeSessionGoalCheckAnswersV1(metadata, batch, 2);
      if (!checked.ok) throw new Error('Goal check failed');
      expect(completeSessionGoalWithReviewsV1(checked.metadata, revision, [], 3))
        .toEqual({ ok: false, errorCode: 'goal_conditions_open' });
      // Naming the other condition can't stand in for its own answer or for the Review.
      expect(completeSessionGoalWithReviewsV1(checked.metadata, revision, ['check'], 3))
        .toEqual({ ok: false, errorCode: 'goal_conditions_open' });
      expect(completeSessionGoalWithReviewsV1(checked.metadata, 'older', ['review'], 3))
        .toEqual({ ok: false, errorCode: 'goal_revision_conflict' });
      const finished = completeSessionGoalWithReviewsV1(checked.metadata, revision, ['review'], 3);
      expect(finished.ok && finished.workState?.items[0]).toMatchObject({ status: 'complete', completedAt: 3 });
    });

    it('settles a waiting claim of the Agent with the Review the check has read, also when no answer is new', () => {
      const { metadata, batch } = start();
      const claimed = mergeSessionWorkStateMetadataV1({ metadata,
        nextOwned: { ...snapshot, updatedAt: 2, items: [{ ...goal, updatedAt: 2, status: 'complete', completedAt: 2 }] } });
      const unread = writeSessionGoalCheckAnswersV1(claimed, batch, 3);
      if (!unread.ok) throw new Error('Goal check failed');
      expect(unread.workState?.items[0]).toMatchObject({ status: 'active', providerStatus: 'complete' });
      for (const before of [claimed, unread.metadata]) {
        const read = writeSessionGoalCheckAnswersV1(before, { ...batch, metReviewConditionIds: ['review'] }, 4);
        expect(read.ok && read.workState?.items[0]).toMatchObject({ status: 'complete', completedAt: 4 });
        const late = writeSessionGoalCheckAnswersV1(before, { ...batch, metReviewConditionIds: ['review'], triggerChanged: true }, 4);
        expect(late.ok && late.workState?.items[0]?.status).toBe('active');
      }
      // Without a claim the Goal stays open: a check may still wait for its second opinion.
      const unclaimed = writeSessionGoalCheckAnswersV1(metadata, { ...batch, metReviewConditionIds: ['review'] }, 4);
      expect(unclaimed.ok && unclaimed.workState?.items[0]?.status).toBe('active');
    });
  });

  it('keeps a person’s standing through a usage refresh and reopens when native starts a new Goal', () => {
    const active = { ...goal, createdAt: 1, conditions: [condition] };
    const initial = mergeSessionWorkStateMetadataV1({ metadata: {}, nextOwned: { ...snapshot, items: [active] } });
    const manual = completeSessionGoalByPersonV1(initial, initial.sessionWorkStateV1.items[0]?.revision ?? null, 2);
    if (!manual.ok) throw new Error('Manual Goal completion failed');
    const refreshed = mergeSessionWorkStateMetadataV1({ metadata: manual.metadata,
      nextOwned: { ...snapshot, updatedAt: 3, items: [{ ...goal, createdAt: 1, updatedAt: 3, tokensUsed: 20 }] },
    });
    expect(refreshed.sessionWorkStateV1.items[0]).toMatchObject({ status: 'complete', completedAt: 2, tokensUsed: 20 });
    const replayed = rebaseSessionWorkStateGoalConditionsV1(refreshed.sessionWorkStateV1, manual.workState);
    expect(replayed.items[0]).toMatchObject({ status: 'complete', completedAt: 2, tokensUsed: 20 });
    expect(replayed.items[0]).not.toHaveProperty('providerStatus');

    const reopened = mergeSessionWorkStateMetadataV1({ metadata: refreshed,
      nextOwned: { ...snapshot, updatedAt: 4, items: [{ ...goal, createdAt: 4, updatedAt: 4 }] },
    });
    expect(reopened.sessionWorkStateV1.items[0]).toMatchObject({ status: 'active', createdAt: 4, conditions: [condition] });
    expect(reopened.sessionWorkStateV1.items[0]).not.toHaveProperty('completedAt');
    expect(reopened.sessionWorkStateV1.items[0]).not.toHaveProperty('providerStatus');
  });

  it('advances the revision once for an edited condition and keeps it on an identical retry', () => {
    const initial = mergeSessionWorkStateV1({
      existing: undefined,
      nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition] }] },
    });
    const nextOwned = {
      ...snapshot,
      items: [{ ...goal, conditions: [{ ...condition, words: 'Both services return successful responses.' }] }],
    };
    const edited = mergeSessionWorkStateV1({ existing: initial, nextOwned });
    const retried = mergeSessionWorkStateV1({ existing: edited, nextOwned });
    expect(edited.items[0]?.revision).not.toEqual(initial.items[0]?.revision);
    expect(retried).toEqual(edited);
  });

  it('archives each replaced person answer and reopens the condition when Yes changes to No', () => {
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [{ ...condition, proof: 'person' }] }] },
    });
    const revision = initial.sessionWorkStateV1.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const first = { conditionId: condition.id, revision, accountId: 'first-person', answeredAt: 2, answer: 'yes' } as const;
    const second = { ...first, accountId: 'second-person', answeredAt: 3, answer: 'no' } as const;
    const third = { ...first, answeredAt: 4 } as const;
    const yes = writeSessionGoalConditionFieldsV1(initial, { conditionAnswer: first }, 2);
    if (!yes.ok) throw new Error(yes.errorCode);
    expect(readSessionGoalMutationRefusalV1(yes.workState, revision, { status: 'complete' })).toBeUndefined();
    const no = writeSessionGoalConditionFieldsV1(yes.metadata, { conditionAnswer: second }, 3);
    if (!no.ok) throw new Error(no.errorCode);
    expect(readSessionGoalMutationRefusalV1(no.workState, revision, { status: 'complete' })).toBe('goal_conditions_open');
    expect(no.workState?.items[0]?.conditionAnswers).toMatchObject([
      { conditionId: condition.id, verdict: 'not_met', person: { accountId: 'second-person', answeredAt: 3, answer: 'no' } },
    ]);
    const answeredAgain = writeSessionGoalConditionFieldsV1(no.metadata, { conditionAnswer: third }, 4);
    if (!answeredAgain.ok) throw new Error(answeredAgain.errorCode);
    expect(answeredAgain.workState?.items[0]?.conditionHistory).toMatchObject([
      { changedAt: 3, answer: { conditionId: condition.id, person: { accountId: 'first-person', answeredAt: 2, answer: 'yes' } } },
      { changedAt: 4, answer: { conditionId: condition.id, person: { accountId: 'second-person', answeredAt: 3, answer: 'no' } } },
    ]);
  });

  it('reaches the Goal with the last yes of a person, and opens it again when they take it back', () => {
    const looked = { ...condition, id: 'looked', proof: 'person' } as const;
    const active = { ...goal, createdAt: 1, conditions: [condition, looked] };
    const initial = mergeSessionWorkStateMetadataV1({ metadata: {}, nextOwned: { ...snapshot, items: [active] } });
    const at = (state: { workState?: unknown; metadata: Record<string, unknown> }) =>
      readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(state.metadata))!;
    const revision = at({ metadata: initial }).revision!;
    const check = (rev: string, verdict: 'met' | 'not_met', record: string) => withCheckedCondition({ conditionId: condition.id, revision: rev,
      invocation: { runId: 'run', invocationRecordId: record, invocationAttempt: '0' }, verdict }, condition);
    const publish = (metadata: Record<string, unknown>, answer: ReturnType<typeof check>, now: number) => {
      const saved = writeSessionGoalCheckAnswersV1(metadata, { goalId: goal.id, revision: answer.revision, answers: [answer] }, now);
      if (!saved.ok) throw new Error(saved.errorCode);
      return saved;
    };
    const say = (metadata: Record<string, unknown>, rev: string, answer: 'yes' | 'no', now: number) =>
      writeSessionGoalConditionFieldsV1(metadata, { conditionAnswer: { conditionId: looked.id, revision: rev, accountId: 'person', answeredAt: now, answer } }, now);
    const saved = (result: ReturnType<typeof say>) => {
      if (!result.ok) throw new Error(result.errorCode);
      return result;
    };

    // Another condition doesn't hold, or was only said to hold before the Goal was changed: the yes alone isn't enough.
    const wrong = publish(initial, check(revision, 'not_met', 'one'), 2);
    expect(at(saved(say(wrong.metadata, revision, 'yes', 3))).status).toBe('active');
    const met = publish(initial, check(revision, 'met', 'one'), 2);
    const edited = saved(writeSessionGoalConditionFieldsV1(met.metadata, { conditions: [condition, { ...looked, words: 'Both of them.' }] }, 3));
    const kept = saved(say(edited.metadata, at(edited).revision!, 'yes', 4));
    expect(at(kept)).toMatchObject({ status: 'active', conditionAnswers: [{ conditionId: condition.id, revision }, { conditionId: looked.id }] });
    // What a check finds afterwards never reaches a Goal by itself, and a yes for an earlier wording is refused.
    expect(at(publish(kept.metadata, check(at(kept).revision!, 'met', 'two'), 5)).status).toBe('active');
    expect(say(edited.metadata, revision, 'yes', 4)).toMatchObject({ ok: false, errorCode: 'goal_revision_conflict' });

    const reached = saved(say(met.metadata, revision, 'yes', 4));
    expect(at(reached)).toMatchObject({ status: 'complete', completedAt: 4, revision });
    // The Agent's own Goal may still be reported open for a moment.
    const late = mergeSessionWorkStateMetadataV1({ metadata: reached.metadata,
      nextOwned: { ...snapshot, updatedAt: 5, items: [{ ...goal, createdAt: 1, updatedAt: 5 }] } });
    expect(at({ metadata: late })).toMatchObject({ status: 'complete', completedAt: 4 });

    const back = saved(say(late, revision, 'no', 6));
    expect(at(back)).toMatchObject({ status: 'active' });
    expect(at(back)).not.toHaveProperty('completedAt');
  });

  it('preserves the retained measurement for the answered condition and its sibling', () => {
    const measure = { id: 'latency', name: 'Latency', kind: 'measure', measure: 'responseDuration', subject: 'Primary service',
      target: '2', comparator: 'lt', unit: 'seconds', precision: 1, proof: 'person', mustStay: false } as const;
    const sibling = { ...measure, id: 'sibling-latency', subject: 'Secondary service', proof: 'self' } as const;
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [measure, sibling] }] },
    });
    const revision = initial.sessionWorkStateV1.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const invocation = { runId: 'run-1', invocationRecordId: 'measure-1', invocationAttempt: '1' };
    const receipts = [measure, sibling].map((item) => withCheckedCondition({
      conditionId: item.id, revision, invocation, verdict: 'met', value: { value: 1.8, unit: 'seconds', period: { from: 1, to: 2 } },
    }, item));
    const measured = writeSessionGoalCheckAnswersV1(initial, { goalId: goal.id, revision, answers: receipts }, 2);
    if (!measured.ok) throw new Error(measured.errorCode);
    const answered = writeSessionGoalConditionFieldsV1(measured.metadata, {
      conditionAnswer: { conditionId: measure.id, revision, accountId: 'person', answeredAt: 3, answer: 'yes' },
    }, 3);
    if (!answered.ok) throw new Error(answered.errorCode);
    expect(answered.workState?.items[0]?.conditionAnswers).toEqual([
      ...receipts, expect.objectContaining({ conditionId: measure.id, person: { accountId: 'person', answeredAt: 3, answer: 'yes' } }),
    ]);
    expect(readSessionGoalMutationRefusalV1(answered.workState, revision, { status: 'complete' })).toBe('goal_conditions_open');
  });

  it.each(['hidden', 'skipped', 'cancelled'] as const)(
    'reopens 33 of 34 after a case is %s and preserves that scope when reassessed at 33 of 33',
    disposition => {
      const caseIds = Array.from({ length: 34 }, (_, index) => `service-${index + 1}`);
      const suite = { ...condition, proof: 'self' as const, caseIds };
      const initial = mergeSessionWorkStateMetadataV1({
        metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [suite] }] },
      });
      const revision = initial.sessionWorkStateV1.items[0]?.revision;
      if (!revision) throw new Error('Goal without a revision');
      const basis = { revision: 'checked-commit', environment: 'test-env', runner: 'test-runner' };
      const address = (id: string) => ({ runId: 'check-run', invocationRecordId: id, invocationAttempt: '1' });
      const check = (scope: typeof suite, checkedRevision: string, checkedAt: string, omitted?: typeof disposition) => {
        const selections = scope.caseIds.map(caseId => ({ conditionId: suite.id, caseId, invocation: address(caseId) }));
        const evidence = selections.flatMap(({ conditionId, caseId, invocation }): WorkflowGoalEvidenceV1[] => {
          if (omitted && caseId === caseIds[33]) {
            return omitted === 'hidden' ? [] : [{ conditionId, caseId, revision: checkedRevision, disposition: omitted }];
          }
          return [{ conditionId, caseId, revision: checkedRevision, observation: { source: { ...basis, invocation }, passed: true } }];
        });
        const verdict = evaluateWorkflowGoalV1({ conditions: [scope],
          expected: { revision: checkedRevision, basis, selections }, evidence }).conditions[0]!;
        return withCheckedCondition({
          conditionId: suite.id, revision: checkedRevision, invocation: address(checkedAt), verdict: verdict.status,
          ...(verdict.coverage ? { coverage: verdict.coverage } : {}),
        }, scope);
      };

      const original = check(suite, revision, 'original-assessment', disposition);
      const measured = writeSessionGoalCheckAnswersV1(initial, { goalId: goal.id, revision, answers: [original] }, 2);
      if (!measured.ok) throw new Error(measured.errorCode);
      expect(readSessionWorkStateV1FromMetadata(measured.metadata)?.items[0]?.conditionAnswers).toMatchObject([
        { verdict: 'not_known', coverage: { passed: 33, checked: 33, total: 34 } },
      ]);
      const reduced = { ...suite, caseIds: caseIds.slice(0, -1) };
      const reason = 'Service 34 was retired.';
      const edited = writeSessionGoalConditionFieldsV1(measured.metadata, {
        conditions: [reduced], expectedRevision: revision, conditionChangeReason: reason,
      }, 3);
      if (!edited.ok) throw new Error(edited.errorCode);
      const reopened = readSessionWorkStateV1FromMetadata(edited.metadata)?.items[0];
      if (!reopened?.revision) throw new Error('Edited Goal without a revision');
      expect(reopened.revision).not.toBe(revision);
      expect(reopened.conditionAnswers ?? []).toEqual([]);
      const late = writeSessionGoalCheckAnswersV1(edited.metadata, {
        goalId: goal.id, revision, answers: [check(suite, revision, 'late-assessment')],
      }, 4);
      if (!late.ok) throw new Error(late.errorCode);
      expect(late.current).toBe(false);
      expect(late.workState?.items[0]?.conditionAnswers ?? []).toEqual([]);
      const fresh = writeSessionGoalCheckAnswersV1(late.metadata, {
        goalId: goal.id, revision: reopened.revision, answers: [check(reduced, reopened.revision, 'fresh-assessment')],
      }, 5);
      if (!fresh.ok) throw new Error(fresh.errorCode);
      const result = readSessionWorkStateV1FromMetadata(fresh.metadata)?.items[0];
      expect(result?.conditionAnswers).toMatchObject([
        { verdict: 'met', condition: { caseIds: reduced.caseIds }, coverage: { passed: 33, checked: 33, total: 33 } },
      ]);
      expect(result?.conditionHistory).toMatchObject([
        { reason, answer: { condition: { caseIds }, coverage: { passed: 33, checked: 33, total: 34 } } },
        { answer: { condition: { caseIds }, coverage: { passed: 34, checked: 34, total: 34 } } },
      ]);
    },
  );

  it('requires a reason to narrow a fixed suite and keeps its original cases before the first answer', () => {
    const suite = { ...condition, caseIds: ['alpha', 'beta'] };
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [suite] }] },
    });
    const work = readSessionWorkStateV1FromMetadata(initial);
    const revision = work?.items[0]?.revision;
    if (!revision) throw new Error('Goal without a revision');
    const conditions = [{ ...suite, caseIds: ['alpha'] }];
    expect(readSessionGoalMutationRefusalV1(work, revision, { conditions })).toBe('invalid_parameters');
    expect(writeSessionGoalConditionFieldsV1(initial, { conditions, expectedRevision: revision }, 3))
      .toEqual({ ok: false, errorCode: 'invalid_parameters' });
    expect(settleSessionGoalEditV1(initial, { conditions, expectedRevision: revision }, () => {
      if (!work) throw new Error('Goal without work state');
      return work;
    })).toEqual({ metadata: initial, result: { ok: false, errorCode: 'invalid_parameters' } });


    const reason = 'Beta was retired.';
    expect(readSessionGoalMutationRefusalV1(work, revision, { conditions, conditionChangeReason: reason })).toBeUndefined();
    const edited = writeSessionGoalConditionFieldsV1(initial, {
      conditions, conditionChangeReason: reason, expectedRevision: revision,
    }, 3);
    if (!edited.ok) throw new Error(edited.errorCode);
    expect(readSessionWorkStateV1FromMetadata(edited.metadata)?.items[0]?.conditionHistory).toMatchObject([
      { conditionId: suite.id, condition: { caseIds: suite.caseIds }, reason },
    ]);
  });

  it('archives the answer of an edited condition and the removed unchecked one with the supplied reason, and keeps the others', () => {
    const other = { id: 'latency', name: 'Latency', kind: 'measure', measure: 'responseDuration', subject: 'Primary service',
      target: '30', comparator: 'lte', unit: 'seconds', precision: 0, proof: 'self', mustStay: false } as const;
    const unchecked = { ...condition, id: 'replica', name: 'Restore the replica', words: 'The replica accepts writes.' };
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition, other, unchecked] }] },
    });
    const revision = initial.sessionWorkStateV1.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const invocation = { runId: 'run-1', invocationRecordId: 'invoke-1', invocationAttempt: '1' };
    const savedAnswer = withCheckedCondition({ conditionId: condition.id, revision, invocation, verdict: 'met' }, condition);
    const savedOtherAnswer = withCheckedCondition({ conditionId: other.id, revision, invocation, verdict: 'not_met',
      value: { value: 34, unit: 'seconds', period: { from: 1, to: 2 } } }, other);
    const batch = { goalId: goal.id, revision, answers: [savedAnswer, savedOtherAnswer] };
    const both = writeSessionGoalCheckAnswersV1(initial, batch, 3);
    if (!both.ok) throw new Error(both.errorCode);
    expect(both.workState?.items[0]?.conditionAnswers).toEqual([savedAnswer, savedOtherAnswer]);
    expect(writeSessionGoalCheckAnswersV1(both.metadata, batch, 4)).toEqual(both);
    const edit = writeSessionGoalConditionFieldsV1(both.metadata, {
      conditions: [{ ...condition, words: 'Both services return successful responses.' }, other],
      conditionChangeReason: 'Include the second service.',
    }, 5);
    if (!edit.ok) throw new Error(edit.errorCode);
    expect(edit.workState?.items[0]).toMatchObject({
      conditionHistory: [
        { answer: savedAnswer, changedAt: 5, reason: 'Include the second service.' },
        { conditionId: unchecked.id, condition: { kind: 'qualitative', name: unchecked.name, words: unchecked.words },
          changedAt: 5, reason: 'Include the second service.' },
      ],
    });
    expect(edit.workState?.items[0]?.conditionAnswers).toEqual([savedOtherAnswer]);
    expect(edit.workState?.items[0]?.revision).not.toEqual(revision);
    const replay = writeSessionGoalCheckAnswersV1(edit.metadata, batch, 6);
    if (!replay.ok) throw new Error(replay.errorCode);
    expect(replay.current).toBe(false);
    expect(replay.metadata).toBe(edit.metadata);
  });

  it.each(['sentence', 'condition list'] as const)('keeps the previous answer through a change to the %s and a new check', change => {
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition] }] },
    });
    const revision = initial.sessionWorkStateV1.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const invocation = { runId: 'run-1', invocationRecordId: 'invoke-1', invocationAttempt: '1' };
    const answer = withCheckedCondition({ conditionId: condition.id, revision, invocation, verdict: 'met' }, condition);
    const batch = { goalId: goal.id, revision, answers: [answer] };
    const answered = writeSessionGoalCheckAnswersV1(initial, batch, 2);
    if (!answered.ok) throw new Error(answered.errorCode);
    const editedItem = change === 'sentence'
      ? { ...goal, title: 'Restore both services', updatedAt: 3 }
      : { ...goal, conditions: [condition, { ...condition, id: 'replica', name: 'Restore the replica' }], updatedAt: 3 };
    const edited = mergeSessionWorkStateMetadataV1({
      metadata: answered.metadata, nextOwned: { ...snapshot, updatedAt: 3, items: [editedItem] },
    });
    const nextRevision = edited.sessionWorkStateV1.items[0]?.revision;
    if (typeof nextRevision !== 'string') throw new Error('Goal without a revision');
    expect(nextRevision).not.toEqual(revision);
    const nextAnswer = { ...answer, revision: nextRevision, verdict: 'not_met' as const,
      invocation: { ...invocation, invocationAttempt: '2' } };
    const rechecked = writeSessionGoalCheckAnswersV1(edited, { goalId: goal.id, revision: nextRevision, answers: [nextAnswer] }, 4);
    if (!rechecked.ok) throw new Error(rechecked.errorCode);
    expect(rechecked.workState?.items[0]?.conditionAnswers).toEqual([nextAnswer]);
    // A new sentence ends the answer at once; an unchanged condition keeps it until the next check replaces it.
    expect(rechecked.workState?.items[0]?.conditionHistory).toEqual([{ answer, changedAt: change === 'sentence' ? 3 : 4 }]);
  });

  it('keeps the answers of untouched conditions through two edits, without counting them, and ends each in the history once', () => {
    const third = { ...condition, id: 'replica', name: 'Restore the replica', words: 'The replica accepts writes.' };
    const looked = { ...condition, id: 'looked', name: 'The page looks right', words: 'Nothing overlaps.', proof: 'person' as const };
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition, looked, third] }] },
    });
    const first = initial.sessionWorkStateV1.items[0]?.revision;
    if (typeof first !== 'string') throw new Error('Goal without a revision');
    const invocation = { runId: 'run-1', invocationRecordId: 'invoke-1', invocationAttempt: '1' };
    const checked = withCheckedCondition({ conditionId: condition.id, revision: first, invocation, verdict: 'met' }, condition);
    const thirdChecked = withCheckedCondition({ conditionId: third.id, revision: first, invocation, verdict: 'not_met' }, third);
    const answered = writeSessionGoalCheckAnswersV1(initial, { goalId: goal.id, revision: first, answers: [checked, thirdChecked] }, 2);
    if (!answered.ok) throw new Error(answered.errorCode);
    const person = { conditionId: looked.id, accountId: 'first-person', answeredAt: 3, answer: 'yes' } as const;
    const said = writeSessionGoalConditionFieldsV1(answered.metadata, { conditionAnswer: { ...person, revision: first } }, 3);
    if (!said.ok) throw new Error(said.errorCode);

    const left = writeSessionGoalConditionFieldsV1(said.metadata, { conditions: [condition, looked] }, 4);
    if (!left.ok) throw new Error(left.errorCode);
    const fourth = { ...third, id: 'backup', name: 'The backup runs' };
    const twice = writeSessionGoalConditionFieldsV1(left.metadata, { conditions: [condition, looked, fourth] }, 5);
    if (!twice.ok) throw new Error(twice.errorCode);
    const alone = writeSessionGoalConditionFieldsV1(twice.metadata, { conditions: [condition, looked] }, 6);
    if (!alone.ok) throw new Error(alone.errorCode);
    const kept = alone.workState?.items[0];
    expect(kept?.conditionAnswers).toEqual([checked, expect.objectContaining({ conditionId: looked.id, revision: first, verdict: 'met' })]);
    expect(kept?.conditionHistory).toMatchObject([
      { changedAt: 4, answer: thirdChecked }, { changedAt: 6, conditionId: fourth.id },
    ]);
    // Every line looks right, yet nobody has looked at the Goal as it reads now.
    expect(areSessionGoalConditionsMetV1(kept!)).toBe(false);
    expect(readSessionGoalMutationRefusalV1(alone.workState, kept!.revision, { status: 'complete' })).toBe('goal_conditions_open');

    const now = kept!.revision!;
    const rechecked = writeSessionGoalCheckAnswersV1(alone.metadata, { goalId: goal.id, revision: now,
      answers: [{ ...checked, revision: now, invocation: { ...invocation, invocationAttempt: '2' } }] }, 7);
    if (!rechecked.ok) throw new Error(rechecked.errorCode);
    expect(areSessionGoalConditionsMetV1(rechecked.workState!.items[0]!)).toBe(false);
    const saidAgain = writeSessionGoalConditionFieldsV1(rechecked.metadata, { conditionAnswer: { ...person, revision: now, answeredAt: 8 } }, 8);
    if (!saidAgain.ok) throw new Error(saidAgain.errorCode);
    const reached = saidAgain.workState!.items[0]!;
    expect(areSessionGoalConditionsMetV1(reached)).toBe(true);
    expect(reached.conditionAnswers?.map(answer => answer.revision)).toEqual([now, now]);
    expect(reached.conditionHistory?.map(entry => [entry.changedAt, entry.answer?.conditionId ?? entry.conditionId])).toEqual([
      [4, third.id], [6, fourth.id], [7, condition.id], [8, looked.id],
    ]);

    const renamed = mergeSessionWorkStateMetadataV1({ metadata: alone.metadata,
      nextOwned: { ...snapshot, updatedAt: 9, items: [{ ...goal, title: 'Restore both services', updatedAt: 9 }] } });
    expect(renamed.sessionWorkStateV1.items[0]?.conditionAnswers).toBeUndefined();
  });

  it('keeps the answers of the current Goal while an Agent reads its earlier Goals again', () => {
    const looked = { ...condition, proof: 'person' } as const;
    const other = { ...looked, id: 'other' };
    const initial = mergeSessionWorkStateMetadataV1({ metadata: {},
      nextOwned: { ...snapshot, items: [{ ...goal, createdAt: 20, updatedAt: 20, conditions: [looked, other] }] } });
    const answered = writeSessionGoalConditionFieldsV1(initial, { conditionAnswer: { conditionId: looked.id,
      revision: initial.sessionWorkStateV1.items[0]!.revision!, accountId: 'person', answeredAt: 25, answer: 'yes' } }, 25);
    if (!answered.ok) throw new Error(answered.errorCode);
    const before = readSessionWorkStatePrimaryGoalV1(readSessionWorkStateV1FromMetadata(answered.metadata));
    const report = (metadata: Record<string, unknown>, item: object) => mergeSessionWorkStateMetadataV1({ metadata,
      nextOwned: { ...snapshot, updatedAt: 30, items: [{ ...goal, updatedAt: 30, ...item }] } });

    const earlier = report(answered.metadata, { title: 'Clean up first', createdAt: 10, status: 'complete', completedAt: 15 });
    expect(earlier.sessionWorkStateV1.items[0]).toEqual(before);
    expect(report(earlier, { createdAt: 20 }).sessionWorkStateV1.items[0]).toEqual({ ...before, updatedAt: 30 });
    expect(report(earlier, { title: 'Another Goal', createdAt: 29 }).sessionWorkStateV1.items[0])
      .toMatchObject({ title: 'Another Goal', conditionHistory: [{ answer: { conditionId: looked.id } }] });
  });

  it('ends the conditions of a native Goal no later than the next sentence begins, when the Agent dates it', () => {
    const removedAt = (createdAt: number | undefined, title: string) => {
      const existing = mergeSessionWorkStateV1({ existing: undefined,
        nextOwned: { ...snapshot, items: [{ ...goal, createdAt: 1, conditions: [condition] }] } });
      // Claude and Codex report the Goal they took some time after it began.
      return mergeSessionWorkStateV1({ existing, nativeGoalPublication: true, nextOwned: { ...snapshot, updatedAt: 30, items: [{ ...goal, title,
        ...(createdAt === undefined ? {} : { createdAt }), updatedAt: 30, conditions: [] }] } }).items[0]?.conditionHistory;
    };
    expect(removedAt(20, 'Restore both services')).toMatchObject([{ conditionId: condition.id, changedAt: 20 }]);
    expect(removedAt(1, 'Restore both services')).toMatchObject([{ changedAt: 30 }]);
    expect(removedAt(undefined, 'Restore both services')).toMatchObject([{ changedAt: 30 }]);
    expect(removedAt(1, goal.title)).toMatchObject([{ changedAt: 30 }]);
  });

  it('does not republish a replayed invocation whose answer is still in the older current array', () => {
    const initial = mergeSessionWorkStateMetadataV1({
      metadata: {}, nextOwned: { ...snapshot, items: [{ ...goal, conditions: [condition] }] },
    });
    const revision = initial.sessionWorkStateV1.items[0]?.revision;
    if (typeof revision !== 'string') throw new Error('Goal without a revision');
    const invocation = { runId: 'run-1', invocationRecordId: 'invoke-1', invocationAttempt: '1' };
    const answer = withCheckedCondition({ conditionId: condition.id, revision, invocation, verdict: 'met' }, condition);
    const batch = { goalId: goal.id, revision, answers: [answer] };
    // A previous writer could advance the sentence revision while leaving this received answer in the current array.
    const retained = { sessionWorkStateV1: { ...snapshot, items: [{
      ...goal, title: 'Restore both services', revision: 'new-revision', conditions: [condition], conditionAnswers: [answer],
    }] } };
    const replay = writeSessionGoalCheckAnswersV1(retained, batch, 3);
    if (!replay.ok) throw new Error(replay.errorCode);
    expect(replay.current).toBe(false);
    expect(replay.metadata).toBe(retained);
  });
});
