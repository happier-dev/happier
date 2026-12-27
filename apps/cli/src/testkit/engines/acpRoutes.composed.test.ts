import { expect, it, vi } from 'vitest';

import { withCodexAcpEngine, withOpenCodeAcpEngine } from './acp';
import { openSession } from './host';

it.each([
  ['Codex', withCodexAcpEngine],
  ['OpenCode', withOpenCodeAcpEngine],
] as const)('%s answers a Session prompt over ACP', (_agent, withEngine) => withEngine(async engine => {
  const prompt = 'Reply with the ACP smoke answer.';
  const session = await openSession(engine, prompt);
  try {
    await vi.waitFor(() => expect(engine.vendor.prompts.map(entry => entry.text)).toEqual([expect.stringContaining(prompt)]));
    await engine.vendor.say('The ACP smoke answer.');
    await engine.vendor.finishTurn();
    expect(await session.outcome()).toEqual({ status: 'completed', reason: '' });
    expect(session.shown()).toContain('The ACP smoke answer.');
  } finally {
    await session.dispose();
  }
}));
