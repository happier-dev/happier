import { expect, it, vi } from 'vitest';

import { withCustomAcpEngine, withDevinEngine } from './acp';
import { describeEngine } from './engineContract';
import { openSession } from './host';

describeEngine('Devin', withDevinEngine);
describeEngine('Custom ACP', withCustomAcpEngine);

it('advertises forms and returns the selected schema value in a configured ACP session', () => withCustomAcpEngine(async engine => {
  const { vendor } = engine;
  const session = await openSession(engine, 'Ask me to choose a branch');
  try {
    await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
    expect(vendor.supportsFormElicitation).toBe(true);

    const reply = vendor.requestAcpExtension!('elicitation/create', {
      mode: 'form',
      message: 'Choose a branch',
      requestedSchema: {
        type: 'object',
        properties: {
          branch: {
            type: 'string',
            title: 'Which branch?',
            oneOf: [{ const: 'refs/heads/main', title: 'Main' }, { const: 'refs/heads/dev', title: 'Development' }],
          },
        },
        required: ['branch'],
      },
    });
    void reply.catch(() => undefined);
    await vi.waitFor(() => expect(session.openAsks).toBe(1));
    await session.answerQuestions(['Development']);
    await expect(reply).resolves.toEqual({ action: 'accept', content: { branch: 'refs/heads/dev' } });
    await vendor.finishTurn();
    expect(await session.outcome()).toMatchObject({ status: 'completed' });
  } finally {
    await session.dispose();
  }
}));
