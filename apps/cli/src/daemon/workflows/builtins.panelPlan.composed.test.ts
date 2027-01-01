import { agentTarget, engine, otherAgentTarget, otherEngine, builtin, harness } from './builtins.composed.testkit';
import { describe, expect, it, vi } from 'vitest';


const socket = vi.hoisted(() => ({ io: vi.fn() }));

vi.mock('socket.io-client', () => ({ io: socket.io }));


describe('built-ins through accepted materialization and native leaf adapters', () => {
  it.each([false, true])('plans with two detached engines and pauses synthesis (origin: %s)', async (origin) => {
    const h = harness();
    const result = await h.run(builtin('plan-with-a-panel'), { request: 'Plan it', engines: [engine, otherEngine] }, origin);
    expect(result, JSON.stringify({ result, events: h.events, rows: h.store.list().filter((row) => row.lifecycle === 'failed') })).toMatchObject({ state: 'waiting_for_review' });
    expect(h.launches.every(({ sessionId }) => sessionId === null)).toBe(true);
    const planners = h.launches.filter(({ request }) => String(request.instructions).includes('Draft a read-only plan'));
    expect(planners).toHaveLength(2);
    expect(planners.map(({ request }) => request)).toEqual(expect.arrayContaining([agentTarget, otherAgentTarget].map(target => expect.objectContaining({
      intent: 'agent', permissionMode: 'read_only', instructions: expect.stringContaining('Plan it'),
      backendTarget: target,
    }))));
    expect(planners.every(({ request }) => String(request.instructions).includes('Do not implement changes'))).toBe(true);
    expect(h.store.list().filter((row) => row.blockId === 'plan')).toHaveLength(2);
    for (const row of h.store.list().filter((row) => row.blockId === 'plan')) {
      expect(row).toMatchObject({ lifecycle: 'completed', result: 'native result', resultContract: { kind: 'text' } });
    }
    expect(h.launches.find(({ request }) => String(request.instructions).includes('Return a document explaining'))?.request.instructions)
      .toContain('native result');
    expect(h.store.list().find((row) => row.blockId === 'synthesis')).toMatchObject({ lifecycle: 'waiting_for_review',
      result: { document: 'A plan' }, resultContract: { kind: 'json' } });
  });
  it('plans with request alone and no manufactured Session or planner leaves', async () => {
    const h = harness();
    expect(await h.run(builtin('plan-with-a-panel'), { request: 'Plan it' }, false)).toMatchObject({ state: 'waiting_for_review' });
    expect(h.events).toEqual(['synthesis']); expect(h.launches[0]?.sessionId).toBeNull();
  });
  it('keeps the previous round context in the held Panel plan through ordinary input materialization', async () => {
    const h = harness();
    const previousRoundContext = { outcomes: [{ status: 'completed', answer: 'prior-plan-sentinel' },
      { status: 'failed', reason: 'previous planner unavailable' }] };
    expect(await h.run(builtin('plan-with-a-panel'), { request: 'Refine it', engines: [engine], previousRoundContext }, false))
      .toMatchObject({ state: 'waiting_for_review' });
    const plannerInstructions = h.launches.find(({ request }) => String(request.instructions).includes('Draft a read-only plan'))?.request.instructions;
    expect(plannerInstructions).toContain('Refine it');
    expect(plannerInstructions).toContain('prior-plan-sentinel');
    expect(plannerInstructions).toContain('previous planner unavailable');
    expect(h.launches.find(({ request }) => String(request.instructions).includes('Return a document explaining'))?.request.instructions)
      .toContain('prior-plan-sentinel');
    expect(h.launches.find(({ request }) => String(request.instructions).includes('Return a document explaining'))?.request.instructions)
      .toContain('previous planner unavailable');
    expect(h.store.list().find((row) => row.blockId === 'synthesis'))
      .toMatchObject({ lifecycle: 'waiting_for_review', result: { document: 'A plan' } });
  });
});
