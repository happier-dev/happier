import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { DEFAULT_PROVIDER_SETTINGS_V1, ProviderConnectionIdSchema, ProviderSettingsV1Schema, QualifiedConnectedAccountGroupRefSchema } from '@happier-dev/protocol';
import { parseQualifiedConnectedAccountV4StructuredQueryValue } from '@happier-dev/protocol/connect/qualifiedConnectedAccountsV4QueryCodec';
import { TeamCredentialResourceReadInputV1Schema } from '@happier-dev/protocol/teams/credentials/resourceV1';
import { expect, it } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { withConfiguredDaemonTestHome } from '@/daemon/testkit/fakeDaemonLifecycle.testkit';
import { createManagedRunLaunchFixture } from '@/providers/lifecycle/managedRunLaunch.testkit';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { readPoolActiveTeamCredential, readPoolTeamModels, resolvePoolRunTeamAccount } from './poolTeamCredentialLaunch';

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


it('chooses a borrowed pool for the model that only its non-active source account offers', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'borrowed-pool-launch-' }, async ({ homeDir }) => {
    const fixture = await createManagedRunLaunchFixture({ directory: join(homeDir, 'fixture'), happyHomeDir: homeDir, physicalGateway: true,
      sourceEnvelopeTransport: 'cpx-v1', upstreamUrl: 'http://127.0.0.1:8123/responses' });
    const service = { pluginId: 'acme.shared-registry', localId: 'accounts' };
    const team = { teamId: 'team', resourceId: 'team-account' };
    const home = createServer((request, response) => {
      const url = new URL(request.url!, 'http://localhost');
      if (url.pathname !== '/v4/connect/qualified/group') { response.writeHead(404).end('{}'); return; }
      const group = parseQualifiedConnectedAccountV4StructuredQueryValue(QualifiedConnectedAccountGroupRefSchema, url.searchParams.get('group'));
      const borrowed = group.groupId === 'borrowed';
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ group: { v: 1, ref: group, incarnation: 'pool-incarnation', displayName: 'Pool',
        policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2, activeConnectedAccountId: borrowed ? null : 'local',
        ...(borrowed ? { activeTeamCredentialMemberKey: 'member' } : {}), generation: 1, runtimeStateRevision: 1,
        state: {}, createdAt: 1, updatedAt: 1, members: [{ v: 1,
          ...(borrowed ? { memberKey: 'member', teamCredential: team } : { connectedAccountId: 'local' }),
          priority: 0, enabled: true, state: {}, createdAt: 1, updatedAt: 1 }] } }));
    });
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    try {
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Expected a TCP Home');
      const token = `fixture.${Buffer.from(JSON.stringify({ sub: 'owner' })).toString('base64url')}.fixture`;
      const settings = ProviderSettingsV1Schema.parse({ ...DEFAULT_PROVIDER_SETTINGS_V1, connections: fixture.providerSettings.connections.map(connection => ({
        ...connection, purposeBindingDefaults: {
          borrowed: { kind: 'group', service, groupId: 'borrowed' },
          local: { kind: 'group', service, groupId: 'local' },
        },
      })) });
      const picked = await runWithServerHttpBaseUrl(`http://127.0.0.1:${address.port}`, () => readPoolActiveTeamCredential({
        contributes: fixture.contributes,
        ref: { agentTargetKey: fixture.agentTargetKey, providerConnectionId: ProviderConnectionIdSchema.parse('run-gateway'), modelId: 'standin-y' },
        connectedServices: null,
        readProviderSettings: async () => settings,
        openHome: async () => ({ token, homeDomainAction: async request => {
          expect(request.actionId).toBe('teams.credentials.entitled.list');
          const { application, brokerModelId, resourceId, teamId } = TeamCredentialResourceReadInputV1Schema.parse(request.input);
          expect({ resourceId, teamId }).toEqual(team);
          expect(application).toBeDefined();
          // The shared source's active account offers X. Asking specifically for Y opens its other account.
          const modelId = brokerModelId === 'standin-y' ? 'standin-y' : 'standin-x';
          return { nextCursor: null, resources: [{ id: team.resourceId, teamId: team.teamId, displayName: null,
            resourceRevision: 1, readiness: { kind: 'available' }, recoveryAction: null, mayBroker: true, mayReceiveDirect: false,
            directMaterialState: 'never_delivered', sessionUsePolicy: 'personal_allowed',
            sourcePresentation: { kind: 'connected_service', service },
            providerModels: [{ application, descriptor: { id: modelId, name: modelId }, sourceRevision: 'source-1',
              availability: 'available', selection: { kind: 'team_credential_provider_model', ...team,
                expectedResourceRevision: 1, deliveryMode: 'brokered', agentTargetKey: fixture.agentTargetKey, modelId } }] }] };
        } }),
      }));
      expect(picked).toEqual(team);
    } finally {
      home.closeAllConnections();
      await new Promise<void>(resolve => home.close(() => resolve()));
      await fixture.cleanup();
    }
  });
});
