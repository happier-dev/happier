import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED } from '@happier-dev/protocol/automations/event-setup-result';
import { GSC_ACCESS_WITHDRAWAL_UNCONFIRMED } from '@happier-dev/protocol/growth/privateGscOAuth';
import { WorkflowActionFailureV1Schema } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { isWorkflowWebhookRemovalFailure, WorkflowActionError } from '@/sync/domains/workflows/workflowActionError';
import type { FailedTriggerRenewal } from '@/sync/domains/workflows/renewTriggersAfterKeyChange';
import type { removeWorkflowTrigger } from '@/sync/domains/workflows/workflowTriggerActions';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';
import { joinList } from '@/utils/text/joinList';
import { requestOpenExternalUrl } from '@/utils/url/requestOpenExternalUrl';

import { formatWorkflowProblemMessage } from './workflowProblemPresentation';

function formatWorkflowPostWriteFailure(postWriteFailure: ActionExecuteFailure): string {
    if (isWorkflowWebhookRemovalFailure(postWriteFailure)) {
        return t(postWriteFailure.errorCode === GITHUB_WEBHOOK_REMOVAL_UNCONFIRMED
            ? 'workflows.triggers.section.githubWebhookRemovalUnconfirmed' : 'workflows.triggers.section.mcpWebhookRemovalUnconfirmed');
    }
    if (postWriteFailure.errorCode === GSC_ACCESS_WITHDRAWAL_UNCONFIRMED) {
        return t('workflows.triggers.section.gscAccessWithdrawalUnconfirmed');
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

export function publishSearchConsoleAccessWithdrawnNotice(): void {
    publishPresentationNotice({
        key: 'workflow-gsc-access-withdrawn',
        severity: 'info',
        message: t('workflows.triggers.section.gscAccessWithdrawn'),
        action: {
            label: t('workflows.triggers.section.openGoogleAccount'),
            run: () => { void requestOpenExternalUrl('https://myaccount.google.com/connections'); },
        },
    });
}

/** Account trigger editors already present setup refusals separately. */
export function publishWorkflowTriggerPostWriteFailure(receipt: Awaited<ReturnType<typeof removeWorkflowTrigger>>): void {
    if (!isWorkflowWebhookRemovalFailure(receipt.postWriteFailure)
        && receipt.postWriteFailure?.errorCode !== GSC_ACCESS_WITHDRAWAL_UNCONFIRMED) return;
    const key = 'set' in receipt ? `${receipt.set.automationId}:${receipt.set.revision}`
        : `${receipt.automationId}:${receipt.removedRevision ?? ''}`;
    publishWorkflowPostWriteFailure(`workflow-trigger-follow-up:${key}`, receipt.postWriteFailure);
}
