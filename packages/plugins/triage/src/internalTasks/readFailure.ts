import { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/plugin-sdk/protocol';
import { TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } from '../sourceResourceFailure.js';

/** Shared task refusal copy for both an exact observation and an already mounted source detail. */
export function presentInternalTaskReadFailure(
  reason: string | undefined,
  text: (key: string, fallback: string) => string,
): string | null {
  if (reason === TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1) {
    return text('plugins.triage.internal.contentWithheld', TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1);
  }
  if (reason === 'task_content_unavailable') {
    return text('plugins.triage.internal.encryptedUnavailable', 'This task is end-to-end encrypted, and this Account can’t open it yet. If it was just shared with you or your Team, you can open it after the person who shared it opens Happier again');
  }
  if (reason === 'task_not_found') {
    return text('plugins.triage.internal.noLongerShared', 'This task isn’t shared with you anymore');
  }
  return null;
}
