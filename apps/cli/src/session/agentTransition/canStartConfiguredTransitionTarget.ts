import { readPendingLocalId, type BackendTargetRefV1 } from '@happier-dev/protocol';

import { decodeSessionAttachEncryptionContext } from '@/agent/runtime/sessionAttachPayload';
import { readPendingQueueV2ActivationEligibilityFromServer } from '@/api/session/pendingQueueV2Transport';
import type { ExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { resolveSessionPersistedRuntimeIdentity } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';

import { readCommittedTransitionDivider } from './readCommittedTransitionDivider';

export async function canStartConfiguredTransitionTarget(params: Readonly<{
  token: string;
  sessionId: string;
  requestId: string;
  backendTarget: Extract<BackendTargetRefV1, { kind: 'configuredAcpBackend' }>;
  session: ExistingSessionAttachContext;
}>): Promise<boolean> {
  const { token, sessionId, session, backendTarget } = params;
  const localId = readPendingLocalId(params.requestId);
  const currentTarget = session.metadata
    ? resolveSessionPersistedRuntimeIdentity(session.metadata)?.backendTarget
    : undefined;
  if (!localId || currentTarget?.kind !== 'configuredAcpBackend' || currentTarget.backendId !== backendTarget.backendId) {
    return false;
  }

  const evidence = await readCommittedTransitionDivider({
    token,
    sessionId,
    localId,
    ctx: decodeSessionAttachEncryptionContext(session.attachPayload),
  });
  // An older divider can name the same target after switching away and back.
  // The head and the queued input together prove this cutover is still waiting
  // for first dispatch, including after a runner or daemon exits before delivery.
  if (evidence.status !== 'present' || evidence.seq !== session.attachPayload.lastObservedMessageSeq
    || evidence.divider.toBackendTarget?.kind !== 'configuredAcpBackend'
    || evidence.divider.toBackendTarget.backendId !== backendTarget.backendId) {
    return false;
  }
  return await readPendingQueueV2ActivationEligibilityFromServer({ token, sessionId, requestId: localId }) === 'eligible';
}
