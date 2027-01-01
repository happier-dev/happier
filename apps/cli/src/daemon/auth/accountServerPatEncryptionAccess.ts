import axios from '@/api/client/credentialAxios';
import { ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1, AccountApiTokenEncryptionAccessResponseV1Schema, AccountApiTokensServerErrorV1AnswerSchema, parseAccountApiTokenBearerV1 } from '@happier-dev/protocol/auth/accountApiTokens';

import { normalizeServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { readUnverifiedEmbedSessionRecipientBindingV2 } from '@happier-dev/protocol/embed/embedSessionRecipientBindingV2';

export type AccountServerPatReader = (
  token: string, signal?: AbortSignal,
) => Promise<Readonly<{ statusCode: number; body: unknown }>>;

/** Home owns token currentness and wrapping; the daemon only forwards the opaque PAT-self record. */
export function createAccountServerPatEncryptionAccessReader(options: Readonly<{
  accountId: string; serverBaseUrl: string;
}>): AccountServerPatReader {
  return async (token, signal) => {
    const bearer = parseAccountApiTokenBearerV1(token);
    if (!bearer) return { statusCode: 401, body: { error: 'invalid_token' } };
    try {
      signal?.throwIfAborted();
      const url = `${normalizeServerHttpBaseUrl(options.serverBaseUrl)}${ACCOUNT_API_TOKEN_ENCRYPTION_ACCESS_HTTP_PATH_V1}`;
      const response = await axios.post<unknown>(url, {}, {
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        ...(signal ? { signal } : {}), validateStatus: () => true,
      });
      signal?.throwIfAborted();
      const parsed = AccountApiTokenEncryptionAccessResponseV1Schema.safeParse(response.data);
      if (response.status === 200 && parsed.success && parsed.data.accountId === options.accountId) {
        const { tokenId, encryptionAccess } = parsed.data;
        if (tokenId === bearer.tokenId) return { statusCode: 200, body: parsed.data };
        if (encryptionAccess.v === 3) {
          // For a child, Home returns the statement and recipient of its maker.
          const maker = readUnverifiedEmbedSessionRecipientBindingV2(encryptionAccess.embedSessionRecipientBinding);
          if (maker && maker.tokenId === tokenId && maker.accountId === options.accountId
            && maker.homeId === encryptionAccess.serverIdentityId
            && maker.recipientPublicKey === encryptionAccess.embedSessionRecipientPublicKey) {
            return { statusCode: 200, body: parsed.data };
          }
        }
      }
      if (response.status === 401) return { statusCode: 401, body: { error: 'invalid_token' } };
      const failure = AccountApiTokensServerErrorV1AnswerSchema.safeParse(response.data);
      if ((response.status === 403 || response.status === 409) && failure.success) {
        return { statusCode: response.status, body: failure.data };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    return { statusCode: 503, body: { error: 'auth_unavailable' } };
  };
}

/** The bound Home alone admits a caller PAT to the key-free currentness read. */
export function createAccountServerPatCurrentnessReader(options: Readonly<{ serverBaseUrl: string }>): AccountServerPatReader {
  return async (token, signal) => {
    if (!parseAccountApiTokenBearerV1(token)) return { statusCode: 401, body: { error: 'invalid_token' } };
    try {
      signal?.throwIfAborted();
      const response = await axios.get<unknown>(`${normalizeServerHttpBaseUrl(options.serverBaseUrl)}/v1/account/encryption/currentness`, {
        headers: { Authorization: `Bearer ${token}` }, validateStatus: () => true, signal,
      });
      signal?.throwIfAborted();
      if (response.status === 200) {
        const parsed = AccountEncryptionCurrentnessResponseSchema.safeParse(response.data);
        if (parsed.success) return { statusCode: 200, body: parsed.data };
      }
      if (response.status === 401) return { statusCode: 401, body: { error: 'invalid_token' } };
      if (response.status === 404 || response.status === 405) {
        return { statusCode: response.status, body: { error: 'invalid_request' } };
      }
      if (response.status === 403) {
        const failure = AccountApiTokensServerErrorV1AnswerSchema.safeParse(response.data);
        if (failure.success) return { statusCode: 403, body: failure.data };
      }
    } catch (error) {
      if (signal?.aborted) throw error;
    }
    return { statusCode: 503, body: { error: 'auth_unavailable' } };
  };
}
