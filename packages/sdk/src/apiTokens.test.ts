import { afterEach, describe, expect, it } from 'vitest';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import type { Socket } from 'node:net';

import { READ_ONLY_APPROVAL_PROFILE_ID } from '@happier-dev/protocol/actions/approvalProfileIdV1';
import { formatAccountApiTokenCredentialV1, parseAccountApiTokenCredentialV1 } from '@happier-dev/protocol/auth/accountApiTokenCredentialV1';
import { AccountApiTokenChildCreateRequestV1Schema } from '@happier-dev/protocol/auth/accountApiTokens';
import type { ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrantSchemaV1';
import { createFirstAccountPqEnrollmentFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { createApiTokenEmbedSessionRecipientV1, deriveApiTokenProofKeyPairV1 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { decodeBase64, encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { sealSessionEmbedRecipientEnvelopeV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';
import { projectVerifiedOtherResourceRecipientV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { connect } from './index.js';
import { openEmbedSessionDataKey } from './live/openSessionDataKey.js';

const PARENT_ID = '123e4567-e89b-42d3-a456-426614174000';
const PARENT = `hap_v1_${PARENT_ID}_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa`;
const CHILD_ID = '223e4567-e89b-42d3-a456-426614174001';
const GRANT: ApiTokenGrantV1 = {
  v: 1, actions: { families: [], ids: ['session.message.send'] },
  targets: { sessions: ['session-1'], machines: [] }, approve: false,
  origins: ['https://dashboard.example'], models: null, permissionModes: null, create: null,
};
const EXPIRES_AT = '2030-01-01T00:00:00.000Z';
const servers: Server[] = [];
const sockets = new Set<Socket>();

afterEach(async () => {
  for (const socket of sockets) socket.destroy();
  await Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
  servers.length = 0;
  sockets.clear();
});

async function endpoint(handler: RequestListener): Promise<string> {
  const server = createServer(handler);
  servers.push(server);
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected a TCP test endpoint.');
  return `http://127.0.0.1:${address.port}`;
}

async function bodyOf(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(Buffer.from(chunk));
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

describe('API-token Home operations', () => {
  const transcriptGrant: ApiTokenGrantV1 = { ...GRANT, actions: { families: [], ids: ['session.transcript.get'] } };
  const readOnlyGrant: ApiTokenGrantV1 = { ...GRANT, actions: null, approvalProfile: { profileId: READ_ONLY_APPROVAL_PROFILE_ID } };

  it.each([
    { scenario: 'shares only the named Session', grant: transcriptGrant, expectedSessions: ['session-1'] },
    { scenario: 'shares only the named Session with the Read only preset', grant: readOnlyGrant, expectedSessions: ['session-1'] },
    { scenario: 'shares no keys without transcript access', grant: GRANT, expectedSessions: [] },
    { scenario: 'shares no keys after the grant becomes unavailable', grant: {
      ...transcriptGrant, approvalProfileUnavailable: 'deleted',
      approvalProfile: { profileId: 'profile-1', profileRevision: { headerVersion: 1, bodyVersion: 1 } },
    } satisfies ApiTokenGrantV1, expectedSessions: [] },
    { scenario: 'cannot mint with an expired parent', grant: transcriptGrant, expectedSessions: [], expired: true },
  ])('createChild $scenario before loading Actions', async ({ grant, expectedSessions, expired }) => {
    const accountId = 'account-1';
    const serverIdentityId = 'srv_tokens';
    const randomBytes = (length: number) => crypto.getRandomValues(new Uint8Array(length));
    const wrappingSecret = new Uint8Array(32).fill(7);
    const contentPublicKey = encodeBase64(new Uint8Array(32).fill(6), 'base64');
    const parentRecipient = await createApiTokenEmbedSessionRecipientV1(wrappingSecret);
    const parentRecipientPublicKey = encodeBase64(parentRecipient.publicKey, 'base64url');
    const proof = await createFirstAccountPqEnrollmentFromRecoverySecretV1({ homeId: serverIdentityId, accountId,
      recoverySecret: new Uint8Array(32).fill(37), randomBytes });
    const labelRecipient = projectVerifiedOtherResourceRecipientV1(proof.binding);
    const self = { accountId, accountEncryptionMode: 'e2ee', credentialId: PARENT_ID, parentTokenId: null,
      expiresAt: EXPIRES_AT, grant: { ...transcriptGrant,
        actions: null,
        targets: { sessions: ['session-1', 'session-other'], machines: [] } },
      embedConfig: null };
    const childLabelRecipient = { publicKey: encodeBase64(labelRecipient.publicKey, 'base64'),
      bindingFingerprint: labelRecipient.bindingFingerprint };
    const sessionId = 'session-1';
    const sessionDataKey = new Uint8Array(32).fill(9);
    const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: PARENT_ID,
      recipientPublicKey: parentRecipientPublicKey, serverIdentityId, accountId, sessionId, sessionDataKey, randomBytes });
    const requests: string[] = [];
    const mintRequests: Array<ReturnType<typeof AccountApiTokenChildCreateRequestV1Schema.parse>> = [];
    const home = await endpoint(async (request, response) => {
      const path = request.url ?? '';
      requests.push(path);
      response.setHeader('content-type', 'application/json');
      if (expired) {
        response.statusCode = 401;
        response.end(JSON.stringify({ error: 'Invalid token' }));
      } else if (path === '/v1/auth/api-tokens/self') {
        response.end(JSON.stringify(self));
      } else if (path === '/v1/auth/api-tokens/self?recipient=embed-child-label') {
        response.end(JSON.stringify({ ...self, childLabelRecipient }));
      } else if (path === '/v1/auth/api-tokens/encryption-access') {
        response.end(JSON.stringify({ v: 1, accountId, tokenId: PARENT_ID, encryptionAccess: { v: 3,
          serverIdentityId, contentPublicKey, embedSessionRecipientPublicKey: parentRecipientPublicKey } }));
      } else if (path === `/v2/sessions/${sessionId}`) {
        response.end(JSON.stringify({ session: { id: sessionId, seq: 0, createdAt: 0, updatedAt: 0,
          active: false, activeAt: 0, encryptionMode: 'e2ee', metadata: '{}', metadataVersion: 0,
          agentState: null, agentStateVersion: 0, dataEncryptionKey: encryptedDataKey } }));
      } else if (path === '/v1/auth/api-tokens/children/create') {
        const parsed = AccountApiTokenChildCreateRequestV1Schema.safeParse(await bodyOf(request));
        if (!parsed.success) {
          response.statusCode = 400;
          response.end(JSON.stringify({ error: 'invalid_fixture_request' }));
          return;
        }
        const input = parsed.data;
        mintRequests.push(input);
        if (input.grant.approvalProfileUnavailable) {
          response.statusCode = 400;
          response.end(JSON.stringify({ error: 'api_token_child_invalid' }));
          return;
        }
        response.end(JSON.stringify({ token: `hap_v1_${input.tokenId}_${encodeBase64(new Uint8Array(32).fill(10), 'base64url')}`,
          apiToken: { tokenId: input.tokenId, label: { content: input.label.content, recipientEnvelope: null },
            displayPrefix: `hap_v1_${input.tokenId.slice(0, 8)}`, createdAt: '2026-09-30T00:00:00.000Z',
            lastUsedAt: null, expiresAt: input.expiresAt, grant: input.grant, hasEncryptionAccess: true,
            hasUnattendedTeamAccess: false, parentTokenId: PARENT_ID, activeChildCount: 0, embedConfig: null } }));
      } else {
        response.statusCode = 404;
        response.end(JSON.stringify({ error: 'Not Found' }));
      }
    });
    const client = connect({ endpoint: home, token: formatAccountApiTokenCredentialV1({
      bearer: `hap_v1_${PARENT_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`,
      wrappingSecret: encodeBase64(wrappingSecret, 'base64url'), serverIdentityId, accountId, contentPublicKey,
      permissionPublicKey: encodeBase64(deriveApiTokenProofKeyPairV1(wrappingSecret).publicKey, 'base64url') }) });
    try {
      const creation = client.apiTokens.createChild({ label: 'Browser', expiresAt: EXPIRES_AT, grant });
      if (expired) {
        await expect(creation).rejects.toMatchObject({ status: 401 });
        expect(requests).toEqual(['/v1/auth/api-tokens/self']);
        return;
      }
      let created: Awaited<typeof creation> | undefined;
      if (grant.approvalProfileUnavailable) {
        await expect(creation).rejects.toMatchObject({ status: 400 });
      } else {
        created = await creation;
      }
      expect(mintRequests).toHaveLength(1);
      const keys = mintRequests[0]?.sessionKeys ?? [];
      expect(keys.map(key => key.sessionId)).toEqual(expectedSessions);
      expect(requests.filter(path => path.startsWith('/v2/sessions/')))
        .toEqual(expectedSessions.map(id => `/v2/sessions/${id}`));
      if (created && keys.length > 0) {
        const child = parseAccountApiTokenCredentialV1(created.token)!;
        const recipient = await createApiTokenEmbedSessionRecipientV1(decodeBase64(child.wrappingSecret, 'base64url'));
        for (const key of keys) {
          await expect(openEmbedSessionDataKey(key.encryptedDataKey, { recipient, accountId, serverIdentityId,
            tokenId: created.apiToken.tokenId, sessionId: key.sessionId })).resolves.toEqual(sessionDataKey);
        }
      }
      if (grant === readOnlyGrant && created) {
        const { evaluateApiTokenGrantV1 } = await import('@happier-dev/protocol/auth/apiTokenGrant');
        expect(evaluateApiTokenGrantV1({ grant: created.apiToken.grant, actionId: 'session.message.send',
          surface: 'api', target: { kind: 'session', sessionId } })).toEqual({ ok: false, reason: 'action_not_granted' });
      }
    } finally { await client.close(); }
  });

  it('mints a strict child request, reads self and revokes the child without an Action or machine target', async () => {
    const requests: Array<{ path: string; method: string; body?: unknown }> = [];
    const home = await endpoint(async (request, response) => {
      expect(request.headers.authorization).toBe(`Bearer ${PARENT}`);
      const body = request.method === 'POST' ? await bodyOf(request) : undefined;
      requests.push({ path: request.url ?? '', method: request.method ?? '', ...(body ? { body } : {}) });
      response.setHeader('content-type', 'application/json');
      if (request.url === '/v1/auth/api-tokens/children/create') {
        const input = body as { tokenId: string };
        response.end(JSON.stringify({
          token: `hap_v1_${input.tokenId}_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`,
          apiToken: { tokenId: input.tokenId, label: { content: { t: 'plain', v: 'Browser' }, recipientEnvelope: null }, displayPrefix: `hap_v1_${input.tokenId.slice(0, 8)}`,
            createdAt: '2026-09-30T00:00:00.000Z', lastUsedAt: null, expiresAt: EXPIRES_AT,
            hasEncryptionAccess: false, hasUnattendedTeamAccess: false, grant: GRANT,
            parentTokenId: PARENT_ID, activeChildCount: 0, embedConfig: null },
        }));
      } else if (request.url === '/v1/auth/api-tokens/self') {
        response.end(JSON.stringify({ accountId: 'account-1', accountEncryptionMode: 'plain', credentialId: PARENT_ID,
          parentTokenId: null, expiresAt: EXPIRES_AT,
          grant: GRANT, embedConfig: null }));
      } else response.end(JSON.stringify({ revoked: true }));
    });
    const client = connect({ endpoint: home, token: PARENT });
    try {
      const created = await client.apiTokens.createChild({ label: 'Browser', expiresAt: EXPIRES_AT,
        grant: GRANT, requireCreatedByChildTokenId: CHILD_ID });
      expect(created.apiToken.grant).toEqual(GRANT);
      // The plaintext label is sealed for the token it names, in the Account's current mode.
      expect(requests[0]).toEqual({ path: '/v1/auth/api-tokens/self', method: 'GET' });
      expect(requests[1]).toEqual({ path: '/v1/auth/api-tokens/children/create', method: 'POST',
        body: { tokenId: created.apiToken.tokenId, label: { content: { t: 'plain', v: 'Browser' }, recipients: [] },
          expiresAt: EXPIRES_AT, grant: GRANT, requireCreatedByChildTokenId: CHILD_ID } });
      await expect(client.machine('machine-1').apiTokens.self()).resolves.toMatchObject({ grant: GRANT, credentialId: PARENT_ID });
      await expect(client.apiTokens.revokeChild(created.apiToken.tokenId)).resolves.toEqual({ revoked: true });
      expect(requests[3]).toEqual({ path: '/v1/auth/api-tokens/children/revoke', method: 'POST',
        body: { tokenId: created.apiToken.tokenId } });
      await expect(Reflect.apply(client.apiTokens.createChild, client.apiTokens,
        [{ label: 'Missing expiry', grant: GRANT }])).rejects.toThrow();
      await expect(Reflect.apply(client.apiTokens.createChild, client.apiTokens,
        [{ label: 'Unexpected content access', expiresAt: EXPIRES_AT, grant: GRANT, encryption: {} }])).rejects.toThrow();
      expect(requests).toHaveLength(4);
    } finally { await client.close(); }
  });

  it('refuses to mint a child in an E2EE Account before sending an unsealed label', async () => {
    const paths: string[] = [];
    const home = await endpoint((request, response) => {
      paths.push(request.url ?? '');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ accountId: 'account-1', accountEncryptionMode: 'e2ee', credentialId: PARENT_ID,
        parentTokenId: null, expiresAt: EXPIRES_AT, grant: GRANT, embedConfig: null }));
    });
    const client = connect({ endpoint: home, token: PARENT });
    try {
      await expect(client.apiTokens.createChild({ label: 'Browser', expiresAt: EXPIRES_AT, grant: GRANT }))
        .rejects.toMatchObject({ code: 'private_label_unavailable' });
      expect(paths).toEqual(['/v1/auth/api-tokens/self']);
    } finally { await client.close(); }
  });

  it('refuses to mint a child when the Home reports Plain but the token holds Account keys', async () => {
    const paths: string[] = [];
    const home = await endpoint((request, response) => {
      paths.push(request.url ?? '');
      response.setHeader('content-type', 'application/json');
      response.end(JSON.stringify({ accountId: 'account-1', accountEncryptionMode: 'plain', credentialId: PARENT_ID,
        parentTokenId: null, expiresAt: EXPIRES_AT, grant: GRANT, embedConfig: null }));
    });
    const client = connect({ endpoint: home, token: formatAccountApiTokenCredentialV1({
      bearer: `hap_v1_${PARENT_ID}_${encodeBase64(new Uint8Array(32).fill(8), 'base64url')}`,
      wrappingSecret: encodeBase64(new Uint8Array(32).fill(7), 'base64url'), serverIdentityId: 'srv_tokens',
      accountId: 'account-1', contentPublicKey: encodeBase64(new Uint8Array(32).fill(6), 'base64') }) });
    try {
      await expect(client.apiTokens.createChild({ label: 'Private label', expiresAt: EXPIRES_AT, grant: GRANT }))
        .rejects.toMatchObject({ name: 'HappierTransportError', code: 'account_mode_downgrade_unverified' });
      expect(paths).toEqual(['/v1/auth/api-tokens/self']);
    } finally { await client.close(); }
  });

  it('reports unsupported_endpoint on daemon-local endpoints', async () => {
    const daemon = await endpoint((_request, response) => {
      response.writeHead(404, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ error: 'Not Found' }));
    });
    const client = connect({ endpoint: daemon, token: PARENT });
    try {
      await expect(client.apiTokens.createChild({ label: 'Browser', expiresAt: EXPIRES_AT, grant: GRANT }))
        .rejects.toMatchObject({ code: 'unsupported_endpoint', status: 404 });
      await expect(client.apiTokens.revokeChild(CHILD_ID)).rejects.toMatchObject({ code: 'unsupported_endpoint' });
      await expect(client.apiTokens.self()).rejects.toMatchObject({ code: 'unsupported_endpoint' });
    } finally { await client.close(); }
  });
});
