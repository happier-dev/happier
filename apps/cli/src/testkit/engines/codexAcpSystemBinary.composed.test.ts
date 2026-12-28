import { expect, it, vi } from 'vitest';

import { withSystemCodexAcpEngine } from './acp';
import { openSession } from './host';

it('starts a Session with only the system Codex ACP executable available', () =>
  withSystemCodexAcpEngine(async engine => {
    const session = await openSession(engine, 'Answer from the system install.');
    try {
      await vi.waitFor(() => expect(engine.vendor.prompts.map(prompt => prompt.text)).toContain('Answer from the system install.'));
      await engine.vendor.say('The system install answered.');
      await engine.vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await session.dispose();
    }
  }));
