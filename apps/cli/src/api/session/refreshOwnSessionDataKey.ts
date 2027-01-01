import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { ENCRYPTED_DATA_KEY_SELF_TAG, readEncryptedDataKeyEnvelopeV1Base64Tag } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import { PatchSessionDataKeyEnvelopesResultV1Schema } from '@happier-dev/protocol/sessions/encryption/sessionDataKeyEnvelopes';
import { isOpenedSessionMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { refreshOwnResourceKeyCopyV1 } from '@happier-dev/protocol/teams/resourceRecipientKeyPreparationV1';

import { decodeBase64, decrypt, encodeBase64, getRandomBytes } from '@/api/encryption';
import axios from '@/api/client/credentialAxios';
import type { ServedSessionKeyRow } from '@/api/client/openSessionDataEncryptionKey';
import { withCliReadRecoveryHistory } from '@/api/client/accountKvJsonTransport';
import { fetchAccountSealEncryptionCurrentness } from '@/api/client/accountEncryptionCurrentness';
import { resolveConnectedServicesServerApiTimeoutMs } from '@/api/client/connectedServicesServerApiTimeout';
import { carryServerRetryAfter } from '@/api/client/classifyServerEndpointError';
import { createHttpStatusError, readHomeGatewayPageError } from '@/api/client/httpStatusError';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { openPredecessorResourceDataKeyEnvelope, requireOwnAccountSealRecipient, withResourceContentRoot, type ResourceDataKeyHistory } from '@/api/encryption/resourceDataKey';
import { readAuthenticatedHomeServerIdentityId } from '@/features/authenticatedHomeServerIdentity';
import { throwIfSessionOwedKeyHomeUnavailable } from '@/api/session/sessionOwedKeyHome';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';

/** Whether the served row is the caller's own Session; the Home alone decides whether a refresh is accepted. */
export function isOwnServedSession(session: Readonly<{ effectiveAccess?: unknown; share?: unknown }>): boolean {
  const { effectiveAccess, share } = session;
  return effectiveAccess ? typeof effectiveAccess === 'object' && 'level' in effectiveAccess && effectiveAccess.level === 'owner' : !share;
}

/**
 * Before a write: when the caller's own Session key only opens through recovery history, reseal their copy to the
 * current recovery key. Returns the row's new copy, or null when history doesn't open it. The Home accepts it from
 * the Session's owner only, so another person's Session keeps its refusal.
 */
export async function refreshOwnSessionDataKey(params: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  /** The served row: its copy of the key, and the metadata that proves the key is this Session's. */
  session: ServedSessionKeyRow;
  /** The operation's own history lease; without one this reads the Account's signed history itself. */
  history?: ResourceDataKeyHistory;
  signal?: AbortSignal;
  beforeRequest?: () => void;
}>): Promise<string | null> {
  if (!params.history) {
    return await withCliReadRecoveryHistory({ credentials: params.credentials, ...(params.signal ? { signal: params.signal } : {}) },
      history => refreshOwnSessionDataKey({ ...params, history }));
  }
  const { credentials, session, signal } = params;
  const { dataEncryptionKey, metadata, metadataLayoutVersion } = session;
  if (typeof dataEncryptionKey !== 'string' || typeof metadata !== 'string') return null;
  const dataKey = await openPredecessorResourceDataKeyEnvelope({ credentials, dataEncryptionKey, purpose: 'session', history: params.history });
  if (!dataKey) return null;
  try {
    const serverUrl = resolveServerHttpBaseUrl();
    const authorizationHeaders = { Authorization: `Bearer ${credentials.token}` };
    const accountId = readAccountIdFromToken(credentials.token);
    params.beforeRequest?.();
    const [homeId, currentness] = await Promise.all([
      readAuthenticatedHomeServerIdentityId({ serverUrl, resolveAuthorizationHeaders: () => authorizationHeaders, signal },
        params.beforeRequest ? throwIfSessionOwedKeyHomeUnavailable : undefined),
      fetchAccountSealEncryptionCurrentness({ token: credentials.token, serverBaseUrl: serverUrl,
        timeoutMs: resolveConnectedServicesServerApiTimeoutMs(), signal,
        beforeRequest: params.beforeRequest }),
    ]);
    if (!homeId || !accountId) return null;
    const ownRecipient = await requireOwnAccountSealRecipient({ credentials, homeId, accountId,
      signedXWingRecipient: currentness.signedXWingRecipient });
    const encryption = credentials.encryption;
    const authorship = encryption && readEncryptedDataKeyEnvelopeV1Base64Tag(dataEncryptionKey) === ENCRYPTED_DATA_KEY_SELF_TAG
      ? { authoredBy: 'account' as const, sealOwnDataKey: async (key: Uint8Array) =>
        withResourceContentRoot(encryption, contentRoot => encodeBase64(sealOwnResourceDataKeyEnvelopeV1({
          purpose: 'session', contentRoot, dataKey: key, randomBytes: getRandomBytes,
        }), 'base64')) }
      : {};
    return await refreshOwnResourceKeyCopyV1({ purpose: 'session', dataKey, openedDataEncryptionKey: dataEncryptionKey, ownRecipient, ...authorship,
      opensContent: key => isOpenedSessionMetadataV1({ metadataLayoutVersion, decryptedMetadata: decrypt(key, 'dataKey', decodeBase64(metadata)) }),
      randomBytes: getRandomBytes, signal, commit: async ({ expectedDataEncryptionKey, recipientKeyEnvelopes }) => {
        params.beforeRequest?.();
        const response = await axios.patch<unknown>(`${serverUrl}/v2/sessions/${encodeURIComponent(params.sessionId)}/data-key/envelopes`,
          { entries: recipientKeyEnvelopes, expectedOwnerDataEncryptionKey: expectedDataEncryptionKey },
          { headers: authorizationHeaders, timeout: resolveConnectedServicesServerApiTimeoutMs(), signal, validateStatus: () => true });
        if (response.status !== 200) {
          const code = response.data && typeof response.data === 'object' && 'error' in response.data ? String(response.data.error) : 'session_data_key_unavailable';
          const gateway = params.beforeRequest && readHomeGatewayPageError(response.status, response.data);
          const error = gateway || createHttpStatusError(response.status, 'The Session key could not be refreshed', code);
          throw params.beforeRequest ? carryServerRetryAfter(error, response) : error;
        }
        const { appliedCount } = PatchSessionDataKeyEnvelopesResultV1Schema.parse(response.data);
        return { appliedRecipientAccountIds: appliedCount === 1 ? recipientKeyEnvelopes.map(entry => entry.recipientAccountId) : [],
          skippedRecipientAccountIds: [] };
      } });
  } finally {
    dataKey.fill(0);
  }
}
