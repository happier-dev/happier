import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1, type ApiTokenGrantV1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { admitAccountWritePolicy, sealExternalActionTransportCiphertext } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { wrapApiTokenEncryptionAccessV2 } from '@happier-dev/protocol/crypto/apiTokenEncryptionAccess';
import { deriveAccountXWingDraft11PublicKey } from '@happier-dev/protocol/crypto/xWingDraft11';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { hasAdmittedRequesterApiTokenContentCustody, prepareApiTokenDeploymentAccountProjection, readRequesterTokenAccountKvCredentials } from './requesterAccountActionProjection';

afterEach(() => {
  vi.restoreAllMocks();
});

const accountId = 'account-owner';
const tokenId = '11111111-1111-4111-8111-111111111111';

const contentPrivateKey = new Uint8Array(32).fill(9);
const wrappingSecret = new Uint8Array(32).fill(3);
const contentPublicKey = encodeBase64(tweetnacl.box.keyPair.fromSecretKey(contentPrivateKey).publicKey);

function createTokenRoot(options?: Readonly<{
  grant?: ApiTokenGrantV1;
  source?: Parameters<typeof retainApiTokenDeploymentContentAccess>[2];
}>) {
  const authorization: ExternalActionExecutionAuthorizationV1 = {
    ...ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'signed-execution',
      binding: {
        serverIdentityId: 'srv_home',
        accountId,
        principalId: accountId,
        credentialId: tokenId,
        grant: options?.grant ?? API_TOKEN_FULL_GRANT_V1,
        accountEncryptionMode: 'e2ee',
        machineId: 'machine-a',
        installationId: 'installation-a',
        custodianAccountId: accountId,
        actionId: 'action.invoke',
        requestId: 'request',
        requestEnvelopeDigest: 'a'.repeat(43),
        target: { kind: 'machine', machineId: 'machine-a' },
      },
    }),
    requesterHttpProjection: {
      accountId,
      serverId: 'srv_home',
      serverIdentityId: 'srv_home',
      serverHttpBaseUrl: 'https://token.test',
      accountEncryptionMode: 'e2ee',
      isCurrent: async () => true,
      createRequestHeaders: async () => ({ 'x-test-root': 'signed' }),
    },
  };
  const release = retainApiTokenDeploymentContentAccess(authorization, {
    contentPublicKey,
    wrappingSecret: encodeBase64(wrappingSecret, 'base64url'),
  }, options?.source);
  return { authorization, release };
}

describe('token content custody keeps Home’s typed encryption-access refusal', () => {
  it.each([
    [429, { error: 'rate_limited' }, 'rate_limited'],
    [
      409,
      { error: 'api_token_encryption_stale' },
      'api_token_encryption_stale',
    ],
    [
      409,
      { error: 'api_token_encryption_unavailable' },
      'api_token_encryption_unavailable',
    ],
  ] as const)(
    'refuses with the typed cause when encryption access answers %i',
    async (status, data, errorCode) => {
      const { authorization, release } = createTokenRoot();
      vi.spyOn(axios, 'request').mockImplementation(async (request) => {
        if (
          new URL(String(request.url)).pathname ===
          '/v1/auth/api-tokens/encryption-access'
        )
          return { status, data };
        throw new Error('Unexpected requester HTTP read');
      });
      try {
        const refused = await prepareApiTokenDeploymentAccountProjection(
          authorization,
        ).then(() => null, (error: unknown) => error);
        expect(parseActionExecuteFailure(refused)).toMatchObject({
          ok: false,
          errorCode,
        });
        expect(authorization.requesterAccountProjection).toBeUndefined();
      } finally {
        release();
      }
    },
  );
});

describe('v2 PAT content custody', () => {
  it.each([
    { localAccountId: accountId, limited: false, accepted: true },
    { localAccountId: 'other-account', limited: false, accepted: false },
    { localAccountId: accountId, limited: true, accepted: false },
  ])('admits only own unrestricted custody ($localAccountId, limited=$limited)', async ({ localAccountId, limited, accepted }) => {
    const contentRoot = new Uint8Array(32).fill(51);
    const accountXWingPublicKey = encodeBase64(await deriveAccountXWingDraft11PublicKey(contentRoot), 'base64url');
    const encryptionAccess = await wrapApiTokenEncryptionAccessV2({
      context: { serverIdentityId: 'srv_home', accountId, tokenId, contentPublicKey, accountXWingPublicKey },
      wrappingSecret, contentPrivateKey, contentRoot, randomBytes: tweetnacl.randomBytes,
    });
    const requestCiphertext = sealExternalActionTransportCiphertext({
      material: { type: 'contentRoot', contentRoot },
      framing: admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: 1 }),
      payload: {}, randomBytes: tweetnacl.randomBytes,
    });
    const { authorization, release } = createTokenRoot({
      ...(limited ? { grant: { ...API_TOKEN_FULL_GRANT_V1, actions: { families: [], ids: ['action.invoke'] } } } : {}),
      source: { resolveAccountId: () => localAccountId, contentRoot, requestCiphertext },
    });
    vi.spyOn(axios, 'request').mockResolvedValue({
      status: 200, data: { v: 1, accountId, tokenId, encryptionAccess },
    });
    const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
    try {
      if (!accepted) {
        expect(custody).toBeNull();
        expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
        return;
      }
      expect(custody).not.toBeNull();
      const material = readRequesterTokenAccountKvCredentials(authorization)?.encryption;
      expect(material).toMatchObject({ type: 'dataKey', machineKey: contentPrivateKey, contentRoot });
      custody?.dispose();
      expect(material).toMatchObject({ machineKey: new Uint8Array(32), contentRoot: new Uint8Array(32) });
      expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
      expect(contentRoot).toEqual(new Uint8Array(32).fill(51));
    } finally { custody?.dispose(); release(); }
  });
});

it('keeps metadata-only MCP custody out of credential-backed content callers', async () => {
  const { authorization, release } = createTokenRoot();
  release();
  authorization.binding = { ...authorization.binding, homeMcp: true };
  const custody = await prepareApiTokenDeploymentAccountProjection(authorization);
  try {
    expect(custody).not.toBeNull();
    expect(authorization.requesterAccountProjection).toMatchObject({ accountId, accountEncryptionMode: 'e2ee' });
    expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
    expect(hasAdmittedRequesterApiTokenContentCustody(authorization)).toBe(false);
  } finally { custody?.dispose(); }
});

it.each([
  { sessionActionOrigin: { v: 1, caller: { kind: 'session', sessionId: 'requester-session', starterDepth: 0, turnDepth: 0 },
    sourceTurnId: 'turn', callerPermissionMode: null, requestId: 'request' } },
  { workflowActionOrigin: { runId: 'requester-run', requestId: 'request' } },
] as const)('keeps the typed E2EE MCP content refusal for an originated root (%j)', async origin => {
  const { authorization, release } = createTokenRoot();
  release();
  authorization.binding = { ...authorization.binding, homeMcp: true, ...origin };
  const failure = await prepareApiTokenDeploymentAccountProjection(authorization).then(() => null, (error: unknown) => error);
  expect(parseActionExecuteFailure(failure)).toMatchObject({ ok: false, errorCode: 'e2ee_machine_required' });
  expect(authorization.requesterAccountProjection).toBeUndefined();
  expect(readRequesterTokenAccountKvCredentials(authorization)).toBeUndefined();
});
