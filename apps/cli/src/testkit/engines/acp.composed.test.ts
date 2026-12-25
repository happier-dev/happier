import { withGeminiEngine, withKiloEngine } from './acp';
import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { openSession, startRun } from './host';

describeEngine('Gemini', withGeminiEngine);
describeEngine('Kilo', withKiloEngine);

it('keeps the ACP sign-in refusal reason and code in a failed background Run', async () => {
  await withGeminiEngine(async engine => {
    const reason = 'Use the company account selected in your browser.';
    const secret = 'fake-acp-auth-secret-token';
    engine.vendor.refuseStart(`${reason} Bearer ${secret}`, -32000);
    const run = await startRun(engine, 'First message');
    try {
      expect((await run.outcome()).status).toBe('failed');
      expect(run.readRun()?.error).toMatchObject({
        message: expect.stringContaining(reason),
        runtimeIssueV1: { source: 'auth_error', failureCause: {
          failureReason: 'authentication_required', providerErrorCode: -32000,
          providerErrorMessage: expect.stringContaining(reason),
        } },
      });
      expect(run.shown()).not.toContain(secret);
      expect(engine.vendor.prompts).toEqual([]);
    } finally {
      await run.dispose();
    }
  });
});

it('leaves no turn running when the Agent refuses a message it already holds, and takes the next one', async () => {
  await withGeminiEngine(async engine => {
    const { vendor } = engine;
    const conversation = await openSession(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await vendor.finishTurn();
      await conversation.outcome();
      vendor.refuseNextMessage!('This image format is not supported.');
      await conversation.send('Refused message');
      await vi.waitFor(() => expect(conversation.shown()).toContain('acp_input_rejected_before_effect'), { timeout: 5_000 });
      await vi.waitFor(() => expect(conversation.working).toBe(false));
      await conversation.outcome();
      await conversation.send('Next message');
      await vi.waitFor(() => expect(vendor.prompts.map(prompt => prompt.text)).toEqual(
        ['First message', 'Next message'].map(text => expect.stringContaining(text))), { timeout: 5_000 });
      await vi.waitFor(() => expect(conversation.working).toBe(true));
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    } finally {
      await conversation.dispose();
    }
  });
});
