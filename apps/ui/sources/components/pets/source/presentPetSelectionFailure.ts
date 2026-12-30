import {
    ClientActionFailureDetailsV1Schema,
    isActionApprovalDeclinedErrorCode,
    type ActionExecuteResult,
} from '@happier-dev/protocol/actions/actionExecutionResult';

import { Modal } from '@/modal';
import { resolveActionExecutionFailureMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

export function presentPetSelectionFailure(result: ActionExecuteResult): void {
    if (result.ok || result.errorCode === 'cancelled' || result.errorCode === 'approval_required'
        || isActionApprovalDeclinedErrorCode(result.errorCode)) return;

    if (result.errorCode === 'action_account_scope_changed') {
        // The mounted invocation lost its Account lifetime before it could present a result.
        const details = ClientActionFailureDetailsV1Schema.safeParse(result.details);
        if (details.data?.reason === 'client_account_scope_changed') return;
    }

    const fallback = result.errorCode === 'pet_not_found' || result.errorCode === 'custom_pet_sync_unavailable'
        || result.errorCode === 'feature_disabled'
        ? t('errors.actionTargetUnavailable')
        : t('common.requestFailed');
    Modal.alert(t('common.error'), resolveActionExecutionFailureMessage(result, fallback) ?? fallback);
}
