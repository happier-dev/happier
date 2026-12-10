import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { AUTH_TOKEN_KIND_AUTHORITIES } from '@happier-dev/protocol/auth/authToken';
import { SavedSecretResourceMaterialsResponseV1Schema } from '@happier-dev/protocol/account/settings/savedSecretCatalogV1';
import { formatSharedSavedSecretRefV1 } from '@happier-dev/protocol/account/settings/savedSecretReferenceV1';
import fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';

import { configuration, reloadConfiguration } from '@/configuration';
import { createExternalMcpServer } from '@/mcp/createExternalMcpServer';
import { writeStoredCredentialsForServerId } from '@/persistence';
import { registerAccountHomeHttp } from '@/session/actions/widgetApproval.testkit';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';

it('lists only the signed Account’s Saved Secret metadata in standalone MCP', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-stdio-secrets-'));
  const home = fastify();
  const client = new Client({ name: 'saved-secrets-stdio-test', version: '1' });
  onTestFinished(async () => {
    await home.close();
    resetActiveAccountSettingsSnapshotForTests();
    vi.unstubAllEnvs();
    reloadConfiguration();
    await rm(root, { recursive: true, force: true });
  });

  const accountId = 'secret-owner';
  const claims = { sub: accountId, provenance: { v: 1, kind: 'terminal', authority: AUTH_TOKEN_KIND_AUTHORITIES.terminal } };
  const token = `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.signature`;
  const credentials = { token, encryption: null, credentialProvenance: 'stored_session' as const };
  const features = registerAccountHomeHttp(home, { accountId, serverId: 'srv_saved_secrets_mcp' });
  home.get('/v1/features', async () => features);
  home.get('/v1/features/authenticated', async () => features);

  const resource = (resourceId: string, ownerAccountId: string, relationship: 'owner' | 'recipient') => ({
    resourceId, encryptionMode: 'plain', recipientEnvelope: null,
    storedContent: { t: 'plain', v: { v: 1, name: resourceId, kind: 'apiKey', value: 'synthetic-private-value' } },
    entry: { ref: formatSharedSavedSecretRefV1(resourceId), source: 'shared_resource', relationship, ownerAccountId,
      name: resourceId, kind: 'apiKey', revision: 1, materialStatus: 'ready', deploymentReferenceState: 'unreferenced',
      capabilities: { use: true, rename: true, rotate: true, manageAccess: true, delete: true } },
  });
  const catalog = SavedSecretResourceMaterialsResponseV1Schema.parse({ resources: [
    resource('owned-key', accountId, 'owner'),
    resource('shared-key', 'other-account', 'recipient'),
  ] });
  home.get('/v1/account/saved-secrets/resources/materials', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${token}`) return reply.code(401).send({ error: 'unauthorized' });
    return catalog;
  });

  const endpoint = await home.listen({ port: 0, host: '127.0.0.1' });
  vi.stubEnv('HAPPIER_HOME_DIR', root);
  vi.stubEnv('HAPPIER_SERVER_URL', endpoint);
  vi.stubEnv('HAPPIER_WEBAPP_URL', endpoint);
  vi.stubEnv('HAPPIER_TOKEN', undefined);
  vi.stubEnv('HAPPIER_SESSION_REQUESTER_CREDENTIAL_FILE', undefined);
  reloadConfiguration();
  await writeStoredCredentialsForServerId(configuration.activeServerId, credentials);
  const { mcp } = createExternalMcpServer({
    credentials, daemonControlTarget: null,
    serverFeaturesSnapshot: { status: 'ready', provenance: 'authenticated', features },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await mcp.connect(serverTransport);
    await client.connect(clientTransport);
    const outcome = await client.callTool({ name: 'action_execute', arguments: { actionId: 'secrets.list', input: {} } });
    if (!Array.isArray(outcome.content) || outcome.content[0]?.type !== 'text') throw new Error('Missing MCP result');
    expect({ isError: outcome.isError ?? false, data: JSON.parse(outcome.content[0].text) }).toEqual({
      isError: false,
      data: {
        secrets: [{ secretId: 'owned-key', secretRef: formatSharedSavedSecretRefV1('owned-key'),
          name: 'owned-key', kind: 'apiKey', updatedAt: 1 }],
        sources: [],
      },
    });
  } finally {
    await client.close();
    await mcp.close();
  }
});
