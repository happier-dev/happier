import { SessionAccessErrorCodeV1Schema } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';

import { presentSessionAccessReason } from '@/components/sessions/access/presentSessionAccessFailure';
import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { Consultation, ConsultationFailure } from './askSomebodyTypes';

export function consultationFailureLabel(failure: ConsultationFailure): string {
    if (failure.errorCode === 'consultation_questions_settled') return t('tools.askUserQuestion.withdrawn');
    const accessReason = SessionAccessErrorCodeV1Schema.safeParse(failure.errorCode);
    if ('ok' in failure && accessReason.success) return presentSessionAccessReason(accessReason.data).message;
    return 'ok' in failure ? presentActionExecutionFailure(failure, t('askSomebody.failed')).reason
        : discussionFailureLabel(failure.errorCode);
}

/** Report shares this consultation made, with delivery certainty kept separate. */
export function consultationFailureWithSharing(
    reason: string | undefined,
    name: string,
    sharing: Consultation['sourceSharing'],
    notSent: boolean,
): string {
    if (!sharing) return reason ?? '';
    const { shared, total } = sharing;
    const history = total === 1 ? t('askSomebody.help.sharedSession', { name })
        : t('askSomebody.help.sharedSessions', { name, shared, total });
    return [reason, notSent ? t('askSomebody.help.questionNotSent') : null, history].filter(Boolean).join(' ');
}
