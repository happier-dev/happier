import {
    normalizeSessionUsageLimitRecoveryOperationResultV1,
    type SessionUsageLimitRecoveryOperationResultErrorStatusV1,
} from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';

import { resolveConnectedServiceSettingsErrorMessage } from '@/components/settings/connectedServices/connectedServiceSettingsErrors';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import type { SessionUsageLimitRecoveryActionKind } from './sessionUsageLimitRecoveryPresentation';

export function formatUsageLimitRecoveryOperationError(result: Readonly<{
    error?: string;
    errorCode?: string;
    status?: SessionUsageLimitRecoveryOperationResultErrorStatusV1;
    recoveryLifecycle?: true;
    resetCreditNotUsed?: true;
}>, action?: SessionUsageLimitRecoveryActionKind): string {
    if (result.recoveryLifecycle) return t(result.resetCreditNotUsed
        ? 'session.usageLimitRecovery.resetCreditNotUsedFollowUpFailed' : 'session.usageLimitRecovery.resetCreditFollowUpFailed');
    const normalized = result.status === undefined ? normalizeSessionUsageLimitRecoveryOperationResultV1({
        ok: false,
        errorCode: result.errorCode ?? result.error ?? 'session_usage_limit_recovery_control_failed',
    }) : null;
    const status = result.status ?? (normalized?.ok === false ? normalized.status : 'unsupported');
    if (action === 'switch_account_now' && result.errorCode === 'permission_denied') return t('session.usageLimitRecovery.switchOwnerOnly');
    // An Action refused before the control ran arrives as unsupported and keeps its own sentence.
    if (status === 'outcome_unknown' || status === 'unsupported' || action === 'consume_reset_credit') {
        const actionFailure = resolveActionExecutionErrorMessage({
            code: status === 'outcome_unknown' ? status : result.errorCode,
        }, '', { closedCodesOnly: true });
        if (actionFailure) return actionFailure;
    }
    // The Agent could run the check but could not read the account's usage.
    if (status === 'unsupported') switch (result.errorCode) {
        case 'auth_failure':
        case 'missing_auth':
        case 'network':
        case 'provider_backoff':
        case 'agent_cli_update_required':
            return resolveConnectedServiceSettingsErrorMessage({ code: result.errorCode }, { phase: 'usage' });
    }
    if (result.status !== undefined) {
        return t(`session.usageLimitRecovery.operationErrors.${result.status}`);
    }

    return status !== 'unsupported'
        ? t(`session.usageLimitRecovery.operationErrors.${status}`)
        : t('errors.operationFailed');
}
