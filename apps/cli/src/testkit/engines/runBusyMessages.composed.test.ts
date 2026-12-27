import { expect, it, vi } from 'vitest';

import { withClaudeEngine } from './claude';
import { startRun, withRefusedSteers } from './host';

it.each(['prompt', 'steer_if_supported'] as const)(
  'keeps the answer to a one-task Run when a %s follow-up refers to unavailable media', delivery =>
    withClaudeEngine(async engine => {
      const { vendor } = engine;
      const run = await startRun(engine, 'Repair the build', { bounded: true });
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
        const answer = 'The build is repaired';
        const refused = vi.fn();
        const sending = run.sendAppRun('Use this attachment too', undefined, {
          delivery,
          structuredInput: { v: 1, composerAttachments: [{
            v: 1, instanceId: 'original-attachment', attachment: { pluginId: 'acme.review-comments', localId: 'review-comment' },
            key: 'comment-1', value: { reviewId: 'review-1' }, presentation: { label: 'Review comment', typeLabel: 'Review comment' },
            content: { kind: 'sessionMedia', mediaId: 'original-session-media' },
          }] },
        }).then(result => { refused(result); return result; });
        if (delivery === 'steer_if_supported') await vi.waitFor(() => expect(refused).toHaveBeenCalledWith(
          expect.objectContaining({ ok: false, errorCode: 'session_media_scope_unavailable' }),
        ));
        await vendor.say(answer);
        await vendor.finishTurn();
        await expect(sending).resolves.toMatchObject({ ok: false, errorCode: 'session_media_scope_unavailable' });
        await run.waitForRunTerminal();
        expect(await run.readRunResponse()).toMatchObject({ run: { status: 'succeeded' }, latestToolResult: answer });
        expect(vendor.prompts).toHaveLength(1);
      } finally { await run.dispose(); }
    }), 20_000);

// The background shapes; boundedRunMessages.composed.test.ts has the two that belong to a Session.
it.each([['one task', { bounded: true }], ['a kept Run', {}]] as const)(
  'sends "Stop and send" past an added message the Agent cannot take while it waits for a permission (%s)', (_shape, options) =>
    withClaudeEngine(async claude => {
      let refusals = 0;
      const engine = withRefusedSteers(claude, () => { refusals += 1; });
      const { vendor } = engine;
      const run = await startRun(engine, 'Repair the build', options);
      try {
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 15_000 });
        void vendor.askForTool(engine.grantableTool!).catch(() => undefined);
        await vi.waitFor(() => expect(run.openAsks).toBe(1), { timeout: 15_000 });

        const added = run.sendWhileBusy('Also run the tests', 'add to turn').then(() => 'taken', (error: Error) => error.message);
        await vi.waitFor(() => expect(refusals).toBe(1), { timeout: 15_000 });
        await expect(run.sendWhileBusy('Only into this turn', 'steer now')).rejects.toThrow();
        expect(refusals).toBe(2);

        await run.sendWhileBusy('Skip the build', 'stop and send');
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 15_000 });
        expect(vendor.prompts[1]!.text).toContain('Skip the build');
        await vendor.finishTurn();
        await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3), { timeout: 15_000 });
        expect(vendor.prompts[2]!.text).toContain('Also run the tests');
        expect(await added).toBe('taken');
        await vendor.say('The tests pass');
        await vendor.finishTurn();
        await vi.waitFor(() => expect(run.readRun()).toMatchObject('bounded' in options
          ? { status: 'succeeded' } : { status: 'running', turnInFlight: false }), { timeout: 5_000 });
        expect({ refusals, stops: vendor.stops, turns: vendor.prompts.length }).toEqual({ refusals: 2, stops: 1, turns: 3 });
        expect(new Set(vendor.prompts.map(prompt => prompt.conversation)).size).toBe(1);
      } finally { await run.dispose(); }
    }), 60_000);
