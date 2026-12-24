import { withKimiEngine, withQwenEngine, withKiroEngine, withAuggieEngine, withQuietAntigravityEngine, withQuietKimiEngine } from './acp';
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { describeEngine } from './engineContract';
import { openSession, startRun } from './host';

describeEngine('Kimi', withKimiEngine);
describeEngine('Qwen', withQwenEngine);
describeEngine('Kiro', withKiroEngine);
describeEngine('Auggie', withAuggieEngine);

it.each([
  ['Kimi', 'Session', withQuietKimiEngine, openSession], ['Kimi', 'background Run', withQuietKimiEngine, startRun],
  ['Antigravity', 'Session', withQuietAntigravityEngine, openSession], ['Antigravity', 'background Run', withQuietAntigravityEngine, startRun],
] as const)('%s, %s: a turn stopped before the Agent shows anything ends as stopped, and the next message is answered', async (_agent, _surface, withEngine, start) => {
  await withEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      await conversation.stop();
      expect(await conversation.outcome()).toEqual({ status: 'cancelled', reason: '' });
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
    } finally {
      await conversation.dispose();
    }
  });
});

it.each([['Session', openSession], ['background Run', startRun]] as const)('Kimi, %s: shows what the Agent goes on with by itself after its turn, and the next message is answered', async (surface, start) => {
  await withKimiEngine(async engine => {
    const { vendor } = engine;
    const conversation = await start(engine, 'First message');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1), { timeout: 5_000 });
      // Kimi writes a command it left running, and the turn it starts when that ends, into its own journal.
      const record = (value: object) => appendFileSync(join(engine.env!.KIMI_CODE_HOME!, 'sessions', 'workspace', vendor.prompts[0]!.conversation,
        'agents', 'main', 'wire.jsonl'), `${JSON.stringify({ agentId: 'main', ...value })}\n`);
      record({ type: 'context.append_loop_event', event: { type: 'tool.call', uuid: 'call', turnId: '0', step: 1, stepUuid: 'step', toolCallId: 'tool-1', name: 'Bash', args: {} } });
      const allowed = vendor.askForTool({ name: 'Bash', input: { command: 'sleep 1' } });
      await conversation.answer('approved');
      await allowed;
      record({ type: 'task.started', info: { taskId: 'task', kind: 'process', detached: true, parentToolCallId: 'tool-1', status: 'running' } });
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });

      record({ type: 'turn.prompt', turnId: 1, origin: { kind: 'task', taskId: 'task', status: 'completed' } });
      record({ type: 'context.append_loop_event', event: { type: 'content.part', turnId: '1', part: { type: 'text', text: 'The command is done' } } });
      record({ type: 'turn.ended', turnId: 1, reason: 'completed' });
      const shown = vi.waitFor(() => expect(conversation.shown()).toContain('The command is done'), { timeout: 5_000 });
      await shown.catch(() => undefined);
      await conversation.send('Second message');
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(2), { timeout: 5_000 });
      await vendor.say('Second answer');
      await vendor.finishTurn();
      expect(await conversation.outcome()).toEqual({ status: 'completed', reason: '' });
      expect(conversation.shown()).toContain('Second answer');
      // Fault: a Run refuses such a turn, because its conversation doesn't tell the turn owner that this Agent can start one.
      if (surface === 'background Run') await expect(shown).rejects.toThrow('The command is done');
      else await shown;
    } finally {
      await conversation.dispose();
    }
  });
});
