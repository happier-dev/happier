import { createHash } from 'node:crypto';

import { readPendingLocalId } from '@happier-dev/protocol/sessions/pending/pendingLocalId';

const CONTINUATION_LOCAL_ID_PREFIX = 'connected-service-continuation:';

export function createContinuationLocalId(sessionId: string, attemptId: string, interruptedOriginId: string): string {
  if (!sessionId.trim() || !attemptId.trim() || !interruptedOriginId.trim()) {
    throw new Error('connected_service_continuation_identity_invalid');
  }
  const digest = createHash('sha256')
    .update(JSON.stringify([sessionId, attemptId, interruptedOriginId]))
    .digest('hex')
    .slice(0, 32);
  const validated = readPendingLocalId(`${CONTINUATION_LOCAL_ID_PREFIX}${digest}`);
  if (validated === null) {
    throw new Error('connected_service_continuation_local_id_invalid');
  }
  return validated;
}

/** "Continue where you left off": nobody typed it, and it goes on for whomever the stopped turn worked. */
export function isContinuationLocalId(localId: string | null | undefined): boolean {
  return localId?.startsWith(CONTINUATION_LOCAL_ID_PREFIX) === true;
}
