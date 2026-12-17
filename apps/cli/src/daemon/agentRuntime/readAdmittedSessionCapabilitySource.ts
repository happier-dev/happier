import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';

import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

export type AdmittedSessionCapabilitySource = NonNullable<Awaited<ReturnType<typeof readAdmittedSessionCapabilitySource>>>;

export async function readAdmittedSessionCapabilitySource(input: Readonly<{
  sessionId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal: AbortSignal;
}>) {
  const { sessionId, bootstrap, signal } = input;
  const { credentials, accountEncryptionMode } = bootstrap;
  const rawSession = await fetchSessionById({
    reason: 'session-control', token: credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
  });
  if (rawSession?.id !== sessionId || readSessionAccessProjectionRoleV1(rawSession) !== 'owner') return null;
  const metadata = tryDecryptSessionOwnerMetadataView({ rawSession, credentials, accountEncryptionMode });
  return metadata ? { metadata } : null;
}
