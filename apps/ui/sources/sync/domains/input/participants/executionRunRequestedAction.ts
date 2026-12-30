import {
    DEFAULT_PENDING_REQUESTED_ACTION_V1,
    PendingMessageRequestedActionV1Schema,
    type PendingMessageRequestedActionV1,
} from '@happier-dev/protocol/sessions/pending/pendingRequestedActionV1';
import { createStoredReadSchema } from '@happier-dev/protocol/json/storedReadSchema';

/**
 * Reads the canonical requested action stored by current composers. Invalid or
 * absent draft values use the canonical Pending default; obsolete delivery
 * policy is never approximated through a compatibility translation.
 */
export function readExecutionRunRequestedAction(
    value: unknown,
): PendingMessageRequestedActionV1 {
    const current = createStoredReadSchema(PendingMessageRequestedActionV1Schema).safeParse(value);
    if (current.success) return current.data;
    return DEFAULT_PENDING_REQUESTED_ACTION_V1;
}
