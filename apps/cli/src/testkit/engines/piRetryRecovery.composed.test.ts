import { expect, it, vi } from 'vitest';

import halfAnswer from './recordings/pi-retry-half.json';
import { openSession, startRun } from './host';
import { withPiEngine } from './pi';

const errorMessage = 'Connection error.: other side closed (UND_ERR_SOCKET)';
// Pi 1.12.0 streams the resumed answer before it closes the message.
const answer = 'All of the answer.';
const assistant = { role: 'assistant', content: [] };
const dropped = { ...assistant, stopReason: 'error', errorMessage };
const recovered = { ...assistant, stopReason: 'stop', content: [{ type: 'text', text: answer }] };

const retry = (attempt: number, delayMs: number) => [
  { type: 'agent_start' },
  { type: 'turn_start' },
  { type: 'message_start', message: dropped },
  { type: 'message_end', message: dropped },
  { type: 'turn_end', message: dropped, toolResults: [] },
  { type: 'agent_end', messages: [dropped], willRetry: true },
  { type: 'auto_retry_start', attempt, maxAttempts: 3, delayMs, errorMessage },
];

it('completes the Pi turn once after the model connection recovers', () => withPiEngine(async engine => {
  const session = await openSession(engine, 'First prompt');
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      ...retry(1, 2000),
      ...retry(2, 4000),
      { type: 'agent_start' },
      { type: 'turn_start' },
      { type: 'message_start', message: { ...assistant, stopReason: 'pending' } },
      { type: 'message_update', message: recovered, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: answer } },
      { type: 'message_end', message: recovered },
      { type: 'auto_retry_end', success: true, attempt: 2 },
      { type: 'turn_end', message: recovered, toolResults: [] },
      { type: 'agent_end', messages: [recovered], willRetry: false },
      { type: 'agent_settled', aborted: false },
    ]);
    const outcome = await session.outcome();
    expect(outcome).toEqual({ status: 'completed', reason: '' });
    expect(session.readOutcomes()).toEqual([outcome]);
    expect(session.shown().split(answer)).toHaveLength(2);
  } finally { await session.dispose(); }
}));


it('returns only the recovered Pi answer when two attempts ended with partial text', () => withPiEngine(async engine => {
  const run = await startRun(engine, 'First prompt', { bounded: true });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(halfAnswer);
    await run.waitForRunTerminal();
    expect(await run.readRunResponse()).toMatchObject({
      run: { status: 'succeeded' },
      latestToolResult: answer,
    });
  } finally { await run.dispose(); }
}));
