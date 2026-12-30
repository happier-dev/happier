import { expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { withCodexEngine } from './codex';
import { startRun } from './host';

const codexFailure = {
  method: 'turn/completed',
  params: { threadId: '$conversation', turn: { id: '$turn', status: 'failed',
    error: { message: 'You have hit your usage limit.', codexErrorInfo: 'usageLimitExceeded' } } },
};
const claudeFailure = {
  type: 'result', subtype: 'success', is_error: true, session_id: '$conversation', uuid: '$id',
  api_error_status: 429, result: "You've hit your limit · resets 5pm (UTC)",
};

it('delivers Stop and send when a detached turn fails before the vendor acknowledges Stop', () =>
  withCodexEngine(async engine => {
    const { vendor } = engine;
    let failureSeen = false;
    const run = await startRun(engine, 'Repair the build', {
      bounded: true,
      observeMessage: message => { if (message.type === 'status' && message.status === 'error') failureSeen = true; },
    });
    const interrupt = Promise.withResolvers<void>();
    vendor.holdInterruptResponse(interrupt.promise);
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
      await vi.waitFor(() => expect(run.readRun()?.inputTurns?.current?.turnId).toBeTruthy(), { timeout: 15_000 });
      const stoppedTurn = run.readRun()!.inputTurns!.current!.turnId;
      const replacement = run.sendWhileBusy('Skip the build', 'stop and send');
      try {
        await vi.waitFor(() => expect(vendor.stops).toBe(1), { timeout: 15_000 });
        await vendor.replay!([codexFailure]);
        await vi.waitFor(() => expect(failureSeen).toBe(true), { timeout: 15_000 });
        // Let any unhandled rejection surface while the interrupt RPC still owns the Stop.
        await new Promise<void>(resolve => setImmediate(resolve));
        expect(vendor.prompts).toHaveLength(1);
      } finally {
        interrupt.resolve();
        await replacement;
      }
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
      expect(run.readRun()?.inputTurns?.last).toMatchObject({
        turnId: stoppedTurn, state: 'failed', error: { code: 'usage_limit' },
      });
      expect(vendor.prompts[1]!.text).toContain('Skip the build');
      await vendor.say('I skipped the build.');
      await vendor.finishTurn();
      await vi.waitFor(() => expect(run.shown()).toContain('I skipped the build.'), { timeout: 15_000 });
      expect(vendor.prompts).toHaveLength(2);
    } finally { await run.dispose(); }
  }), 60_000);

for (const [agent, withEngine] of [['Codex', withCodexEngine], ['Claude', withClaudeEngine]] as const) {
  it.each([['kept', {}], ['one-off', { bounded: true }]] as const)(
    `${agent} delivers Stop and send once after a failed answer in a detached %s Run`, (_shape, options) =>
    withEngine(async engine => {
      const { vendor } = engine;
      const run = await startRun(engine, 'Repair the build', options);
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
        await vi.waitFor(() => expect(run.readRun()?.inputTurns?.current?.turnId).toBeTruthy(), { timeout: 15_000 });
        const stoppedTurn = run.readRun()!.inputTurns!.current!.turnId;
        await vendor.say('I started the build.');
        // The failure is the only terminal result, even if an interrupt crosses it on the wire.
        await vendor.replay!([...(agent === 'Codex' ? [codexFailure] : [])], true);
        await Promise.all([
          ...(agent === 'Claude' ? [vendor.replay!([claudeFailure])] : []),
          run.sendWhileBusy('Skip the build', 'stop and send'),
        ]);
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
        expect(run.readRun()?.inputTurns?.last).toMatchObject({
          turnId: stoppedTurn, state: 'failed', error: { code: agent === 'Codex' ? 'usage_limit' : 'claude_error_during_execution' },
        });
        expect(vendor.prompts[1]).toMatchObject({ conversation: vendor.prompts[0]!.conversation });
        expect(vendor.prompts[1]!.text).toContain('Skip the build');
        await vendor.say('I skipped the build.');
        await vendor.finishTurn();
        await vi.waitFor(() => expect(run.shown()).toContain('I skipped the build.'), { timeout: 15_000 });
        expect(vendor.prompts).toHaveLength(2);
      } finally { await run.dispose(); }
    }), 60_000);
}
