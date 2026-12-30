import { expect, it, vi } from 'vitest';

import { withCodexAcpEngine, withCopilotEngine } from './acp';
import { openSession } from './host';
import { withOpenCodeEngine } from './opencode';
import { withPiEngine } from './pi';

it.each([
  { name: 'OpenCode', withEngine: withOpenCodeEngine, mode: 'read-only' },
  { name: 'Pi', withEngine: withPiEngine, mode: 'read-only' },
  { name: 'Copilot', withEngine: withCopilotEngine, mode: 'read-only' },
  { name: 'Codex ACP', withEngine: withCodexAcpEngine, mode: 'read-only' },
  { name: 'Codex ACP with the same permission', withEngine: withCodexAcpEngine, mode: 'default' },
] as const)('answers twice in a fresh $name conversation after /clear', ({ withEngine, mode, name }) =>
  withEngine(async engine => {
    const { vendor } = engine;
    const session = await openSession(engine, 'Remember the old conversation.');
    const readPrompt = (index: number) => vi.waitFor(() => {
      const failure = session.readOutcomes().find(outcome => outcome.status === 'failed');
      if (failure) return failure;
      const prompt = vendor.prompts[index];
      if (!prompt) throw new Error('Waiting for the vendor to receive input');
      return prompt;
    });

    try {
      const old = await readPrompt(0);
      expect(old).toMatchObject({ text: expect.stringContaining('Remember the old conversation.') });
      await vendor.say('Old answer.');
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');

      await session.send('/clear');
      await session.send('Answer in the cleared conversation.', mode);
      const cleared = await readPrompt(1);
      expect(cleared).toMatchObject({
        text: expect.stringContaining('Answer in the cleared conversation.'),
        resumed: null,
      });
      if (!('conversation' in cleared) || !('conversation' in old)) throw new Error('Expected delivered prompts');
      expect(cleared.conversation).not.toBe(old.conversation);
      if (name === 'OpenCode') {
        await expect(vendor.askForTool({ name: 'Write', input: { filePath: 'sample', content: 'one' } }))
          .resolves.toBe('refused');
      }
      await vendor.say('New answer.');
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');

      await session.send('Continue in the cleared conversation.', mode);
      expect(await readPrompt(2)).toMatchObject({
        text: expect.stringContaining('Continue in the cleared conversation.'),
        conversation: cleared.conversation,
      });
      await vendor.say('Follow-up answer.');
      await vendor.finishTurn();
      expect((await session.outcome()).status).toBe('completed');
      expect(session.shown()).toContain('Follow-up answer.');
    } finally {
      await session.dispose();
    }
  }));
