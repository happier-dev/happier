import { expect, it, vi } from 'vitest';

import { openSession, startRun } from './host';
import { withPiEngine } from './pi';
import recording from './recordings/pi-overflow.json';

const prompt = 'Continue the conversation.';
const answer = 'Continued after compaction.';
const recovered = [...recording.beforeCompaction, ...recording.success];

it('keeps the Pi Session open for the answer after overflow compaction', () => withPiEngine(async engine => {
  const session = await openSession(engine, prompt);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(recovered);
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
    expect(session.readOutcomes()).toEqual([{ status: 'completed', reason: '' }]);
    expect(session.shown()).toContain(answer);
  } finally { await session.dispose(); }
}));

it.each([
  ['kept Run', undefined],
  ['one-time Run', { bounded: true }],
  ['Workflow step', { bounded: true, workflowRunId: 'workflow-overflow' }],
] as const)('delivers the recovered Pi answer to a %s', (_surface, options) => withPiEngine(async engine => {
  const run = await startRun(engine, prompt, options);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(recovered);
    expect(await run.outcome()).toMatchObject({ status: 'completed' });
    if (options?.bounded) await run.waitForRunTerminal();
    expect(run.readRun()?.inputTurns?.last?.result).toEqual({ kind: 'text', value: answer });
    if (options?.bounded) expect(run.readRun()?.status).toBe('succeeded');
  } finally { await run.dispose(); }
}));

it.each([
  ['compaction fails', recording.failure, /Summary provider rejected the request/],
  ['the model overflows again', recording.twice, /prompt is too long/],
] as const)('ends the Pi turn once with the reason when %s', (_case, tail, reason) => withPiEngine(async engine => {
  const session = await openSession(engine, prompt);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([...recording.beforeCompaction, ...tail]);
    const outcome = await session.outcome();
    expect(outcome).toEqual({ status: 'failed', reason: expect.stringMatching(reason) });
    expect(session.readOutcomes()).toEqual([outcome]);
  } finally { await session.dispose(); }
}));

it('cancels the Pi turn when the person stops overflow compaction', () => withPiEngine(async engine => {
  const run = await startRun(engine, prompt);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(recording.stop, true);
    await engine.vendor.replay!(recording.beforeCompaction);
    await run.stop();
    expect(await run.outcome()).toMatchObject({ status: 'cancelled' });
    expect(engine.vendor.stops).toBe(1);
  } finally { await run.dispose(); }
}));
