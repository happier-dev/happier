import { bindRestrictedSessionSocketSigningPathV1 } from '@happier-dev/protocol/sessions/creation/sessionCreationAuthorizationV1';
import { openMachineSessionSecretGrantV1 } from '@happier-dev/protocol/deployments/machineSessionSecretGrantV1';
import { isGuestSessionSourceRelationV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceKeyPreparationV1';
import type { SessionFollowSourceProjectionRequestV1 } from '@happier-dev/protocol/sessions/follow/sessionFollowSourceProjectionV1';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { createSessionDataKeyCipher } from '@/api/encryption';
import { readOrCreateInstallationXWingSeed } from '@/daemon/identity/store';
import { openRestrictedDaemonSession } from '@/daemon/spawn/resolveRestrictedDaemonSessionAttach';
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

    // Only the tracked Session's runner receives the opened source key.
    const { guestSourceKey, ...page } = response;
    const facts = { kind: 'guest_session_follow_source' as const, projection: page };
    if (page.source.encryptionMode !== 'e2ee' || !guestSourceKey) return facts;
    const { credential } = guestSourceKey;
    // A materialized input can carry a Manager edge even when read through the follower projection.
    if (credential.sourceSessionId !== projection.sourceSessionId
      || (!projection.localInputId && credential.relation !== projection.relation)
      || (projection.relation === 'manager' && credential.attachedAt !== projection.attachedAt)) return facts;
    const { serverIdentityId: homeId, installationId, machineId } = binding;
    const recipient = await readConfirmedRestrictedMachineInstallation({
      scope: { v: 1, homeId, machineId, installationId },
      token: home.token,
      serverId: authority.projection.serverId,
    });
    if (!recipient || recipient.accountId !== binding.custodianAccountId) return facts;
    const destination = await openRestrictedDaemonSession({ sessionId: destinationSessionId, binding, authority,
      token: home.token, sessionKeyDigest: requester.sessionKeyDigest, confirmedInstallation: recipient, signal });
    if (destination?.material.mode !== 'e2ee') return facts;
    const { dataEncryptionKey } = destination.material;
    let seed: Uint8Array | undefined;
    try {
      seed = await readOrCreateInstallationXWingSeed(recipient.installation);
      const content = await openMachineSessionSecretGrantV1({
        grant: guestSourceKey, issuer: { homeId, accountId: binding.accountId }, machineId, installationId,
        sessionId: destinationSessionId, installationXWingSeed: seed, sessionCipher: createSessionDataKeyCipher(dataEncryptionKey),
      });
      signal.throwIfAborted();
      return content?.kind === 'followSource' ? { ...facts, dataKey: content.sourceDataEncryptionKeyBase64 } : facts;
    } finally {
      seed?.fill(0);
      dataEncryptionKey.fill(0);
    }
  } catch {
    // Older Homes and unavailable source material leave the existing observation pending.
    signal.throwIfAborted();
    return null;
  }
}
