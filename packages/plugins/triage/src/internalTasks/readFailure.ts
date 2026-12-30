import { TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1 } from '@happier-dev/plugin-sdk/protocol';
import { TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1 } from '../sourceResourceFailure.js';

type InternalTaskReadFailure = Readonly<{ title: string; description?: string }>;

/** Shared task refusal copy for both an exact observation and an already mounted source detail. */
export function presentInternalTaskReadFailure(
  reason: string | undefined,
  text: (key: string, fallback: string) => string,
  accountEncryptionMode: 'plain' | 'e2ee',
): InternalTaskReadFailure | null {
  if (reason === TASK_EXACT_READ_CONTENT_WITHHELD_REASON_V1) {
    return { title: text('plugins.triage.internal.contentWithheld', TRIAGE_EXACT_READ_CONTENT_WITHHELD_MESSAGE_V1) };
  }
  if (reason === 'task_content_unavailable' && accountEncryptionMode === 'plain') {
    // No key can come to an Account with Home-managed storage: waiting never opens it.
    return {
      title: text('plugins.triage.internal.plainAccount.title', 'Your account can’t open this task'),
      description: text('plugins.triage.internal.plainAccount.description', 'It’s encrypted, and your account uses Home-managed storage. To open it, turn on end-to-end encryption in Settings → Account → Sign-in & security, or ask for a task that isn’t encrypted.'),
    };
  }
  if (reason === 'task_content_unavailable') {
    return { title: text('plugins.triage.internal.encryptedUnavailable', 'This task is end-to-end encrypted, and this Account can’t open it yet. If it was just shared with you or your Team, you can open it after the person who shared it opens Happier again') };
  }
  if (reason === 'task_not_found') {
    return { title: text('plugins.triage.internal.noLongerShared', 'This task isn’t shared with you anymore') };
  }
  return null;
}
