import { expect, it } from 'vitest';
import fastify from 'fastify';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { FeaturesResponseSchema } from '@happier-dev/protocol';
import { configuration } from '@/configuration';
import { readStoredCredentialsForServerId, removeStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createAccountEncryptionCurrentnessFixture, createSessionNotificationContextFixture, createCompactSessionListQueryResponseFixture, createSessionReadBatchResponseFixture } from '@/testkit/backends/sessionFixtures';
import { installAxiosFastifyAdapter } from '@/testkit/http/axiosAdapter';
import { createRequesterCurrentnessSocketHarness } from '@/testkit/backends/requesterCurrentnessSocketHarness';
import { createExternalMcpServer } from './createExternalMcpServer';

it('lists the Account\'s Sessions for an MCP client that uses this computer\'s sign-in', async () => {
  const serverId = configuration.activeServerId;
  const previous = await readStoredCredentialsForServerId(serverId);
  const credentials = { token: `header.${Buffer.from(JSON.stringify({ sub: 'list-owner',
    tokenEpoch: 1, provenance: { v: 1, kind: 'account', authority: 'present_user' } })).toString('base64url')}.signature`,
    credentialProvenance: 'stored_session' as const, encryption: null };
  await writeStoredCredentialsForServerId(serverId, credentials);
  const app = fastify();
  const updates = await createRequesterCurrentnessSocketHarness();
  const restore = installAxiosFastifyAdapter({ app, origin: 'http://list.test' });
  const rows = ['first-session', 'second-session'].map(id => ({ ...createSessionNotificationContextFixture(id), ownerAccountId: 'list-owner',
    origin: { kind: 'none' as const }, encryptionMode: 'plain' as const, metadata: JSON.stringify({}) }));
  app.get('/v1/account/encryption/currentness', async () => createAccountEncryptionCurrentnessFixture());
  app.get('/v1/account/encryption', async () => ({ mode: 'plain', updatedAt: 1 }));
  app.post('/v2/sessions/read-batch', async request => createSessionReadBatchResponseFixture({ request: request.body, sessions: rows }));
  app.get('/v2/sessions', async (request, reply) => {
    if (request.headers.authorization !== `Bearer ${credentials.token}`) return reply.code(401).send({ error: 'unauthorized' });
    return createCompactSessionListQueryResponseFixture({ sessions: rows,
      nextCursor: null, hasNext: false, attentionNextCursor: null, attentionHasNext: false });
  });
  const runtime = runWithServerHttpBaseUrl('http://list.test', () => createExternalMcpServer({ credentials,
    serverFeaturesSnapshot: { status: 'ready', provenance: 'authenticated', features: FeaturesResponseSchema.parse({
      features: { sessions: { enabled: true } }, capabilities: {},
    }) },
  }));
  const client = new Client({ name: 'session-list-composition', version: '1' }, { capabilities: {} });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await runtime.mcp.connect(serverTransport);
    await client.connect(clientTransport);
    expect((await client.listTools()).tools.map(tool => tool.name)).toContain('session_list');
    const result = CallToolResultSchema.parse(await client.callTool({ name: 'session_list', arguments: {} }));
    const content = result.content.find(item => item.type === 'text');
    if (content?.type !== 'text') throw new Error('Missing tool result');
    expect(result.isError, content.text).not.toBe(true);
    expect(JSON.parse(content.text)).toMatchObject({ sessions: [{ id: 'first-session' }, { id: 'second-session' }] });
  } finally {
    await client.close();
    await runtime.mcp.close();
    await updates.close();
    restore();
    await app.close();
    if (previous) await writeStoredCredentialsForServerId(serverId, previous);
    else await removeStoredCredentialsForServerId(serverId);
  }
});
