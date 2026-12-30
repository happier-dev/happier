import { discussionFailureLabel } from '@/components/discussions/discussionFailureLabel';
import { presentActionExecutionFailure } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import type { ConsultationFailure } from './askSomebodyTypes';

export function consultationFailureLabel(failure: ConsultationFailure): string {
    if (failure.errorCode === 'consultation_questions_settled') return t('tools.askUserQuestion.withdrawn');
    return 'ok' in failure ? presentActionExecutionFailure(failure, t('askSomebody.failed')).reason
        : discussionFailureLabel(failure.errorCode);
}
