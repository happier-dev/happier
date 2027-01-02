import { readHostApprovalResultArtifactId } from '@happier-dev/session-core/messages';
import { APPROVAL_RESULT_LOCAL_ID_PREFIX, ApprovalExecutionV2Schema, ApprovalRequestV2StatusSchema } from '@happier-dev/protocol/approvals/approvalRequestV1';
import { readActionFailurePresentationV1 } from '@happier-dev/protocol/actions/actionFailurePresentation';
import { formatApprovalStatusLabel, isSessionStartUnconfirmed } from '@/components/approvals/approvalStatusLabel';
import { resolveActionTitle } from '@/text/actionTitles';
import { t } from '@/text';

export function approvalResultLocalId(artifactId: string): string {
  return `${APPROVAL_RESULT_LOCAL_ID_PREFIX}${artifactId}`;
}

/**
 * The Agent reads the result payload. The transcript and queued row use the receipt text.
 * A successful execution also carries its Action's output for the transcript result card.
 * The caller says how a declined check's reason reads: that wording loads the approval screens and
 * the store, and the store reads receipts too.
 * Null for every other message, including a person's own words that happen to look like a payload.
 */
export function readApprovalResultReceipt(
  message: Parameters<typeof readHostApprovalResultArtifactId>[0] & Readonly<{ text: string }>,
  presentDeclineReason: (reason: string | null | undefined) => string | null,
  ownerAccountId: string | undefined,
) {
  const artifactId = readHostApprovalResultArtifactId(message, ownerAccountId);
  if (artifactId === null) return null;
  let payload: { actionId?: unknown; status?: unknown; execution?: unknown } | null;
  try {
    payload = JSON.parse(message.text);
  } catch {
    payload = null;
  }
  const actionId = typeof payload?.actionId === 'string' ? payload.actionId : '';
  const action = resolveActionTitle(actionId, null);
  const parsedStatus = ApprovalRequestV2StatusSchema.safeParse(payload?.status);
  const status = parsedStatus.success ? parsedStatus.data : null;
  const execution = ApprovalExecutionV2Schema.safeParse(payload?.execution);
  // An approved Action whose run failed never reads as a success. Its cause is said once, on the card.
  if ((status === 'approved' || status === 'executed') && execution.success && !execution.data.ok) {
    return { artifactId, status, text: [formatApprovalStatusLabel('failed'), action].join(' · ') };
  }
  if (status === 'approved' || status === 'executed') {
    const unconfirmed = execution.success && execution.data.ok && isSessionStartUnconfirmed(actionId, execution.data.result);
    return { artifactId, status, text: unconfirmed
      ? [formatApprovalStatusLabel('outcome_unknown'), action, t('newSession.launchStillPendingBody')].join(' · ')
      : t('message.approvalResult', { action }),
      actionResult: actionId && execution.success && execution.data.ok && execution.data.result !== undefined
        ? { actionId, result: execution.data.result } : null };
  }
  const refusal = execution.success && !execution.data.ok
    ? readActionFailurePresentationV1(execution.data.errorCode, execution.data.details) : null;
  return { artifactId, status, text: [status && formatApprovalStatusLabel(status), action, presentDeclineReason(refusal?.message)]
    .filter(Boolean).join(' · ') };
}

export function readApprovalResultReceiptText(
  ...args: Parameters<typeof readApprovalResultReceipt>
): string | null {
  return readApprovalResultReceipt(...args)?.text ?? null;
}
