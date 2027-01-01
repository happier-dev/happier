import { join } from 'node:path';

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

it.each([undefined, 'ask'] as const)('handles the first configured ACP edit in YOLO with workspace writes set to %s', workspaceWrites =>
  withCustomAcpEngine(async engine => {
    const { cwd, vendor } = engine;
    const session = await openSession({ ...engine, workspaceWrites }, 'Edit the sample file', undefined, undefined, undefined, 'yolo');
    try {
      await vi.waitFor(() => expect(vendor.prompts).toHaveLength(1));
      const response = vendor.askForFileEdit({ path: join(cwd, 'sample.txt'), oldText: '', newText: 'Sample\n' });
      const first = await Promise.race([
        response,
        vi.waitFor(() => expect(session.openAsks).toBe(1)).then(() => 'asked'),
      ]);
      if (workspaceWrites === 'ask') {
        expect(first).toBe('asked');
        await session.answer('approved');
        await expect(response).resolves.toBe('allowed');
      } else {
        expect(first).toBe('allowed');
        expect(session.openAsks).toBe(0);
      }
      await vendor.finishTurn();
      expect(await session.outcome()).toMatchObject({ status: 'completed' });
    } finally {
      await session.dispose();
    }
  }));
