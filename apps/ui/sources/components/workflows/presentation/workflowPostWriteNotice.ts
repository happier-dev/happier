import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED, HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import type { BrokerPermissionWithdrawal, WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isWorkflowWebhookRemovalFailure, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { FailedTriggerRenewal } from '@/sync/domains/workflows/renewTriggersAfterKeyChange';
import type { removeWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';

import { describeWebhookMayRemain } from './describeWebhookMayRemain';
import { formatWorkflowProblemMessage } from './workflowProblemPresentation';

function formatWorkflowPostWriteFailure(postWriteFailure: ActionExecuteFailure): string {
    if (postWriteFailure.errorCode === HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED) return describeWebhookMayRemain();
    if (isWorkflowWebhookRemovalFailure(postWriteFailure)) {
        return t(postWriteFailure.errorCode === GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED
            ? 'workflows.triggers.section.githubWebhookRemovalUnconfirmed' : 'workflows.triggers.section.mcpWebhookRemovalUnconfirmed');
    }
    const failure = WorkflowActionFailureV1Schema.safeParse(postWriteFailure).data;
    const error = new WorkflowActionError({
        message: postWriteFailure.error,
        rawCode: postWriteFailure.errorCode,
        rawDetails: postWriteFailure.details,
        ...(failure ? { failure } : {}),
    });
    const message = formatWorkflowProblemMessage(error);
    return failure ? message : resolveActionExecutionErrorMessage(postWriteFailure, message, { closedCodesOnly: true });
}

export function publishWorkflowPostWriteFailure(key: string, failure: ActionExecuteFailure | undefined): void {
    if (!failure) return;
    publishPresentationNotice({ key, severity: 'warning', code: failure.errorCode, message: formatWorkflowPostWriteFailure(failure) });
}

/** The Workflow is saved, but its schedules that hold their own copy of it couldn't be given the new one. */
export function publishWorkflowScheduleOlderVersionNotice(definitionId: string, failed: readonly FailedTriggerRenewal[]): void {
    // Somebody else's save in between isn't an older version.
    const older = failed.filter(({ set, error }) => set.armedWorkflowOutdated && set.context?.armedWorkflow?.bodyVersions[definitionId] !== undefined
        && !(error instanceof WorkflowActionError && error.code === 'currentness_conflict'));
    if (older.length === 0) return;
    const elsewhere = older.some(({ error }) => error instanceof WorkflowActionError && error.code === 'automation_installed_app_required');
    publishPresentationNotice({
        key: `workflow-schedule-older-version:${definitionId}`,
        severity: 'warning',
        message: [
            t('workflows.triggers.custody.refusals.savedOlderVersion', { workflows: joinList([...new Set(older.map(({ set }) => set.name ?? t('workflows.page.untitled')))]) }),
            t(elsewhere ? 'workflows.triggers.custody.refusals.installedAppRequired' : 'workflows.triggers.custody.refusals.saveForNewest'),
        ].join(' '),
    });
}

/** The write went through. Only the earlier permission stays where it was, and nothing uses it any more. */
export function publishBrokerPermissionWithdrawalNotice(receipt: Readonly<{ brokerPermissionWithdrawal?: BrokerPermissionWithdrawal }>): void {
    if (receipt.brokerPermissionWithdrawal !== 'not_withdrawn') return;
    publishPresentationNotice({ key: 'broker-permission-not-withdrawn', severity: 'info', message: t('workflows.triggers.section.brokerPermissionNotWithdrawn') });
}

/** Account trigger editors already present setup refusals separately. */
export function publishWorkflowTriggerPostWriteFailure(
    receipt: Awaited<ReturnType<typeof removeWorkflowTrigger>>,
    /** What the person deleted; `triggerId: null` is the whole set. */
    deleted?: Readonly<{ set: Pick<WorkflowTriggerSetV1, 'triggers'>; triggerId: string | null }>,
): void {
    publishBrokerPermissionWithdrawalNotice(receipt);
    const failure = receipt.postWriteFailure;
    if (!isWorkflowWebhookRemovalFailure(failure)) return;
    const key = 'set' in receipt ? `${receipt.set.automationId}:${receipt.set.revision}`
        : `${receipt.automationId}:${receipt.removedRevision ?? ''}`;
    const noticeKey = `workflow-trigger-follow-up:${key}`;
    if (deleted && failure.errorCode === HOSTED_REPOSITORY_WEBHOOK_REMOVAL_UNCONFIRMED) {
        const pluginIds = deleted.set.triggers.flatMap(trigger => trigger.kind === 'pluginEvent'
            && (deleted.triggerId === null || trigger.id === deleted.triggerId) ? [trigger.eventRef.pluginId] : []);
        publishPresentationNotice({ key: noticeKey, severity: 'warning', code: failure.errorCode,
            message: [t('workflows.triggers.section.triggerDeleted'), describeWebhookMayRemain(pluginIds)].join(' ') });
        return;
    }
    publishWorkflowPostWriteFailure(noticeKey, failure);
}
