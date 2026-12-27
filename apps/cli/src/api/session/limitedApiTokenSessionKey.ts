import { sessionKeyAgreesWithOwnerMetadataV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataEnvelopesV1';
import { sealSessionEmbedRecipientEnvelopeV1 } from '@happier-dev/protocol/sessions/encryption/prepareSessionDataKeyEnvelopeItemV1';

import axios from '@/api/client/credentialAxios';
import { createHttpStatusError } from '@/api/client/httpStatusError';
import { openServedSessionDataEncryptionKey } from '@/api/client/openSessionDataEncryptionKey';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { getRandomBytes } from '@/api/encryption';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import type { StoredCredentials } from '@/persistence';
import { tryDecryptSessionOwnerMetadata } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';

/** A Session's key from this computer's own copy, only when the Account's secret made that copy. */
export async function readAccountMadeSessionDataKey(credentials: StoredCredentials, sessionId: string, signal?: AbortSignal): Promise<Uint8Array | null> {
  const session = await fetchSessionById({ reason: 'session-control', token: credentials.token, sessionId, ...(signal ? { signal } : {}) });
  const opened = session && await openServedSessionDataEncryptionKey({ credential: credentials, session });
  if (!session || opened?.authoredBy !== 'account') return null;
  const ownerMetadata = tryDecryptSessionOwnerMetadata({ credentials, rawSession: session, accountEncryptionMode: 'e2ee' });
  return sessionKeyAgreesWithOwnerMetadataV1(ownerMetadata, sessionId, opened.key) ? opened.key : null;
}

/** Gives a limited API token its copy of the key of a Session this computer just started for it. */
export async function deliverStartedSessionKeyToApiToken(input: Readonly<{
  credentials: StoredCredentials;
  serverIdentityId: string;
  sessionId: string;
  recipient: Readonly<{ tokenId: string; recipientPublicKey: string }>;
  signal?: AbortSignal;
}>): Promise<void> {
  const { credentials, serverIdentityId, sessionId, recipient: { tokenId, recipientPublicKey }, signal } = input;
  const accountId = readAccountIdFromToken(credentials.token);
  const sessionDataKey = await readAccountMadeSessionDataKey(credentials, sessionId, signal);
  if (!accountId || !sessionDataKey) throw new Error('session_data_key_unavailable');
  try {
    const { encryptedDataKey } = await sealSessionEmbedRecipientEnvelopeV1({ embedTokenId: tokenId, recipientPublicKey,
      serverIdentityId, accountId, sessionId, sessionDataKey, randomBytes: getRandomBytes });
    const response = await axios.patch<unknown>(`${resolveServerHttpBaseUrl()}/v2/sessions/${encodeURIComponent(sessionId)}/data-key/envelopes`,
      { delivery: { kind: 'embed', embedTokenId: tokenId, recipientPublicKey }, encryptedDataKey },
      { headers: { Authorization: `Bearer ${credentials.token}`, 'Content-Type': 'application/json' }, validateStatus: () => true, ...(signal ? { signal } : {}) });
    if (response.status !== 200) throw createHttpStatusError(response.status, 'The Session key could not be delivered');
  } finally {
    sessionDataKey.fill(0);
  }
}
