import { RPC_METHODS } from '@happier-dev/protocol/rpc/methods';
import { expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { createRunParentSession, startRun } from './host';

it('withdraws a stopped Claude Run question from its Session and refuses a late answer', () => withClaudeEngine(async engine => {
  const attached = createRunParentSession(engine);
  const run = await startRun(engine, 'Ask where to send it', { attached });
  const question = 'Where should it go?';
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts.map(({ text }) => text)).toEqual([
      expect.stringMatching(/Ask where to send it$/),
    ]), { timeout: 5_000 });
    const stoppedQuestion = engine.vendor.askQuestions([{ header: 'Where', question, multiSelect: false, options: [
      { label: 'Preview', description: 'For the team' }, { label: 'Production', description: 'For everybody' },
    ] }]);
    void stoppedQuestion.catch(() => {});
    const requestId = await vi.waitFor(() => {
      const entries = Object.entries(attached.session.getAgentStateSnapshot()?.requests ?? {});
      expect(entries).toEqual([[expect.any(String), expect.objectContaining({ tool: 'AskUserQuestion' })]]);
      return entries[0]![0];
    }, { timeout: 5_000 });
    const visible = run.readRun()!;
    expect(await run.stopAppResponse({ runId: visible.runId, occurrenceId: visible.inputTurns!.occurrenceId,
      turnId: visible.inputTurns!.current!.turnId })).toMatchObject({ ok: true });
    expect(attached.session.getAgentStateSnapshot()?.requests?.[requestId]).toBeUndefined();
    const answer = attached.rpc.handlers.get(RPC_METHODS.SESSION_USER_ACTION_ANSWER)!;
    expect(await answer({ id: requestId, approved: true, answers: { [question]: ['Preview'] } })).toMatchObject({
      ok: false, errorCode: 'permission_request_not_found', requestId,
    });
    expect(await stoppedQuestion).toBeNull();
  } finally {
    await run.dispose();
  }
}), 30_000);
