import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readCliAccountPredecessorHistory } from '@/api/client/accountKvJsonTransport';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { AutomationTemplateRetainedSessionV1 } from '@happier-dev/protocol';
import { createRecoverySelectedResealHistoryReader } from '@happier-dev/protocol/auth/recoveryHistoryV1';
import type { StoredCredentials } from '@/persistence';
import { fetchSessionStatusById } from '@/session/transport/http/sessionStatusHttp';
import { openSessionEncryptionContextFromCredentials,
  resolveSessionStoredContentEncryptionMode } from '@/session/transport/encryption/sessionEncryptionContext';

/** Session transport owns authorization and key envelopes; historical custody never selects Account mode. */
export async function resolveAutomationTemplateRetainedSession(params: Readonly<{
  credentials: StoredCredentials; sessionId: string; signal?: AbortSignal;
}>): Promise<AutomationTemplateRetainedSessionV1 | null> {
  const session = await fetchSessionStatusById({ token: params.credentials.token, sessionId: params.sessionId,
    ...(params.signal ? { signal: params.signal } : {}) });
  params.signal?.throwIfAborted();
  if (!session || session.id !== params.sessionId) return null;
  const encryptionMode = resolveSessionStoredContentEncryptionMode(session, false, { credentials: params.credentials });
  if (encryptionMode !== 'e2ee') return { sessionId: session.id, encryptionMode };
  // One lazy lease opens the Session key here and the template at the caller, which may run outside this Home's scope.
  const serverBaseUrl = resolveServerHttpBaseUrl();
  const history = createRecoverySelectedResealHistoryReader(() => readCliAccountPredecessorHistory({
    credentials: params.credentials, serverBaseUrl, ...(params.signal ? { signal: params.signal } : {}) }));
  try {
    const ctx = await openSessionEncryptionContextFromCredentials(params.credentials, session, undefined, history);
    const material = ctx && resolveCliAccountScopedCryptoMaterial(params.credentials);
    if (material) return { sessionId: session.id, encryptionMode, material, history };
  } catch (error) {
    history.dispose();
    throw error;
  }
  history.dispose();
  return { sessionId: session.id, encryptionMode };
}
