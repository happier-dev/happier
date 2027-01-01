import { builtin, harness, firingGoalFixture } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it('FIX80 settles both done occurrences while removing only their claim-bound firing trigger once', async () => {
    // Only Home persistence/authorized Run reads are substituted. The trigger
    // owner, family registration, executor, Goal router and coordinator are real.
    const { rows, removals, firing, workflowAction } = await firingGoalFixture();
    const h = harness({ happierGoal: true, checks: [{ verdict: 'done' }, { verdict: 'done' }, { verdict: 'done' }], workflowAction });
    const evidence = { automationId: firing.automationId, triggerId: firing.triggerId };
    expect(await h.run(builtin('keep-going'), evidence, true, 'first-occurrence')).toMatchObject({ state: 'succeeded' });
    const completedGoal = { nativeGoalOwner: false, workState: { primaryItemId: 'goal:derived:happier:session-goal',
      items: [{ id: 'goal:derived:happier:session-goal', origin: 'happier', title: 'Finish the objective', status: 'complete' }] } };
    expect(await h.readGoal()).toMatchObject(completedGoal);
    expect(await h.run(builtin('keep-going'), evidence, true, 'coalesced-occurrence')).toMatchObject({ state: 'succeeded' });
    // Goal writes may refresh updatedAt; completion succeeds on the same Goal
    // without reopening it or replacing its objective.
    expect(await h.readGoal()).toMatchObject(completedGoal);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }, { sessionId: 'origin', status: 'complete' }]);
    expect(removals).toEqual([firing.triggerId]);
    expect(rows.get(firing.automationId)?.triggers).toEqual([]);
    // An unrelated trigger is still refused after the legitimate trigger is gone.
    // The failed detach stays visible while the Run follows its continue policy.
    expect(await h.run(builtin('keep-going'), { automationId: firing.automationId, triggerId: 'unrelated-trigger' }, true, 'coalesced-occurrence'))
      .toMatchObject({ state: 'succeeded' });
    expect(h.store.list().find(row => row.blockId === 'detach'))
      .toMatchObject({ lifecycle: 'failed', reason: 'approvals_not_supported' });
    expect(removals).toEqual([firing.triggerId]);
  });
  it('FIX75 completes the Happier-owned configured-Agent Goal before detaching its firing trigger', async () => {
    const { removals, firing, workflowAction } = await firingGoalFixture(async () => {
      expect(await h.readGoal()).toMatchObject({ nativeGoalOwner: false,
        workState: { items: [expect.objectContaining({ origin: 'happier', status: 'complete' })] } });
    });
    const h = harness({ happierGoal: true, checks: [{ verdict: 'progress' }, { verdict: 'done' }], workflowAction });
    expect(await h.run(builtin('keep-going'), { automationId: firing.automationId, triggerId: firing.triggerId }, true, 'first-occurrence'))
      .toMatchObject({ state: 'succeeded' });
    await expect(h.readGoal()).resolves.toMatchObject({ nativeGoalOwner: false,
      workState: { items: [expect.objectContaining({ origin: 'happier', title: 'Finish the objective', status: 'complete' })] } });
    expect(removals).toEqual([firing.triggerId]);
    expect(h.events).toEqual(['check', 'continue', 'check']);
    expect(h.goals).toEqual([{ sessionId: 'origin', status: 'complete' }]);
  });
});
