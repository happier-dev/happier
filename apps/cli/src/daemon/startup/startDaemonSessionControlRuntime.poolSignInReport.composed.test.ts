import { expect, it, vi } from 'vitest';
import { QualifiedConnectedAccountGroupV4Schema, QualifiedConnectedAccountListResponseV4Schema } from '@happier-dev/protocol';
import { DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2 } from '@/daemon/connectedServices/accountGroups/selection/selectConnectedServiceAuthGroupCandidate';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contributionIdentity';

import type { startDaemonControlServer } from '@/daemon/controlServer';
import { sanitizeConnectedServiceRuntimeFailureClassification } from '@/daemon/connectedServices/runtimeAuth/sanitizeConnectedServiceRuntimeFailureClassification';
import { createInstalledProjectAgentDaemonFixture } from '@/daemon/testkit/installedProjectAgentDaemonFixture';

const boundary = vi.hoisted(() => ({ control: null as Parameters<typeof startDaemonControlServer>[0] | null }));
// Replace only the listener. The callback comes from the real daemon startup.
vi.mock('@/daemon/controlServer', async original => ({
  ...await original<typeof import('@/daemon/controlServer')>(),
  startDaemonControlServer: async (input: Parameters<typeof startDaemonControlServer>[0]) => {
    boundary.control = input;
    return { port: 43129, stop: async () => {} };
  },
}));

it('follows the current pool account when a reattached Session reports an older sign-in before registering', async () => {
  const service = { pluginId: 'happier.agent.claude', localId: 'claude-subscription' };
  const groupId = 'main';
  const revision = 'csr_aaaaaaaaaaaaaaaaaaaaaa';
  const members = ['first', 'second'];
  const group = QualifiedConnectedAccountGroupV4Schema.parse({
    v: 1, ref: { service, groupId }, incarnation: 'main-1', displayName: 'Main',
    policy: DEFAULT_CONNECTED_SERVICE_AUTH_GROUP_POLICY_V2,
    activeConnectedAccountId: 'second', generation: 2, runtimeStateRevision: 1, state: {},
    createdAt: 1, updatedAt: 2,
    members: members.map((connectedAccountId, index) => ({
      v: 1, connectedAccountId, priority: index + 1, enabled: true, state: {}, createdAt: 1, updatedAt: 2,
    })),
  });
  const accounts = QualifiedConnectedAccountListResponseV4Schema.parse({
    service, accounts: members.map(accountId => ({
      ref: { service, accountId }, status: 'connected', authenticationModeId: 'oauth',
      revisionSemantics: 'revisioned', credentialRevision: revision, configurationReady: true,
      configurationRevision: null, scopes: [],
    })),
  });
  const fixture = await createInstalledProjectAgentDaemonFixture(() => boundary.control, 'claude', true, undefined, undefined, {
    ordinaryAccountSession: true, reattachedFromDiskMarker: true,
    resolveQualifiedConnectedAccountV4Support: () => 'advertised',
    readAdditionalHttpResponse: async url => {
      const { pathname } = new URL(url);
      if (pathname === '/v4/connect/qualified/group') return { status: 200, data: { group } };
      if (pathname === '/v4/connect/qualified/accounts') return { status: 200, data: accounts };
      return undefined;
    },
  });
  expect(fixture.connectedServiceRuntimeRegistry.getBySessionId(fixture.sessionId)).toBeFalsy();

  const authorize = boundary.control?.authorizeConnectedServiceRuntimeAuthFailure;
  const classification = sanitizeConnectedServiceRuntimeFailureClassification({
    kind: 'auth_expired', serviceId: buildQualifiedPluginContributionKey(service), profileId: 'first', groupId,
    source: 'stable_provider_message',
  });
  if (!authorize || !classification) throw new Error('Missing daemon refusal intake');
  await expect(authorize({ sessionId: fixture.sessionId, classification })).resolves.toMatchObject({
    status: 'authorized',
    replacementGeneration: { status: 'observed_generation', activeProfileId: 'second', generation: 2, credentialRevision: revision },
  });
});
