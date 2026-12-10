import type { ExternalActionExecutionAuthorizationBindingV1 } from '@happier-dev/protocol/actions/externalActionApi';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { openInstallationSealedDataKey } from '@/api/machine/openMachineInstallationDataKey';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { buildExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { resolveSessionTransportContextFromMaterial } from '@/session/transport/encryption/sessionEncryptionContext';
import { fetchRestrictedSessionAttachDetail } from '@/session/transport/http/sessionsHttp';

import type { readRestrictedSessionHttpAuthority } from './commitRestrictedDaemonSessionBirth';

export async function resolveRestrictedDaemonSessionAttach(input: Readonly<{
  sessionId: string;
  binding: ExternalActionExecutionAuthorizationBindingV1;
  authority: NonNullable<ReturnType<typeof readRestrictedSessionHttpAuthority>>;
  token: string;
  signal?: AbortSignal;
}>) {
  const { sessionId, binding, authority, token, signal } = input;
  const { machineId, installationId, serverIdentityId: homeId } = binding;
  const path = `/v2/sessions/${encodeURIComponent(sessionId)}`;
  try {
    const recipientPromise = binding.accountEncryptionMode === 'e2ee'
      ? readConfirmedRestrictedMachineInstallation({
          scope: { v: 1, homeId, machineId, installationId }, token, serverId: authority.projection.serverId,
        }).then(
          value => ({ ok: true as const, value }),
          error => ({ ok: false as const, error }),
        )
      : null;
    const headers = await authority.authorizeRequest({ method: 'GET', path }, signal);
    if (!headers) return null;
    const detail = await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () =>
      fetchRestrictedSessionAttachDetail({ token, sessionId, reason: 'manual-recovery', signal,
        resolveAuthorizationHeaders: request => request.method === 'GET' && request.path === path ? headers : null }));
    if (!detail?.runtimeAdmitted || detail.session.id !== sessionId || detail.session.encryptionMode !== binding.accountEncryptionMode) return null;
    const rawSession = detail.session;
    if (binding.accountEncryptionMode === 'plain' && detail.machineEnvelope === null) {
      return await buildExistingSessionAttachContext({ rawSession, credentials: null, accountEncryptionMode: 'plain',
        restrictedRuntimeAdmission: true });
    }
    if (binding.accountEncryptionMode !== 'e2ee' || !detail.machineEnvelope) return null;
    const recipientResult = recipientPromise ? await recipientPromise : null;
    if (recipientResult && !recipientResult.ok) throw recipientResult.error;
    const recipient = recipientResult?.value ?? null;
    if (!recipient || recipient.accountId !== binding.custodianAccountId) return null;
    const key = await openInstallationSealedDataKey({ envelope: detail.machineEnvelope, scope: { purpose: 'session', sessionId },
      homeServerIdentityId: homeId, machineId, ...recipient });
    if (!key) return null;
    try {
      const material = resolveSessionTransportContextFromMaterial({ rawSession, material: { mode: 'e2ee', dataEncryptionKey: key } });
      if (!material.ok || material.mode !== 'e2ee') return null;
      return await buildExistingSessionAttachContext({ rawSession, credentials: null, sessionCrypto: material.ctx,
        restrictedRuntimeAdmission: true });
    } finally { key.fill(0); }
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}
