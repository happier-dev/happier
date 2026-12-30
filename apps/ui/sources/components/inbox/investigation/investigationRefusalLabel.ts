import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

/** Why a reply didn't go out, in the words its own owner uses for that refusal. */
export function investigationRefusalLabel(cause: unknown): string {
    if (cause === 'permission_request_not_found' || cause === 'replaced') return t('answerTogether.replaced');
    if (cause === 'incomplete_question_answer') return t('investigation.needsChoice');
    if (cause === 'unnumbered_question_answer') return t('investigation.needsNumbers');
    if (typeof cause === 'string') return discussionFailureLabel(cause);
    if (typeof cause !== 'object' || cause === null || !('errorCode' in cause) || typeof cause.errorCode !== 'string') return t('answerTogether.failed');
    if ('kind' in cause && cause.kind === 'failed') return discussionFailureLabel(cause.errorCode);
    const error = 'error' in cause && typeof cause.error === 'string' ? cause.error : cause.errorCode;
    return presentActionExecutionFailure({ ok: false, errorCode: cause.errorCode, error }, t('answerTogether.failed')).reason;
}
