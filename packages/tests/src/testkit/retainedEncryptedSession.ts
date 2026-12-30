import { randomBytes, randomUUID } from 'node:crypto';
import {
  buildAccountStoredContentCompatibilityHttpHeadersV1,
  CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol';
import { sealOwnResourceDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import type { StoredCredentials } from '../../../../apps/cli/src/persistence';
import { buildSessionMetadataEnvelopeCreateFields } from '../../../../apps/cli/src/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { readEncryptedAccountWritePolicy } from './accountSettings';
import { fetchJson } from './http';

/** Seed a retained, inactive Session for an enrolled Account without starting an Agent. */
export async function prepareRetainedEncryptedSession(baseUrl: string, credentials: StoredCredentials) {
  const { token, encryption } = credentials;
  const contentRoot = encryption?.type === 'dataKey' || encryption?.type === 'rotatedContent' ? encryption.contentRoot : undefined;
  if (!contentRoot) throw new Error('Retained Session fixture requires enrolled Account credentials');
  const writePolicy = await readEncryptedAccountWritePolicy({ baseUrl, token });
  return async (metadata: Record<string, unknown>, agentState: Record<string, unknown> | null = null) => {
    const preparedFinalSessionId = randomUUID();
    const dataKey = randomBytes(32);
    const response = await fetchJson<{ session?: { id: string }; code?: string; error?: string }>(`${baseUrl}/v1/sessions`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION),
      },
      body: JSON.stringify({
        tag: `e2e-${preparedFinalSessionId}`,
        encryptionMode: 'e2ee',
        preparedFinalSessionId,
        ...buildSessionMetadataEnvelopeCreateFields({
          credentials, accountEncryptionMode: 'e2ee', writePolicy, preparedFinalSessionId, metadata, agentState,
          storedContentMode: 'e2ee', encryptionKey: dataKey, encryptionVariant: 'dataKey',
        }),
        dataEncryptionKey: Buffer.from(sealOwnResourceDataKeyEnvelopeV1({
          purpose: 'session', dataKey, contentRoot, randomBytes,
        })).toString('base64'),
      }),
    });
    const sessionId = response.data?.session?.id;
    if (response.status !== 200 || !sessionId) {
      throw new Error(`Failed to seed a retained Session (HTTP ${response.status}): ${response.data?.code ?? response.data?.error ?? 'no Session ID'}`);
    }
    return { sessionId, dataKey };
  };
}
