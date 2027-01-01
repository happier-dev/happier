import { workspace, credentials, builtin, harness, firingGoalFixture, goalConditions, expectNativeGoalStanding } from './builtins.composed.testkit';
import axios from 'axios';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { SESSION_GOAL_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowRuntimeInterruption } from './coordinator';
import { createProductionWorkflowSessionContextReader } from './workflowSessionContext';
import type { ReadGoalReviewRound } from '@/session/goalControls/goalReviewCompletion';
import { type SessionGoalCheckBatchV1 } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateMerge';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { SessionGoalGetResponseV1Schema } from '@happier-dev/protocol/sessions/work/state/sessionWorkStateRpc';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each(['raw', 'fenced'])('checks first with %s Judge output, continues only from round two, completes the origin goal, and returns its recorded stop arm', async (encoding) => {
    const h = harness({ checks: [{ verdict: 'progress' }, { verdict: 'done' }],
      rawAgentOutput: (value) => encoding === 'fenced' ? `\`\`\`json\n${JSON.stringify(value)}\n\`\`\`` : JSON.stringify(value) });
    expect(await h.run(builtin('keep-going'))).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
  });

  it.each(['not_met', 'not_known', 'met'] as const)('settles managed and native Goal conditions with %s evidence', async verdict => {
    const conditionAnswers = [
      { conditionId: 'checkout-tests', verdict: 'met', reason: 'All four checkout tests passed.' },
      { conditionId: 'payments', verdict, reason: verdict === 'not_known' ? 'Payment tests were unavailable.' : 'The payment tests returned a result.' },
    ];
    const h = harness({
      happierGoal: true, goalConditions,
      checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value),
    });
    const saved = SessionGoalGetResponseV1Schema.parse(await h.saveGoal({
      objective: 'Finish the objective', conditions: goalConditions,
    })).workState;
    const run = await h.run(builtin('keep-going'), { maxRounds: 1 });
    const check = h.store.list().find(row => row.blockId === 'check' && row.lifecycle === 'completed');
    expect(check?.input?.input).toContainEqual(expect.objectContaining({
      goal: expect.objectContaining({ conditions: goalConditions }),
    }));
    expect(check?.result).toMatchObject({ conditionAnswers });
    expect(h.events).toEqual(['check']);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: verdict === 'met' ? 'complete' : 'active',
      conditionAnswers: conditionAnswers.map(answer => ({
        ...answer, revision: goal?.revision, invocation: {
          runId: check?.runId, invocationRecordId: check?.recordId, invocationAttempt: String(check?.attempt),
        },
      })),
    });
    expectNativeGoalStanding(saved, goal);
    expect(h.goals).toHaveLength(verdict === 'met' ? 1 : 0);
    expect(h.goalReceiptWrites).toBe(1);
    expect(run).toMatchObject({ state: 'succeeded', finalOutput: verdict === 'met'
      ? { kind: 'stop_condition', arm: 0 } : { kind: 'exhausted', rounds: 1 } });
  });

  it('keeps going until the Review its Goal names holds too, whatever the check says', async () => {
    const round = { reviewId: 'review', roundOrdinal: 1 };
    const reviewed = { id: 'reviewed', name: 'Reviewed', kind: 'qualitative', words: 'The Review is clear.', mustStay: true,
      proof: 'independent', source: { kind: 'review', round } } as const;
    const conditions = [goalConditions[0]!, reviewed];
    const source = { kind: 'pullRequest' as const, locator: { providerId: 'github', repository: 'acme/repo', number: 7, headOid: 'head' } };
    const reviewRound = (facts: Readonly<{ changesRequested: boolean }>): Awaited<ReturnType<ReadGoalReviewRound>> => ({
      address: round, admitted: true, subject: { source }, record: { reviewId: round.reviewId, rounds: [{ ordinal: 1, state: 'completed',
        reviewedHead: 'head', reviewerOutcomes: [], comparisonId: 'a'.repeat(64), comparisonCapture: {
          target: { kind: 'machine', machineId: 'machine' }, input: { cwd: '/repo', comparisonId: 'a'.repeat(64), source } } }] },
      facts: { roundOrdinal: 1, requiredRepliesSettled: true, hasOpenFinding: false, ...facts } });
    const readGoalReviewRound = vi.fn<ReadGoalReviewRound>()
      .mockResolvedValueOnce({ address: round, admitted: false, reason: 'permission_denied' })
      .mockResolvedValueOnce(reviewRound({ changesRequested: true }))
      .mockResolvedValue(reviewRound({ changesRequested: false }));
    // The Agent that checks claims the Review as well. Its word never counts for it.
    const check = { verdict: 'done', conditionAnswers: conditions.map(({ id }) => ({ conditionId: id, verdict: 'met', reason: 'Looks good.' })) };
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    const h = harness({ happierGoal: true, goalConditions: conditions, checks: [check, check, check],
      rawAgentOutput: value => JSON.stringify(value), beforeGoalCheckPublish: publish, readGoalReviewRound });
    await expect(h.run(builtin('keep-going'), { maxRounds: 4 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(h.events).toEqual(['check', 'continue', 'check', 'continue', 'check']);
    expect(publish.mock.calls.map(([batch]) => batch.metReviewConditionIds)).toEqual([undefined, undefined, [reviewed.id]]);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditions, conditionAnswers: [{ conditionId: goalConditions[0]!.id }] });
    // Only the round is read again; what it said is never kept as an answer.
    expect(goal?.conditionAnswers).toHaveLength(1);
  });

  it('retains the paid Goal check as progress when publication fails and publishes the next round', async () => {
    const condition = goalConditions[0]!;
    const conditionAnswers = [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }];
    const check = { verdict: 'done', conditionAnswers };
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>()
      .mockImplementationOnce(() => { throw new Error('Home unavailable'); });
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [check, check],
      rawAgentOutput: value => JSON.stringify(value), beforeGoalCheckPublish: publish });

    await expect(h.run(builtin('keep-going'), { maxRounds: 2 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    const completed = h.store.list().filter(row => row.blockId === 'check' && row.lifecycle === 'completed');
    expect(completed.map(row => row.result)).toEqual([
      { verdict: 'progress', conditionAnswers }, { verdict: 'done', conditionAnswers },
    ]);
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(h.goalReceiptWrites).toBe(1);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'complete', conditionAnswers: [{
      conditionId: condition.id, invocation: { invocationRecordId: completed[1]?.recordId },
    }] });
  });

  it('ends without another round when a person says the last condition holds while the check works', async () => {
    const looked = { ...goalConditions[1]!, id: 'looked', proof: 'person' as const };
    const conditionAnswers = [{ conditionId: goalConditions[0]!.id, verdict: 'met', reason: 'The tests passed.' }];
    let rounds = 0;
    const h: ReturnType<typeof harness> = harness({ happierGoal: true, goalConditions: [goalConditions[0]!, looked],
      checks: [{ verdict: 'progress', conditionAnswers }, { verdict: 'progress', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value),
      beforeGoalCheckPublish: async batch => {
        rounds += 1;
        if (rounds === 1) return;
        const answered = await h.saveGoal({ conditionAnswer: { conditionId: looked.id, revision: batch.revision, answer: 'yes' } });
        expect(SessionGoalGetResponseV1Schema.parse(answered).workState?.items[0]?.status).toBe('complete');
      } });
    await expect(h.run(builtin('keep-going'), { maxRounds: 4 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0]).toMatchObject({ status: 'complete' });
  });

  it('retains the paid independent Goal check as uncertain when publication fails', async () => {
    const condition = { ...goalConditions[0]!, proof: 'independent' as const };
    const conditionAnswers = [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }];
    const h = harness({ happierGoal: true, goalConditions: [condition], opinion: 'agree',
      checks: [{ verdict: 'done', conditionAnswers }], rawAgentOutput: value => JSON.stringify(value),
      beforeGoalCheckPublish: () => { throw new Error('Home unavailable'); } });

    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 1 },
    });
    expect(h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed')?.result)
      .toMatchObject({ verdict: 'uncertain' });
    expect(h.events).toEqual(['check', 'second-opinion']);
    expect(h.goalReceiptWrites).toBe(0);
  });

  it('replays the same Goal receipt once in storage after a daemon restart before the check commits', async () => {
    const condition = goalConditions[0]!;
    const conditionAnswers = [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }];
    const publish = vi.fn<(batch: SessionGoalCheckBatchV1) => void>();
    let interrupted = false;
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value), beforeGoalCheckPublish: publish,
      beforeInvocationCommit: fact => {
        if (!interrupted && fact.lifecycle === 'completed' && publish.mock.calls.length === 1) {
          interrupted = true;
          throw new WorkflowRuntimeInterruption();
        }
      } });

    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).rejects.toThrow('runtime_interrupted');
    const row = h.store.list().find(invocation => invocation.blockId === 'check');
    expect(row?.lifecycle).toBe('running');
    const address = { runId: row?.runId, invocationRecordId: row?.recordId, invocationAttempt: String(row?.attempt) };
    const before = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(before).toMatchObject({ status: 'active', conditionAnswers: [{ conditionId: condition.id, invocation: address }] });

    await expect(h.runRetained('builtin-run')).resolves.toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(publish.mock.calls.map(([batch]) => batch.answers[0]?.invocation)).toEqual([address, address]);
    const after = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(after?.conditionAnswers).toEqual(before?.conditionAnswers);
    expect(after?.conditionHistory ?? []).toEqual([]);
    expect(h.goalReceiptWrites).toBe(1);
    expect(h.events).toEqual(['check']);
  });

  it('refuses inline copies of Keep going as a Goal evidence producer', async () => {
    const condition = goalConditions[0]!;
    const h = harness({ happierGoal: true, goalConditions: [condition], checks: [{
      verdict: 'done', conditionAnswers: [{ conditionId: condition.id, verdict: 'met', reason: 'Everything passed.' }],
    }], rawAgentOutput: value => JSON.stringify(value) });
    await expect(h.run({ ...builtin('keep-going') }, { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: 'active' });
    expect(goal?.kind === 'goal' && goal.conditionAnswers).toBeUndefined();
    expect(h.goalReceiptWrites).toBe(0);
  });

  it.each(['agree', 'disagree'] as const)('settles an independent Goal condition when the separate checker says %s', async opinion => {
    const condition = { ...goalConditions[0]!, proof: 'independent' as const };
    const h = harness({ happierGoal: true, goalConditions: [condition], opinion, checks: [{
      verdict: 'done', conditionAnswers: [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }],
    }], rawAgentOutput: value => JSON.stringify(value) });
    const saved = SessionGoalGetResponseV1Schema.parse(await h.saveGoal({
      objective: 'Finish the objective', conditions: [condition],
    })).workState;
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({
      state: 'succeeded', finalOutput: opinion === 'agree'
        ? { kind: 'stop_condition', arm: 0 } : { kind: 'exhausted', rounds: 1 },
    });
    const check = h.store.list().find(row => row.blockId === 'check' && row.lifecycle === 'completed');
    const second = h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed');
    expect(second?.recordId).toBeDefined();
    expect(h.events).toEqual(['check', 'second-opinion']);
    expect(h.goalReceiptWrites).toBe(1);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ status: opinion === 'agree' ? 'complete' : 'active',
      conditionAnswers: [{ conditionId: condition.id, verdict: opinion === 'agree' ? 'met' : 'not_met',
        invocation: { invocationRecordId: check?.recordId },
        evidence: [{ kind: 'invocation', invocation: { invocationRecordId: second?.recordId } }],
      }],
    });
    expectNativeGoalStanding(saved, goal);
  });

  it('keeps an independent opinion in history when only its firing trigger changed', async () => {
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const condition = { ...goalConditions[0]!, proof: 'independent' as const };
    const firstOccurrence = { automationId: firing.automationId, triggerId: firing.triggerId, expectedRevision: 0 };
    const h = harness({
      happierGoal: true, goalConditions: [condition], workflowAction, opinion: 'agree',
      goalCheckTrigger: { firing: { ...firstOccurrence, sessionId: firing.sessionId }, read: async id => rows.get(id) ?? null },
      checks: [{ verdict: 'done', conditionAnswers: [{ conditionId: condition.id, verdict: 'met', reason: 'The tests passed.' }] }, { verdict: 'no_progress' }],
      rawAgentOutput: value => JSON.stringify(value),
      observeNativeStart: async (_sessionId, request) => {
        if (typeof request.instructions !== 'string' || !request.instructions.includes('Before this goal')) return;
        const row = rows.get(firing.automationId)!;
        rows.set(row.id, { ...row, templateVersion: row.templateVersion + 1,
          triggers: row.triggers.map(trigger => ({ ...trigger, revision: trigger.revision + 1 })) });
      },
    });
    await expect(h.run(builtin('keep-going'), {
      automationId: firing.automationId, triggerId: firing.triggerId, firingTrigger: firstOccurrence, maxRounds: 2,
    }, true, 'first-occurrence'))
      .resolves.toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 3 } });
    expect(h.store.list().some(row => ['notify', 'complete-goal', 'detach'].includes(row.blockId)
      && row.lifecycle === 'completed')).toBe(false);
    const second = h.store.list().find(row => row.blockId === 'second-opinion' && row.lifecycle === 'completed');
    expect(second?.recordId).toBeDefined();
    expect(rows.get(firing.automationId)?.triggers.map(trigger => trigger.revision)).toEqual([1]);
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({ title: 'Finish the objective', status: 'active', conditionHistory: [{ answer: {
      conditionId: condition.id, verdict: 'met', evidence: [{ kind: 'invocation', invocation: { invocationRecordId: second?.recordId } }],
    } }] });
    expect(goal?.conditionAnswers ?? []).toEqual([]);
    expect(removals).toEqual([]);
    expect(h.events).toEqual(['check', 'second-opinion']);
  });

  it('keeps a revised Goal open when the old check reports its conditions met', async () => {
    const revised = [{ ...goalConditions[0]!, words: 'The checkout tests pass on two computers.' }, goalConditions[1]!];
    const conditionAnswers = goalConditions.map(condition => ({
      conditionId: condition.id, verdict: 'met', reason: 'The original requirement was verified.',
    }));
    const h = harness({
      happierGoal: true, goalConditions, checks: [{ verdict: 'done', conditionAnswers }],
      rawAgentOutput: value => JSON.stringify(value),
      observeNativeStart: async () => {
        await expect(h.saveGoal({ objective: 'Finish the revised objective', conditions: revised })).resolves.toMatchObject({
          workState: { items: [expect.objectContaining({ title: 'Finish the revised objective', conditions: revised })] },
        });
      },
    });
    await expect(h.run(builtin('keep-going'), { maxRounds: 1 })).resolves.toMatchObject({ state: 'succeeded' });
    const check = h.store.list().find(row => row.blockId === 'check' && row.lifecycle === 'completed');
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    expect(goal).toMatchObject({
      title: 'Finish the revised objective', status: 'active', conditions: revised,
      conditionHistory: conditionAnswers.map(answer => ({ answer: {
        ...answer, invocation: {
          runId: check?.runId, invocationRecordId: check?.recordId, invocationAttempt: String(check?.attempt),
        },
      } })),
    });
    expect(goal?.conditionAnswers ?? []).toEqual([]);
    expect(h.events).toEqual(['check']);
  });

  it('refuses guarded completion of a Goal with open conditions and allows manual completion', async () => {
    const h = harness({ happierGoal: true, goalConditions, checks: [{ verdict: 'progress' }] });
    await h.run(builtin('keep-going'), { maxRounds: 1 });
    const goal = SessionGoalGetResponseV1Schema.parse(await h.readGoal()).workState?.items[0];
    if (!goal?.revision) throw new Error('Goal revision unavailable');
    // Exercise the refusal beneath the condition-based stop decision. An open
    // Goal never needs to take that branch once the checker uses the evaluator.
    await expect(h.run({ version: 1, defaults: {}, inputs: [], blocks: [{
      kind: 'action', id: 'complete-goal', actionId: SESSION_GOAL_ACTION_IDS_V1.set, onFailure: { then: 'continue' },
      input: { sessionId: { kind: 'origin_session_id' }, status: { kind: 'literal', value: 'complete' },
        expectedRevision: { kind: 'literal', value: goal.revision } },
    }] })).resolves.toMatchObject({ state: 'succeeded', completedWithFailures: true });
    const completion = h.store.list().find(row => row.blockId === 'complete-goal');
    if (!completion) throw new Error('Completion invocation unavailable');
    await expect(h.executeAction('workflow.run.invocations.get', { runId: completion.runId, invocationId: completion.recordId },
      { surface: 'ui' })).resolves.toMatchObject({ ok: true, result: { invocation: {
      index: { lifecycle: 'failed' }, progress: { reason: { code: 'goal_conditions_open' } },
    } } });
    await expect(h.readGoal()).resolves.toMatchObject({ workState: { items: [expect.objectContaining({ status: 'active' })] } });
    await expect(h.saveGoal({ status: 'complete' })).resolves.toMatchObject({
      workState: { items: [expect.objectContaining({ status: 'complete' })] },
    });
  });
  it('lets the independent Keep Going checker verify the recent turn before completing the goal', async () => {
    const evidence = 'The session replied LOOKS3-READY as requested.';
    const checkerPrompts: string[] = [];
    const h = harness({
      checks: [{ verdict: 'done' }],
      recentSessionTurn: evidence,
      observeNativeStart: async (_sessionId, request) => {
        if (typeof request.instructions === 'string' && request.instructions.includes('Before this goal')) {
          checkerPrompts.push(request.instructions);
        }
      },
    });
    const run = await h.run(builtin('keep-going'), { secondOpinion: true });
    expect(checkerPrompts).toEqual([expect.stringContaining(evidence)]);
    expect(run).toMatchObject({
      state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 },
    });
    expect(h.events).toContain('second-opinion');
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
  });
  it.each([undefined, 50])('handles an HTTP 500 from usage accounting with token budget %s', async (tokenBudget) => {
    const get = vi.spyOn(axios, 'get').mockImplementation(async (url: string) => {
      if (url.endsWith('/v1/account/encryption/currentness')) {
        return { status: 200, data: { mode: 'plain', version: 1, signingKeyFingerprint: null,
          contentKeyFingerprint: null, updatedAt: 1 } };
      }
      if (new URL(url).pathname.endsWith('/turns')) return { status: 200, data: { v: 1, sessionId: 'origin', updatedAt: 4, turns: [] } };
      if (!url.endsWith('/v2/sessions/origin')) throw new Error(`Unexpected Session read: ${url}`);
      return { status: 200, data: { session: createSessionRecordFixture({ id: 'origin', encryptionMode: 'plain',
        metadata: JSON.stringify({ machineId: workspace.machineId, path: workspace.directory, sessionWorkStateV1: {
          v: 1, backendId: 'test', updatedAt: 10, primaryItemId: 'goal',
          items: [{ id: 'goal', kind: 'goal', origin: 'happier', title: 'Ship', status: 'active', updatedAt: 10,
            startedAt: 5, ...(tokenBudget === undefined ? {} : { tokenBudget }) }],
        } }) }) } };
    });
    const usage = vi.spyOn(axios, 'post').mockResolvedValue({ status: 500, data: {} });
    onTestFinished(() => { get.mockRestore(); usage.mockRestore(); });
    const h = harness({ checks: [{ verdict: 'progress' }, { verdict: 'done' }],
      sessionContext: createProductionWorkflowSessionContextReader({ credentials, machineId: workspace.machineId, originSessionId: 'origin' }) });
    const run = h.run(builtin('keep-going'), { secondOpinion: true });
    if (tokenBudget !== undefined) {
      await expect(run).rejects.toThrow('workflow_session_context_unavailable');
      expect(h.events).toEqual(['check']);
      expect(usage).toHaveBeenCalledTimes(2);
      expect(h.goals).toEqual([]);
      return;
    }
    await expect(run).resolves.toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.events).toEqual(['check', 'continue', 'check', 'second-opinion']);
    const completedSteps = h.store.list().filter(row => h.events.includes(row.blockId) && row.lifecycle === 'completed');
    expect(completedSteps).toHaveLength(4);
    for (const step of completedSteps) {
      expect(step.input?.input).toContainEqual(expect.objectContaining({ usage: { kind: 'unavailable' } }));
    }
    expect(usage).toHaveBeenCalledTimes(completedSteps.length);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
    expect(h.goalReceiptWrites).toBe(0);
  });
  it.each(['disagree', 'uncertain'] as const)('notifies without completing or parking on second-opinion %s', async (opinion) => {
    const h = harness({ checks: [{ verdict: 'done' }], opinion });
    expect(await h.run(builtin('keep-going'), { secondOpinion: true })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm: 0 } });
    expect(h.goals).toEqual([]); expect(h.notifications).toHaveLength(1);
    expect(h.store.list().some((row) => row.lifecycle === 'waiting_for_review')).toBe(false);
  });
  it.each([
    { checks: [{ verdict: 'progress' }], usage: 10, budget: 10, arm: 1 },
    { checks: [{ verdict: 'no_progress' }, { verdict: 'no_progress' }], arm: 2 },
  ])('stops without goal writes on budget or trailing strikes $arm', async ({ arm, ...fixtures }) => {
    const h = harness(fixtures);
    expect(await h.run(builtin('keep-going'), { strikes: 2 })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'stop_condition', arm } });
    expect(h.goals).toEqual([]);
  });
  it('resets trailing strikes on progress and honors a non-default round cap', async () => {
    const h = harness({ checks: [{ verdict: 'no_progress' }, { verdict: 'progress' }, { verdict: 'no_progress' }] });
    expect(await h.run(builtin('keep-going'), { strikes: 2, maxRounds: 3 })).toMatchObject({ state: 'succeeded', finalOutput: { kind: 'exhausted', rounds: 3 } });
    expect(h.goals).toEqual([]);
  });
});
