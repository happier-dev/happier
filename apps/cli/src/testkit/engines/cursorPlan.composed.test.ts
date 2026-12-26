import { describe, expect, it, vi } from 'vitest';

import { withCursorEngine } from './acp';
import { openSession, startRun } from './host';

describe.each([['Session', openSession], ['Run', startRun]] as const)('Cursor plan in a %s', (_surface, start) => {
  it('reviews the complete plan and returns approval, revision feedback, and rejection to Cursor', async () => {
    await withCursorEngine(async engine => {
      const conversation = await start(engine, 'Plan the migration.');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 5_000 });
        // Cursor CLI create_plan request from cursor-plan.cliprobe.test.ts.
        const plan = 'Review the migration. '.repeat(450).slice(0, 8_999) + '\n';
        expect(plan).toHaveLength(9_000);
        for (const [toolCallId, decision, feedback, expected] of [
          ['plan-1', 'approved', undefined, { outcome: 'accepted' }],
          ['plan-2', 'denied', 'Add a rollback step.', { outcome: 'rejected', reason: 'Add a rollback step.' }],
          ['plan-3', 'denied', undefined, { outcome: 'rejected' }],
        ] as const) {
          const reply = engine.vendor.requestAcpExtension!('cursor/create_plan', { toolCallId, name: 'Migration', plan });
          const review = vi.waitFor(() => {
            expect(Object.values(conversation.pendingAsks)).toContainEqual(expect.objectContaining({
              tool: 'ExitPlanMode', arguments: expect.objectContaining({ plan }),
            }));
          });
          expect(await Promise.race([review.then(() => 'reviewing'), reply])).toBe('reviewing');
          await conversation.answer(decision, feedback);
          expect(await reply).toEqual({ outcome: expected });
        }
        await engine.vendor.finishTurn();
        expect((await conversation.outcome()).status).toBe('completed');
      } finally {
        await conversation.dispose();
      }
    });
  });
});
