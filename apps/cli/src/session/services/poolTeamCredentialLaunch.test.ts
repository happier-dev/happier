import { createServer } from 'node:http';
import { once } from 'node:events';
import { ProviderConnectionIdSchema } from '@happier-dev/protocol';
import { expect, it } from 'vitest';

import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { readPoolTeamModels, resolvePoolRunTeamAccount } from './poolTeamCredentialLaunch';

it('asks the computer\'s own Home for the models of the shared account that is active in a pool', async () => {
  const service = { pluginId: 'acme.pool', localId: 'account' };
  const reads: string[] = [];
  const home = createServer((request, response) => {
    const path = request.url!.split('?')[0]!;
    reads.push(path);
    request.resume();
    response.setHeader('content-type', 'application/json');
    if (path === '/v4/connect/qualified/group') {
      response.end(JSON.stringify({ group: { v: 1, ref: { service, groupId: 'pool' }, incarnation: 'pool-incarnation', displayName: 'Pool',
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, activeConnectedAccountId: null, activeTeamCredentialMemberKey: 'member',
        generation: 1, runtimeStateRevision: 1, state: {}, createdAt: 1, updatedAt: 1,
        members: [{ v: 1, memberKey: 'member', teamCredential: { teamId: 'team', resourceId: 'team-account' },
          priority: 0, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] } }));
      return;
    }
    if (path.startsWith('/v1/teams/credential-resources/entitled/')) {
      response.end(JSON.stringify({ nextCursor: null, resources: [] }));
      return;
    }
    response.writeHead(404).end('{}');
  });
  home.listen(0, '127.0.0.1');
  await once(home, 'listening');
  try {
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Expected a TCP Home');
    const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.fixture`;
    await expect(readPoolTeamModels({ target: { kind: 'group', service, groupId: 'pool' }, signal: new AbortController().signal,
      applications: [{ agentTargetKey: 'agent:acme.run/agent', implementationIdentity: { pluginId: 'acme.gateway', localId: 'gateway' },
        endpointTemplateId: 'api', protocol: 'openai-responses' }],
      credentials: { token, encryption: null }, serverHttpBaseUrl: `http://127.0.0.1:${address.port}` })).resolves.toEqual([]);
    expect(reads.some(path => path.startsWith('/v1/teams/credential-resources/entitled/'))).toBe(true);
  } finally {
    home.closeAllConnections();
    home.close();
  }
});

it('leaves an unnamed account choice to the Run while no shared account pays, so its default accounts still apply', async () => {
  const run = { connectedServices: undefined };
  const decided = await resolvePoolRunTeamAccount({
    contributes: { providersByContributionKey: new Map() },
    ref: { agentTargetKey: 'agent:acme.run/agent', providerConnectionId: ProviderConnectionIdSchema.parse('pc_gateway'), modelId: 'model' },
    connectedServices: null,
    readProviderSettings: async () => null,
    // A guest's gateway can't be read inside their Session's process; its own admission on this computer answers for it.
    readOfferingTarget: async () => { throw new Error('No pool is involved'); },
    openHome: async () => { throw new Error('No pool is involved'); },
  });
  expect(decided.teamCredentialModel).toBeUndefined();
  // Null would mean the person chose to run without any account.
  expect({ ...run, ...decided }.connectedServices).toBeUndefined();
});
