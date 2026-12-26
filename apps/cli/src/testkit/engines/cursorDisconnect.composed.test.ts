import { describe, expect, it, vi } from 'vitest';

import { withCursorEngine } from './acp';
import { openSession, startRun } from './host';

const chunk = (text: string) => ({
  method: 'session/update',
  params: { sessionId: '$conversation', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
});
const endTurn = { id: '$prompt', result: { stopReason: 'end_turn' } };

describe.each([
  ['Session', openSession],
  ['Run', (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text, { bounded: true })],
] as const)('Cursor connection loss in a %s', (_surface, start) => {
  it.each(['unavailable', 'aborted'] as const)('fails when Cursor ends with an exact %s reset notice', async code => {
    await withCursorEngine(async engine => {
      const conversation = await start(engine, 'Reply briefly.');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        // Cursor 2026.12.15-99da7c2 sends the transport failure as ordinary text and returns end_turn.
        await engine.vendor.replay!([
          ...(code === 'unavailable' ? [chunk('Partial answer.')] : []),
          chunk(`\n\nError: RetriableError: [${code}] read ECONNRESET`),
          endTurn,
        ]);

        expect(await conversation.outcome()).toMatchObject({ status: 'failed' });
        expect(conversation.shown()).toContain('read ECONNRESET');
        if (code === 'unavailable') expect(conversation.shown()).toContain('Partial answer.');
      } finally {
        await conversation.dispose();
      }
    });
  });

  it('completes when the answer quotes the same error', async () => {
    await withCursorEngine(async engine => {
      const conversation = await start(engine, 'Show a network error example.');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        await engine.vendor.replay!([chunk('Example:\n\n`Error: RetriableError: [unavailable] read ECONNRESET`'), endTurn]);

        expect(await conversation.outcome()).toMatchObject({ status: 'completed' });
      } finally {
        await conversation.dispose();
      }
    });
  });
});
