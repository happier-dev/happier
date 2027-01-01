import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import { CallToolResultSchema } from "@modelcontextprotocol/core";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { StdioServerTransport } from "@modelcontextprotocol/server/stdio";
import { ExternalActionRequestEnvelopeSchema, ExternalActionRequestEnvelopeV2Schema } from '@happier-dev/protocol/actions';
import { getActionSpec } from '@happier-dev/protocol/actions/actionSpecs';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1 } from '@happier-dev/protocol/auth/accountApiTokens';
import { API_TOKEN_ENCRYPTED_CONTENT_REFUSAL, formatAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { projectExternalActionHttpError } from '@happier-dev/protocol/actions/externalActionHttpError';
import { createApiTokenEmbedSessionRecipientV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { deriveLimitedApiTokenSecretV1 } from '@happier-dev/protocol/crypto/keyDerivation';
import { createXWingDraft11Recipient } from '@happier-dev/protocol/crypto/xWingDraft11';
import { deriveApiTokenPermissionKeyHashV1, signEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';
import { sealSessionEmbedRecipientEnvelopeV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';
import { SESSION_DETAIL_EMBED_RECIPIENT_HEADER } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { withCliApiToken } from '@/auth/cliApiToken';
import { connectMcpStdioTransport } from '@/cli/commands/mcp/deps';
import type { ProjectedPluginToolCatalogEntry } from '@/plugins/runtime/toolCatalog';
import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { publishAccountActionSettings } from '@/testkit/accountActionSettings';
import { resetActiveAccountSettingsSnapshotForTests } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { createExternalMcpServer } from './createExternalMcpServer';

describe('createExternalMcpServer with an API token', () => {
  afterEach(() => resetActiveAccountSettingsSnapshotForTests());

  it.each([
    { targets: { sessions: ['c123456789012345678901234'], machines: [] }, code: 'e2ee_machine_required', error: API_TOKEN_ENCRYPTED_CONTENT_REFUSAL },
    { targets: null, code: 'machine_offline' },
  ] as const)('reports why an encrypted token without a computer cannot list Sessions ($code)', async (scenario) => {
    const { targets, code } = scenario;
    const credentialId = '11111111-1111-4111-8111-111111111111';
    const accountId = 'account-1';
    const bearer = `hap_v1_${credentialId}_${'A'.repeat(43)}`;
    const token = formatAccountApiTokenCredentialV1({
      bearer, accountId, serverIdentityId: 'srv_sdk', wrappingSecret: 'A'.repeat(43),
      contentPublicKey: `${'A'.repeat(43)}=`, permissionKeyHash: 'A'.repeat(43),
    });
    const app = Fastify();
    const paths: string[] = [];
    app.addHook('onRequest', async request => {
      paths.push(request.url);
      expect(request.headers.authorization).toBe(`Bearer ${bearer}`);
    });
    // The requester can see zero Machines even when its Account has active Machines.
    app.get('/v1/machines', async () => []);
    app.get(ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1, async () => ({
      accountId, accountEncryptionMode: 'e2ee', credentialId, parentTokenId: null, expiresAt: null, embedConfig: null,
      grant: { ...API_TOKEN_FULL_GRANT_V1, targets },
    }));
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      await withCliApiToken(token, async () => {
        const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
          credentials: { token: bearer, encryption: null, credentialProvenance: 'api_token' },
        }));
        const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: 'pat-session-list-test', version: '1' });
        try {
          await mcp.connect(serverTransport);
          await client.connect(clientTransport);
          const result = CallToolResultSchema.parse(await client.callTool({ name: 'session_list', arguments: {} }));
          expect(result.isError).toBe(true);
          const text = result.content.find(content => content.type === 'text');
          const failure = text?.type === 'text' ? JSON.parse(text.text) : null;
          expect(failure).toMatchObject({
            errorCode: code,
            ...('error' in scenario ? { error: scenario.error } : {}),
          });
          expect(JSON.stringify(result)).not.toContain('c123456789012345678901234');
          expect(paths.filter(path => path.startsWith('/v1/actions/'))).toEqual([]);
        } finally {
          await client.close();
          await mcp.close();
        }
      });
    } finally {
      await app.close();
    }
  });

  it.each(['action', 'session key'] as const)('preserves a Home refusal of the %s over stdio', async refusedAt => {
    const sessionId = 'c123456789012345678901234';
    const actionId = refusedAt === 'action' ? 'session.transcript.get' : 'session.status.get';
    const errorCode = 'credential_scope_denied';
    const tokenId = '11111111-1111-4111-8111-111111111111';
    const accountId = 'account-stdio';
    const homeId = 'srv_stdio';
    const contentRoot = new Uint8Array(32).fill(5);
    const wrappingSecret = deriveLimitedApiTokenSecretV1(contentRoot, { homeId, accountId, tokenId });
    const contentPublicKey = encodeBase64(new Uint8Array(32).fill(6), 'base64');
    const bearer = `hap_v1_${tokenId}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`;
    const recipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
    const recipientPublicKey = encodeBase64(recipient.publicKey, 'base64url');
    const grant = { ...API_TOKEN_FULL_GRANT_V1, targets: { sessions: [sessionId], machines: [] },
      // Only a token that may read the conversation fetches the Session key for a status read.
      actions: { families: [], ids: refusedAt === 'action' ? ['session.status.get'] : ['session.status.get', 'session.transcript.get'] } };
    const installation = await createXWingDraft11Recipient(new Uint8Array(32).fill(9));
    const binding = await signEmbedSessionRecipientBindingV2({ contentRoot, randomBytes: length => crypto.getRandomValues(new Uint8Array(length)), payload: {
      v: 2, homeId, accountId, tokenId, recipientPublicKey, grant, expiresAt: null,
      computers: [{ machineId: 'owner-computer', installationId: 'owner-installation',
        installationXWingPublicKey: encodeBase64(installation.publicKey, 'base64url') }],
    } });
    const token = formatAccountApiTokenCredentialV1({ bearer, accountId, serverIdentityId: homeId, contentPublicKey,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
      permissionKeyHash: await deriveApiTokenPermissionKeyHashV1(contentRoot) });
    const home = Fastify();
    const reached: string[] = [];
    const privateDetail = 'private-http-response-detail';
    home.addHook('onRequest', async request => {
      expect(request.headers.authorization === `Bearer ${bearer}`).toBe(true);
    });
    home.get('/v1/machines', async () => []);
    home.get(ACCOUNT_API_TOKEN_SELF_HTTP_PATH_V1, async () => ({
      accountId, accountEncryptionMode: 'e2ee', credentialId: tokenId, parentTokenId: null, expiresAt: null, grant, embedConfig: null,
    }));
    home.post(ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, async () => ({
      v: 1, accountId, tokenId, encryptionAccess: { v: 3, serverIdentityId: homeId, contentPublicKey,
        embedSessionRecipientPublicKey: recipientPublicKey, embedSessionRecipientBinding: binding },
    }));
    home.get(`/v2/sessions/${sessionId}`, async (request, reply) => {
      expect(request.headers[SESSION_DETAIL_EMBED_RECIPIENT_HEADER]).toBe('1');
      reached.push('session key');
      if (refusedAt === 'session key') return reply.code(403).send({ error: errorCode });
      // Supply the key only to exercise the separate refusal at Action admission.
      const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: tokenId,
        recipientPublicKey, serverIdentityId: homeId, accountId, sessionId, sessionDataKey: new Uint8Array(32).fill(10),
        randomBytes: length => crypto.getRandomValues(new Uint8Array(length)) });
      return { session: { id: sessionId, seq: 0, createdAt: 0, updatedAt: 0, active: false, activeAt: 0,
        encryptionMode: 'e2ee', metadata: '{}', metadataVersion: 0, agentState: null, agentStateVersion: 0,
        dataEncryptionKey: encryptedDataKey } };
    });
    home.post(`/v1/actions/${actionId}`, async (request, reply) => {
      const envelope = ExternalActionRequestEnvelopeV2Schema.parse(request.body);
      expect(envelope.target).toEqual({ kind: 'session', sessionId });
      reached.push('action');
      const refusal = projectExternalActionHttpError(errorCode, envelope.requestId, undefined, {
        admissionStage: 'action_admission', grantReason: 'action_not_granted', actionId,
      });
      return reply.code(refusal.statusCode).send({ ...refusal.payload, details: { privateDetail } });
    });

    try {
      const endpoint = await home.listen({ port: 0, host: '127.0.0.1' });
      await withCliApiToken(token, async () => {
        const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
          credentials: { token: bearer, encryption: null, credentialProvenance: 'api_token' },
          defaultSessionId: sessionId,
        }));
        const stdin = new PassThrough();
        const stdout = new PassThrough();
        const transport = new StdioServerTransport(stdin, stdout);
        const client = new Client({ name: 'pat-stdio-refusal', version: '1' });
        try {
          await connectMcpStdioTransport(() => mcp, transport);
          await client.connect(new StdioServerTransport(stdout, stdin));
          const result = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
            arguments: { actionId, input: { sessionId } } }));
          expect(reached).toEqual(refusedAt === 'action' ? ['session key', 'action'] : ['session key']);
          expect(result.isError).toBe(true);
          const content = result.content.find(item => item.type === 'text');
          const serialized = JSON.stringify(result);
          expect([bearer, token, privateDetail].some(secret => serialized.includes(secret))).toBe(false);
          expect(content?.type === 'text' ? JSON.parse(content.text) : null).toMatchObject({ errorCode });
        } finally {
          await client.close();
          await transport.close();
          await mcp.close();
          stdin.destroy();
          stdout.destroy();
        }
      });
    } finally {
      await home.close();
    }
  });

  it.each([false, true])('executes a discoverable Session Action through the real PAT transport (direct override: %s)', async (direct) => {
    const token = 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43);
    publishAccountActionSettings(token, { v: 1, actions: direct
      ? {} : { 'session.status.get': { toolExposureModes: { mcp: 'discoverable_only' } } } });
    const sessionId = 'c123456789012345678901234';
    const spec = getActionSpec('session.status.get');
    if (!spec.outputSchema) throw new Error('Session status must declare its public output');
    const status = spec.outputSchema.parse({ session: { id: sessionId, createdAt: 1, updatedAt: 2, active: true, activeAt: 2, encryption: null } });
    const app = Fastify();
    const requests: unknown[] = [];
    // Home HTTP is the genuine system boundary. MCP registration, the Action
    // bridge, PAT executor, SDK, target selection and schemas all stay real.
    app.post('/v1/actions/session.status.get', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      const envelope = ExternalActionRequestEnvelopeSchema.parse(request.body);
      requests.push(envelope);
      expect(envelope).toMatchObject({ v: 1, target: { kind: 'session', sessionId }, input: { sessionId } });
      return { v: 1, actionId: spec.id, requestId: envelope.requestId, execution: { ok: true, result: status } };
    });
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const pluginToolCatalog = [{
      toolId: 'acme.review.plugin/review-tool', actionId: 'acme.review.plugin/review-start',
      name: 'acme_review_start', title: 'Review', description: 'A local-only plugin Action',
      inputSchema: { type: 'object' }, surfaces: ['mcp'],
    }] satisfies readonly ProjectedPluginToolCatalogEntry[];
    const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
      credentials: { token, encryption: null, credentialProvenance: 'api_token' },
      defaultSessionId: sessionId, pluginToolCatalog,
    }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'pat-mcp-test', version: '1' });
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const tools = await client.listTools();
      expect(tools.tools.some(tool => tool.name === 'session_status_get')).toBe(direct);
      expect(tools.tools.map(tool => tool.name)).not.toContain('acme_review_start');
      const response = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
        arguments: { actionId: 'session.status.get', input: {} } }));
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      const text = response.content.find(content => content.type === 'text');
      expect(text?.type === 'text' ? JSON.parse(text.text) : null).toEqual(status);
      expect(requests).toHaveLength(1);
      // The generic action_execute tool has no fixed output schema. The typed
      // tool publishes this Action's declared structured output to MCP clients.
      if (direct) {
        const named = CallToolResultSchema.parse(await client.callTool({ name: 'session_status_get', arguments: {} }));
        expect(named.isError, JSON.stringify(named)).not.toBe(true);
        expect(named.structuredContent).toEqual(status);
        expect(requests).toHaveLength(2);
      }
    } finally {
      await client.close();
      await mcp.close();
      await app.close();
    }
  });

  it.each([
    ['happier.database/actions/targets/connect', { label: 'Workbench', savedSecretRef: 'fixture-secret' }, { kind: 'approval_request_created', artifactId: 'fixture-review', actionId: 'action.invoke' }],
    ['happier.deploy.neon/actions/branches-list-read', { credentialRef: { service: { pluginId: 'happier.deploy.neon', localId: 'neon' }, accountId: 'neon-account' } }, { branches: [] }],
  ] as const)('passes %s through the public Action API on the selected Machine', async (actionId, input, receipt) => {
    const token = 'hap_v1_11111111-1111-4111-8111-111111111111_' + 'A'.repeat(43);
    const machineId = 'machine-tool-target';
    const split = actionId.indexOf('/actions/');
    const action = { pluginId: actionId.slice(0, split), localId: actionId.slice(split + '/actions/'.length) };
    const app = Fastify();
    const requests: unknown[] = [];
    // The local HTTP peer stands in for Home. All MCP and SDK dispatch stays real.
    app.post('/v1/actions/action.invoke', async request => {
      expect(request.headers.authorization).toBe(`Bearer ${token}`);
      const envelope = ExternalActionRequestEnvelopeSchema.parse(request.body);
      requests.push(envelope);
      expect(envelope).toMatchObject({ v: 1, target: { kind: 'machine', machineId }, input: { action, input } });
      return { v: 1, actionId: 'action.invoke', requestId: envelope.requestId, execution: { ok: true, result: receipt } };
    });
    const endpoint = await app.listen({ port: 0, host: '127.0.0.1' });
    const { mcp } = runWithServerHttpBaseUrl(endpoint, () => createExternalMcpServer({
      credentials: { token, encryption: null, credentialProvenance: 'api_token' },
    }));
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: 'pat-mcp-test', version: '1' });
    try {
      await mcp.connect(serverTransport);
      await client.connect(clientTransport);
      const response = CallToolResultSchema.parse(await client.callTool({ name: 'action_execute',
        arguments: { actionId, input, machineId } }));
      expect(response.isError, JSON.stringify(response)).not.toBe(true);
      const text = response.content.find(content => content.type === 'text');
      expect(text?.type === 'text' ? JSON.parse(text.text) : null).toEqual(receipt);
      expect(requests).toHaveLength(1);
    } finally {
      await client.close();
      await mcp.close();
      await app.close();
    }
  });
});
