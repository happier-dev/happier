import { describe, expect, it } from 'vitest';
import { SESSION_USAGE_LIMIT_RECOVERY_OPERATION_RESULT_ERROR_STATUSES_V1 } from '@happier-dev/protocol/sessions/control/sessionUsageLimitRecoveryOperationResultV1';

import { t } from '@/text';

import { formatUsageLimitRecoveryOperationError } from './formatUsageLimitRecoveryOperationError';

describe('formatUsageLimitRecoveryOperationError', () => {
    it.each(SESSION_USAGE_LIMIT_RECOVERY_OPERATION_RESULT_ERROR_STATUSES_V1)(
        'presents the specific recovery reason for %s', (status) => {
            const message = formatUsageLimitRecoveryOperationError({
                status,
                errorCode: 'session_usage_limit_recovery_control_failed',
            });
            const expected = status === 'outcome_unknown'
                ? t('errors.scmOutcomeUnknown')
                : t(`session.usageLimitRecovery.operationErrors.${status}`);
            expect(message).toBe(expected);
            expect(message).not.toBe(t('errors.operationFailed'));
            expect(message).not.toContain('session.usageLimitRecovery.operationErrors.');
        },
    );

    it('maps recovery-control transport errors away from raw internal codes', () => {
        const message = formatUsageLimitRecoveryOperationError({
            error: 'session_usage_limit_recovery_control_remote_unavailable',
            errorCode: 'session_usage_limit_recovery_control_remote_unavailable',
        });

        expect(message).toBe(t('session.usageLimitRecovery.operationErrors.session_unreachable'));
        expect(message).not.toContain('session_usage_limit_recovery_control_remote_unavailable');
        expect(message).not.toContain('_');
    });

    it('tells an editor why the account was not switched', () => {
        expect(formatUsageLimitRecoveryOperationError({ status: 'unsupported', errorCode: 'permission_denied' }, 'switch_account_now'))
            .toBe(t('session.usageLimitRecovery.switchOwnerOnly'));
    });

    it('says the Session cannot be reached by this person instead of a generic failure', () => {
        expect(formatUsageLimitRecoveryOperationError({ status: 'unsupported', error: 'target_unavailable', errorCode: 'target_unavailable' }))
            .toBe(t('errors.actionTargetUnavailable'));
    });

    it.each([
        { errorCode: 'codex_reset_credit_sign_in_required', message: t('newSession.codexCloud.signInRequired') },
        { errorCode: 'codex_reset_credit_rejected', message: t('errors.operationFailed') },
        { errorCode: 'outcome_unknown', message: t('errors.scmOutcomeUnknown') },
        { errorCode: 'custodian_only', message: t('errors.custodianOnly') },
    ])('presents the typed native reset-credit cause $errorCode', ({ errorCode, message }) => {
        expect(formatUsageLimitRecoveryOperationError({ status: 'unsupported', errorCode }, 'consume_reset_credit')).toBe(message);
    });

    it.each([
        { errorCode: 'auth_failure', message: t('connectedServices.errors.quotaRefreshNoLogin') },
        { errorCode: 'missing_auth', message: t('connectedServices.errors.quotaRefreshFailed') },
        { errorCode: 'agent_cli_update_required', message: t('connectedServices.errors.quotaRefreshFailed') },
        { errorCode: 'provider_backoff', message: t('connectedServices.errors.quotaRefreshRateLimited') },
    ])('says why a usage check failed instead of calling it unsupported ($errorCode)', ({ errorCode, message }) => {
        expect(formatUsageLimitRecoveryOperationError({ status: 'unsupported', errorCode }, 'check_now')).toBe(message);
    });

    it('maps unknown error codes to generic product copy instead of forwarding boundary detail', () => {
        const rawCode = '/private/runner/session?token=never-render-this';
        const message = formatUsageLimitRecoveryOperationError({
            error: 'provider is still rate limited',
            errorCode: rawCode,
        });

        expect(message).toBe(t('errors.operationFailed'));
        expect(message).not.toContain('/private/runner/session');
        expect(message).not.toContain('token=never-render-this');
    });
});
