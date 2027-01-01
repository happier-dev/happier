import { SCM_OPERATION_ERROR_CODES, ScmCommitCreateResponseSchema } from '@happier-dev/protocol/scm';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';
import { router } from 'expo-router';
import { isDeferredApprovalResult, normalizeActionExecutorThrownError } from '@happier-dev/protocol/actions/executor/resultProjection';
import type { PluginUiActionFailureV1 } from '@happier-dev/protocol/plugins/ui/client';
import { isTeamSeatPendingV1 } from '@happier-dev/protocol/teams';
import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { presentDemoUnavailableNotice } from '@/components/ui/surfaces/demoUnavailablePresentation';
import { Modal } from '@/modal';
import { isDemoUnavailable } from '@/sync/runtime/demoUnavailable';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { readSafeFailureDetails } from '@/utils/errors/actionFailureDetails';
import { presentActionExecutionFailure, type FailurePresentationOptions } from './resolveActionExecutionFailureMessage';

/** UI callbacks preserve typed refusals and distinguish pending approval from completion. */
export function presentActionExecutionResult(result: ActionExecuteResult, actionId?: string): void {
    if (!result.ok) {
        alertActionExecutionFailure(result);
    } else if (isDeferredApprovalResult(result)) {
        Modal.alert(t('toolView.approvalRequested.title'), t('toolView.approvalRequested.description'));
    } else if (isTeamSeatPendingV1(result.result)) {
        Modal.alert(t('teams.billing.requestedTitle'), t('teams.billing.waitsOnSeats'));
    } else if (actionId === 'scm.commit.create') {
        const commit = ScmCommitCreateResponseSchema.safeParse(result.result);
        if (commit.success && !commit.data.success && commit.data.errorCode === SCM_OPERATION_ERROR_CODES.COMMIT_REQUIRED) {
            alertActionFailure({ code: commit.data.errorCode, reason: t('errors.scmNothingToCommit') });
        }
    }
}

type FailureRecovery = NonNullable<Parameters<typeof alertActionFailure>[0]['recovery']> & Readonly<{
    /** The person goes on where they are: a form with this message stays open. */
    staysInPlace?: true;
}>;

/** A shared account answers only the device it was shared to: this one can take its place for the next share. */
export function readUseThisDeviceRecovery(failure: Readonly<{ details?: unknown }>): FailureRecovery | undefined {
    if (typeof failure.details !== 'object' || failure.details === null) return undefined;
    const { recoveryAction, homeId, accountId } = failure.details as Readonly<Record<string, unknown>>;
    if (recoveryAction !== 'use_this_device' || typeof homeId !== 'string' || typeof accountId !== 'string') return undefined;
    const recovery: FailureRecovery = { label: t('capabilities.mcpSignIn.useThisDevice'), staysInPlace: true, onPress: () => {
        void (async () => {
            try {
                const { useThisDeviceForPlainBrokerSigning } = await import('@/sync/ops/connectedAccounts/connectedAccountBroker');
                await useThisDeviceForPlainBrokerSigning({ serverId: homeId, accountId });
                publishPresentationNotice({ key: 'shared-account-device', severity: 'info', message: t('teams.credentials.share.askAgain') });
            } catch (error) {
                alertActionExecutionFailure({ ok: false, ...normalizeActionExecutorThrownError(error) }, { recovery });
            }
        })();
    } };
    return recovery;
}

/** The one step a refusal offers from its message: this device for a shared account, or the settings page it names. */
export function readFailureRecovery(failure: Pick<PluginUiActionFailureV1, 'remediation' | 'details'>): FailureRecovery | undefined {
    const useThisDevice = readUseThisDeviceRecovery(failure);
    if (useThisDevice) return useThisDevice;
    const remediation = failure.remediation;
    if (remediation?.kind !== 'openSettings' || !remediation.path.startsWith('/settings/')) return undefined;
    return { label: t('modals.openSettings'), onPress: () => router.push(remediation.path as never) };
}

export function alertActionExecutionFailure(failure: PluginUiActionFailureV1, options?: FailurePresentationOptions & Readonly<{
    fallbackMessage?: string;
    title?: string;
    recovery?: Parameters<typeof alertActionFailure>[0]['recovery'];
    alert?: Parameters<typeof alertActionFailure>[1];
}>): void {
    if (isDemoUnavailable(failure)) {
        presentDemoUnavailableNotice();
        return;
    }
    alertActionFailure({
        title: options?.title,
        reason: presentActionExecutionFailure(failure, options?.fallbackMessage, options).reason,
        code: failure.errorCode,
        requestId: failure.requestId,
        context: {
            ...readSafeFailureDetails(failure.details),
            ...(failure.effectAttempted === undefined ? {} : { effectAttempted: failure.effectAttempted }),
        },
        failureCause: failure.failureCause,
        recovery: options?.recovery ?? readFailureRecovery(failure),
    }, options?.alert);
}
