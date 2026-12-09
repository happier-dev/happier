import axios from 'axios';
import { afterEach, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { API_TOKEN_FULL_GRANT_V1 } from '@happier-dev/protocol/auth/apiTokenGrant';
import { ExternalActionExecutionAuthorizationV1Schema, type ExternalActionExecutionAuthorizationV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import { retainApiTokenDeploymentContentAccess } from '@/auth/apiTokenDeploymentCustody';
import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { prepareApiTokenDeploymentAccountProjection } from './requesterAccountActionProjection';

afterEach(() => {
  vi.restoreAllMocks();
});

const accountId = 'account-owner';
const tokenId = '11111111-1111-4111-8111-111111111111';

function createTokenRoot() {
  const authorization: ExternalActionExecutionAuthorizationV1 = {
    ...ExternalActionExecutionAuthorizationV1Schema.parse({
      v: 1,
      token: 'signed-execution',
      binding: {
        serverIdentityId: 'srv_home',
        accountId,
        principalId: accountId,
        credentialId: tokenId,
        grant: API_TOKEN_FULL_GRANT_V1,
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
  const contentPublicKey = encodeBase64(
    tweetnacl.box.keyPair.fromSecretKey(new Uint8Array(32).fill(9)).publicKey,
  );
  const release = retainApiTokenDeploymentContentAccess(authorization, {
    contentPublicKey,
    wrappingSecret: encodeBase64(new Uint8Array(32).fill(3), 'base64url'),
  });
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
