import { expect, it, vi } from 'vitest';

import halfAnswer from './recordings/pi-retry-half.json';
import { createRunParentSession, openSession, startRun } from './host';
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


it('withdraws both interrupted Pi answers from the live and reopened Session', () => withPiEngine(async engine => {
  const session = await openSession(engine, 'First prompt');
  let reopened: Awaited<ReturnType<typeof openSession>> | undefined;
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    const retryIndex = halfAnswer.findIndex(event => event.type === 'agent_end');
    await engine.vendor.replay!(halfAnswer.slice(0, retryIndex));
    await vi.waitFor(() => expect(JSON.stringify(session.readAppTranscriptSources().rows)).toContain('half 1 of an answer'));
    await engine.vendor.replay!(halfAnswer.slice(retryIndex));
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    const check = (view: typeof session) => {
      const rows = JSON.stringify(view.readAppTranscriptSources().rows);
      expect(rows).toContain(answer);
      expect(rows).not.toContain('half 1 of an answer');
      expect(rows).not.toContain('half 2 of an answer');
    };
    check(session);
    reopened = await session.reopen(null);
    check(reopened);
  } finally { await (reopened ?? session).dispose(); }
}));

it.each([['kept', false], ['one-time', true]] as const)('completes the recovered Pi answer in a %s attached Run', (_kind, bounded) => withPiEngine(async engine => {
  const run = await startRun(engine, 'First prompt', {
    ...(bounded ? { bounded } : {}),
    attached: createRunParentSession(engine),
    exposeDrafts: true,
  });
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!(halfAnswer);
    expect(await run.outcome()).toEqual({ status: 'completed', reason: '' });
    if (bounded) await run.waitForRunTerminal();
    expect(await run.readRunResponse()).toMatchObject({
      run: { status: bounded ? 'succeeded' : 'running' },
      latestToolResult: answer,
    });
    const rows = JSON.stringify(run.readRunTranscriptSources().rows);
    expect(rows).toContain(answer);
    expect(rows).not.toContain('half 1 of an answer');
    expect(rows).not.toContain('half 2 of an answer');
  } finally { await run.dispose(); }
}));

it('keeps one named answer row in a one-time Pi Run that ends with a tool', () => withPiEngine(async engine => {
  const run = await startRun(engine, 'Finish through a tool', {
    bounded: true, attached: createRunParentSession(engine), exposeDrafts: true, ioMode: 'streaming',
  });
  const text = 'The answer before the tool.';
  const toolCallId = 'finish-call';
  const toolName = 'finish';
  const toolContent = [{ type: 'text', text: 'Finished' }];
  const toolResult = { role: 'toolResult', toolCallId, toolName, content: toolContent, isError: false };
  const assistantToolCall = { ...assistant, stopReason: 'toolUse', content: [
    { type: 'text', text }, { type: 'toolCall', id: toolCallId, name: toolName, arguments: {} },
  ] };
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1));
    await engine.vendor.replay!([
      { type: 'agent_start' },
      { type: 'turn_start' },
      { type: 'message_start', message: { ...assistant, stopReason: 'pending' } },
      { type: 'message_update', message: assistantToolCall, assistantMessageEvent: { type: 'text_delta', contentIndex: 0, delta: text } },
      { type: 'message_end', message: assistantToolCall },
      { type: 'tool_execution_start', toolCallId, toolName, args: {} },
      { type: 'tool_execution_end', toolCallId, toolName, result: { content: toolContent, terminate: true }, isError: false },
      { type: 'turn_end', message: assistantToolCall, toolResults: [toolResult] },
      { type: 'agent_end', messages: [assistantToolCall, toolResult], willRetry: false },
      { type: 'agent_settled', aborted: false },
    ]);
    expect(await run.outcome()).toEqual({ status: 'completed', reason: '' });
    await run.waitForRunTerminal();
    expect(await run.readRunResponse()).toMatchObject({ run: { status: 'succeeded' }, latestToolResult: text });
    const { rows, sidechainId } = run.readRunTranscriptSources();
    const sidechain = rows.filter(row => row.role === 'agent' && row.sidechainId === sidechainId);
    const answers = sidechain.filter(row => row.content.some(content => content.type === 'text' && content.text === text));
    expect(answers).toHaveLength(1);
    expect(answers[0]?.meta?.happierStreamSegmentV1).toMatchObject({ sourceMessageId: expect.any(String), segmentState: 'complete' });
  } finally { await run.dispose(); }
}));
