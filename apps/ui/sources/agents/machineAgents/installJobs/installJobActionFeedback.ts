import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ActionExecuteResult } from '@happier-dev/protocol/actions/actionExecutionResult';

import { Modal } from '@/modal';
import { machinePageHref } from '@/components/machines/page/machinePageHref';
import { t } from '@/text';

import { AgentInstallJobRpcError } from './api';
import { presentAgentInstallJobRpcFailure } from './presentAgentInstallJobFailure';

/** Typed Action refusals resolve normally; mounted install controls must still show them. */
export async function withAgentInstallJobFailureFeedback(
    request: Promise<ActionExecuteResult>,
    isCurrent: () => boolean,
    navigate: (href: ReturnType<typeof machinePageHref>) => void,
): Promise<ActionExecuteResult> {
    const report = (error: unknown) => {
        if (!isCurrent()) return;
        if (error instanceof AgentInstallJobRpcError && (
            isActionApprovalDeclinedErrorCode(error.code)
            || error.code === 'cancelled' || error.code === 'scope_retired'
            || error.code === 'action_account_scope_changed'
        )) return;
        const failure = presentAgentInstallJobRpcFailure(error);
        const target = failure.securityTarget;
        Modal.alert(failure.title, failure.body, target ? [
            { text: t('machineDetailPage.subPages.security'), onPress: () => {
                if (isCurrent()) navigate(machinePageHref({ door: 'rail', target, tab: { id: 'security' } }));
            } },
            { text: t('common.cancel'), style: 'cancel' },
        ] : undefined);
    };
    try {
        const result = await request;
        if (!result.ok) report(AgentInstallJobRpcError.fromFailure(result));
        return result;
    } catch (error) {
        report(error);
        throw error;
    }
}
