import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import type { AutomationTemplateRetainedSessionV1 } from '@happier-dev/protocol';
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
  const encryptionMode = resolveSessionStoredContentEncryptionMode(session);
  const ctx = encryptionMode === 'e2ee' ? await openSessionEncryptionContextFromCredentials(params.credentials, session) : null;
  const material = ctx && resolveCliAccountScopedCryptoMaterial(params.credentials);
  return { sessionId: session.id, encryptionMode, ...(material ? { material } : {}) };
}
