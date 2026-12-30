import { describe, expect, it, vi } from 'vitest';

import {
  presentExecutionRunFailure,
  presentSessionRuntimeIssue,
} from '../../../../ui/sources/components/sessions/presentation/sessionRuntimeIssuePresentation';
import { readRuntimeIssueMessageMeta } from '../../../../ui/sources/components/sessions/transcript/events/runtimeIssueMessage';

import { withCursorEngine, withCustomAcpEngine } from './acp';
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
        const explanation = 'Cursor lost its connection before finishing the answer.';
        if ('readAppRun' in conversation) {
          const result = await conversation.readAppRun();
          expect(result).toHaveProperty('run.error.runtimeIssueV1.code', 'cursor_provider_connection_reset');
          expect('run' in result && presentExecutionRunFailure(result.run.error)?.message).toEqual(expect.stringContaining(explanation));
        } else {
          const issue = conversation.readAppTranscriptSources().rows
            .map(row => readRuntimeIssueMessageMeta(row.meta)).find(Boolean);
          expect(issue?.code).toBe('cursor_provider_connection_reset');
          expect.soft(presentSessionRuntimeIssue(issue).summary).toEqual(expect.stringContaining(explanation));
          expect(issue?.sanitizedPreview).toEqual(explanation);
        }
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

describe.each([
  ['Session', openSession],
  ['Run', (engine: Parameters<typeof startRun>[0], text: string) => startRun(engine, text, { bounded: true })],
] as const)('ACP error data in a %s', (_surface, start) => {
  it('keeps the recorded Cursor startup reason from the structured error', async () => {
    await withCursorEngine(async engine => {
      const reason = 'Failed to open browser for login.';
      engine.vendor.refuseStart('Invalid params', -32602, {
        message: `${reason} Please visit: https://cursor.com/loginDeepControl?challenge=X`,
      });
      const conversation = await start(engine, 'First message').catch((error: unknown) => error as Error);
      if (conversation instanceof Error) {
        expect(conversation.message).toContain(reason);
      } else {
        try {
          expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
        } finally { await conversation.dispose(); }
      }
    });
  });

  it('keeps the recorded Goose prompt reason from the plain error data', async () => {
    await withCustomAcpEngine(async engine => {
      const conversation = await start(engine, 'Continue after stopping.');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
        const reason = 'session already has active run';
        await engine.vendor.replay!([{
          id: '$prompt', error: { code: -32602, message: 'Invalid params',
            data: reason + ' `run_recording`; use _goose/unstable/session/steer' },
        }]);
        expect(await conversation.outcome()).toMatchObject({ status: 'failed', reason: expect.stringContaining(reason) });
      } finally { await conversation.dispose(); }
    });
  });
});
