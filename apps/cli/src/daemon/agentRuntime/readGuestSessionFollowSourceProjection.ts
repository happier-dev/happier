import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { isGuestSessionSourceRelationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import type { SessionFollowSourceProjectionRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { encodeBase64 } from '@/api/encryption';
import { openInstallationSealedDataKey } from '@/api/machine/openMachineInstallationDataKey';
import { readConfirmedRestrictedMachineInstallation } from '@/daemon/machineIdentity/pairedInstallationBinding';
import { readScopedSessionHomeAuthority } from '@/daemon/spawn/scopedSessionHomeCalls';
import type { TrackedSession } from '@/daemon/types';
import { fetchSessionFollowSourceProjection } from '@/session/transport/http/sessionFollowSourceProjectionHttp';

/** The tracked guest's own runner may receive the source key Home prepared for its current Session relation. */
export async function readGuestSessionFollowSourceProjection(input: Readonly<{
  trackedSession: Pick<TrackedSession, 'happySessionId' | 'scopedSessionRequester'>;
  home: Parameters<typeof readScopedSessionHomeAuthority>[0];
  projection: SessionFollowSourceProjectionRequestV1;
  signal: AbortSignal;
}>) {
  const { trackedSession, home, projection, signal } = input;
  const { happySessionId: destinationSessionId, scopedSessionRequester: requester } = trackedSession;
  if (!destinationSessionId || !requester || !isGuestSessionSourceRelationV1(projection.relation)) return null;
  try {
    const signed = await readScopedSessionHomeAuthority(home, requester);
    if (!signed) return null;
    const { authorization: { binding }, authority } = signed;
    if (binding.accountId === binding.custodianAccountId || binding.accountEncryptionMode !== 'e2ee') return null;
    const proof = await authority.authorizeRequest({ method: 'GET', path: bindRestrictedSessionSocketSigningPathV1(destinationSessionId) }, signal);
    if (!proof) return null;
    const response = await runWithServerHttpBaseUrl(authority.projection.serverHttpBaseUrl, () => fetchSessionFollowSourceProjection({
      ...projection,
      token: home.token,
      destinationSessionId,
      authorizationHeaders: proof,
      signal,
    }));
    if (!response || response.source.id !== projection.sourceSessionId) return null;

    // The installation envelope is consumed here, while the installation key stays with its custodian.
    const { guestSourceKey, ...page } = response;
    const facts = { kind: 'guest_session_follow_source' as const, projection: page };
    if (page.source.encryptionMode !== 'e2ee' || guestSourceKey?.installationId !== binding.installationId) return facts;
    const { serverIdentityId: homeId, installationId, machineId } = binding;
    const recipient = await readConfirmedRestrictedMachineInstallation({
      scope: { v: 1, homeId, machineId, installationId },
      token: home.token,
      serverId: authority.projection.serverId,
    });
    if (!recipient || recipient.accountId !== binding.custodianAccountId) return facts;
    const key = await openInstallationSealedDataKey({
      envelope: guestSourceKey.envelope,
      scope: { purpose: 'session-follow-source', requesterAccountId: binding.accountId,
        sourceSessionId: projection.sourceSessionId, destinationSessionId, attachedAt: guestSourceKey.attachedAt },
      homeServerIdentityId: homeId,
      machineId,
      ...recipient,
    });
    try {
      signal.throwIfAborted();
      return key ? { ...facts, dataKey: encodeBase64(key) } : facts;
    } finally {
      key?.fill(0);
    }
  } catch {
    // Older Homes and unavailable source material leave the existing observation pending.
    signal.throwIfAborted();
    return null;
  }
}
