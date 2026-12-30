import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { createRunParentSession, openSession, startRun } from './host';
import { withMuseEngine } from './muse';
import type { SimulatedEngine } from './types';

describeEngine('Muse', withMuseEngine);

it.each([
  ['Session', openSession],
  ['attached Run', (engine: SimulatedEngine, input: string) => startRun(engine, input, { attached: createRunParentSession(engine) })],
  ['detached Run', startRun],
] as const)('stops only current Muse tasks without delaying Stop on %s', async (_surface, start) => {
  await withMuseEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'Keep a task running');
    const list = Promise.withResolvers<void>();
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const kept = vendor.startTask('bash', { executionMode: 'background', kept: true });
      await vendor.say('The task will keep running.');
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');

      await conversation.send('Start more work');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2));
      const refused = vendor.startTask('bash', { executionMode: 'foreground', refusalCode: -32030 });
      const monitor = vendor.startTask('monitor', { executionMode: 'background' });
      const unlistedBackground = vendor.startTask('bash', { executionMode: 'background', unlisted: true });
      const unlistedForeground = vendor.startTask('bash', { executionMode: 'foreground', unlisted: true });

      vendor.holdTaskList(list.promise);
      await conversation.stop();
      expect((await conversation.outcome()).status).toBe('cancelled');

      await conversation.send('Continue after Stop');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(3));
      const next = vendor.startTask('bash', { executionMode: 'foreground' });
      list.resolve();
      await vi.waitFor(() => expect(vendor.readRunningTasks()).toEqual([kept, refused, unlistedForeground, next]));
      expect(vendor.taskRequests).toEqual([
        { method: 'task/list' },
        { method: 'task/stop', taskId: refused },
        { method: 'task/stop', taskId: monitor },
        { method: 'task/stop', taskId: unlistedBackground },
      ]);

      await vendor.say('Ready again.');
      await vendor.finishTurn();
      expect((await conversation.outcome()).status).toBe('completed');
      expect(conversation.shown()).toContain('Ready again.');
    } finally {
      list.resolve();
      await conversation.dispose();
    }
  });
});

it.each([['Session', openSession], ['background Run', startRun]] as const)(
  'finishes a %s when the terminal notification falls in a Muse gap', async (_surface, start) => {
    await withMuseEngine(async engine => {
      const conversation = await start(engine, 'First message');
      try {
        await vi.waitFor(() => expect(engine.vendor.prompts).toHaveLength(1), { timeout: 15_000 });
        engine.vendor.finishAcrossGap('Answer recovered from Muse history');
        const outcome = await conversation.outcome();
        expect(outcome.status, outcome.reason).toBe('completed');
        expect(conversation.shown()).toContain('Answer recovered from Muse history');
      } finally { await conversation.dispose(); }
    });
  },
);
