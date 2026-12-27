import {
  isSessionAgentTransitionDividerLocalId,
  readPendingLocalId,
  type BackendTargetRefV1,
} from '@happier-dev/protocol';

import { decodeSessionAttachEncryptionContext } from '@/agent/runtime/sessionAttachPayload';
import { readPendingQueueV2ActivationEligibilityFromServer } from '@/api/session/pendingQueueV2Transport';
import type { ExistingSessionAttachContext } from '@/daemon/sessionEncryption/resolveExistingSessionAttachContext';
import { resolveSessionPersistedRuntimeIdentity } from '@/daemon/sessions/runtimeSnapshot/buildInactiveSessionResumeSpawnOptions';
import {
  fetchEncryptedTranscriptMessagesPage,
  MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE,
} from '@/session/replay/fetchEncryptedTranscriptMessages';

import { readCommittedTransitionDivider } from './readCommittedTransitionDivider';

async function hasNewerTransitionDivider(params: Readonly<{
  token: string;
  sessionId: string;
  dividerSeq: number;
}>): Promise<boolean> {
  let afterSeq: number | null = params.dividerSeq;
  while (afterSeq !== null) {
    const page = await fetchEncryptedTranscriptMessagesPage({
      token: params.token,
      sessionId: params.sessionId,
      afterSeq,
      limit: MAX_TRANSCRIPT_MESSAGES_PAGE_SIZE,
      scope: 'main',
      role: 'event',
    });
    if (page.messages.some((row) => isSessionAgentTransitionDividerLocalId(row.localId))) return true;
    afterSeq = page.hasMore ? page.nextAfterSeq : null;
  }
  return false;
}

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
  if (evidence.status !== 'present'
    || evidence.divider.toBackendTarget?.kind !== 'configuredAcpBackend'
    || evidence.divider.toBackendTarget.backendId !== backendTarget.backendId) {
    return false;
  }
  if (await readPendingQueueV2ActivationEligibilityFromServer({ token, sessionId, requestId: localId }) !== 'eligible') {
    return false;
  }
  // An older divider can name the same target after switching away and back.
  // Read committed events after checking eligibility so newer cutovers are
  // visible even when the attach snapshot predates them.
  return !(await hasNewerTransitionDivider({ token, sessionId, dividerSeq: evidence.seq }));
}
