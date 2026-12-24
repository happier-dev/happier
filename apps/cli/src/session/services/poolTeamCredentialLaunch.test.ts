import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { expect, it } from 'vitest';

import { resolvePoolRunTeamAccount } from './poolTeamCredentialLaunch';

it('leaves an unnamed account choice to the Run while no shared account pays, so its default accounts still apply', async () => {
  const run = { connectedServices: undefined };
  const decided = await resolvePoolRunTeamAccount({
    contributes: { providersByContributionKey: new Map() },
    ref: { agentTargetKey: 'agent:acme.run/agent', providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'model' },
    connectedServices: null,
    readProviderSettings: async () => null,
    openHome: async () => { throw new Error('No pool is involved'); },
  });
  expect(decided.teamCredentialModel).toBeUndefined();
  // Null would mean the person chose to run without any account.
  expect({ ...run, ...decided }.connectedServices).toBeUndefined();
});
