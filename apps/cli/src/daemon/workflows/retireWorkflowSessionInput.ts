import { discardPendingQueueV2Messages, readPendingQueueV2DeliveryEntryByLocalIdFromServer } from '@/api/session/pendingQueueV2Transport';
import { readAxiosResponseErrorCode } from '@/api/client/readAxiosResponseErrorCode';
import type { StoredCredentials } from '@/persistence';
import { logger } from '@/ui/logger';
import { admitEnrolledStepSessionCalls, isEnrolledRunCredentials } from './enrolledStepSession';

/** Releases Pending custody for the exact invocation input. Home checks provider acceptance under its queue lock. */
export async function retireWorkflowSessionInput(input: Readonly<{
  credentials: StoredCredentials;
  sessionId: string;
  localId: string;
  /** Recovery can observe a terminal transcript after Home has released the queue row. */
  readPending?: true;
}>): Promise<boolean> {
  const { credentials, sessionId, localId } = input;
  try {
    if (isEnrolledRunCredentials(credentials) && !await admitEnrolledStepSessionCalls(input)) {
      logger.warn('[workflow] Pending input retirement authorization unavailable', { sessionId });
      return false;
    }
    const target = { token: credentials.token, sessionId };
    if (input.readPending) {
      const entry = await readPendingQueueV2DeliveryEntryByLocalIdFromServer({ ...target, localId });
      if (entry?.status !== 'queued') return false;
    }
    await discardPendingQueueV2Messages({ ...target, localIds: [localId], reason: 'session_input_cancelled' });
    return true;
  } catch (error) {
    const code = readAxiosResponseErrorCode(error);
    if (code !== 'not-found' && code !== 'delivery-settlement-conflict') {
      logger.warn('[workflow] Pending input retirement unavailable', { sessionId, code });
    }
    return false;
  }
}
