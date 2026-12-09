import { expect, it } from 'vitest';

import { resolveTerminalHostCreationFailure } from '@/integrations/terminal/host/errors';

import { createAgentManagerTerminalHostAdapter } from './adapter';
import { createAgentManagerClient } from './client';

it('reports failed private handoff preparation without claiming it created a terminal', async () => {
  const client = createAgentManagerClient({ binary: 'agent-manager', environment: {}, async exec() {
    throw new Error('The system boundary must not be reached before launch authorization');
  } });
  const adapter = createAgentManagerTerminalHostAdapter({ client });
  const error = await adapter.createOrAttachHost({
    sessionName: 'happier-test', workingDirectory: '/work', spawnArgv: [], spawnEnv: {}, isolatedEnv: true,
  }).catch((failure: unknown) => failure);

  expect(resolveTerminalHostCreationFailure(error)).toMatchObject({
    creationDisposition: 'not_created',
    cleanupIncomplete: false,
  });
});
