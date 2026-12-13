import { isDeepStrictEqual } from 'node:util';
import { readSessionAccessProjectionRoleV1 } from '@happier-dev/protocol/sessions/access/sessionEffectiveAccessV1';

import { tryDecryptSessionOwnerMetadataView } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { createCliMcpServerStoreForOperation } from '@/settings/mcp/mcpServerStore';

import type { AdmittedRequesterSessionBootstrap } from '../sessionEncryption/requesterSessionCredentials';

export async function readAdmittedSessionCapabilitySource(input: Readonly<{
  sessionId: string;
  bootstrap: AdmittedRequesterSessionBootstrap;
  signal: AbortSignal;
  isCurrent(): Promise<boolean>;
}>) {
  const { sessionId, bootstrap, signal } = input;
  const { attribution, credentials, accountEncryptionMode, savedSecretOperationContext } = bootstrap;
  const isCurrent = async () => {
    signal.throwIfAborted();
    return bootstrap.getBoundSessionId() === sessionId && await input.isCurrent() && await bootstrap.isCurrent(signal);
  };
  if (!await isCurrent()) return null;
  const rawSession = await fetchSessionById({
    reason: 'session-control', token: credentials.token, sessionId, serverUrl: bootstrap.serverHttpBaseUrl, signal,
  });
  if (rawSession?.id !== sessionId || readSessionAccessProjectionRoleV1(rawSession) !== 'owner') return null;
  const metadata = tryDecryptSessionOwnerMetadataView({ rawSession, credentials, accountEncryptionMode });
  if (!metadata || !await isCurrent()) return null;

  const readMcpAccountSnapshot = async () => {
    if (!await isCurrent() || !await bootstrap.ensureAccountSettingsCurrent(signal)) return null;
    const catalog = await createCliMcpServerStoreForOperation({
      operationContext: savedSecretOperationContext, serverId: attribution.serverId, signal,
    }).readCatalogForOperation();
    if (!await isCurrent()) return null;
    const snapshot = savedSecretOperationContext.readSnapshot();
    return snapshot && isDeepStrictEqual(snapshot.mcpServerCatalog, catalog) ? snapshot : null;
  };

  return { metadata, readMcpAccountSnapshot };
}
