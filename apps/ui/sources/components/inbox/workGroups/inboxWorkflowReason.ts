import { workflowRunPresentedFailureAt } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { InboxWorkItem } from '@/activity/presentation/buildInboxWorkGroups';
import { isTerminalWorkflowRunState } from '@/components/workflows/presentation/workflowLifecyclePresentation';
import { resolveWorkflowRunProblemPresentation } from '@/components/workflows/presentation/workflowProblemPresentation';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { t } from '@/text';

/** Failed Updates lead with the Run name even when opening its history will show a read problem. */
export function readInboxWorkflowRunTitle(row: Extract<InboxWorkItem, { kind: 'workflow_run' }>['row'], sourceTitle?: string | null): string {
    return formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(row.metadata, undefined, sourceTitle), row.summary?.state);
}

export function readInboxWorkflowFailureReason(summary: Extract<InboxWorkItem, { kind: 'workflow_run' }>['row']['summary']): string | null {
    return summary && (summary.state === 'failed' || workflowRunPresentedFailureAt(summary) !== null) ? resolveWorkflowRunProblemPresentation(summary)?.message ?? null : null;
}

/** The Run's admitted hold, shared by its Inbox row and Brief; never inferred from its title. */
export function buildInboxWorkflowReasonFacts(item: Extract<InboxWorkItem, { kind: 'workflow_run' }>): readonly string[] {
    const summary = item.row.summary;
    if (!item.heldStepLabel || summary && isTerminalWorkflowRunState(summary.state)) return [];
    const moreHeld = Math.max(0, (summary?.heldCount ?? 1) - 1);
    const sentence = moreHeld > 0
        ? t('workflows.run.attentionWaitRowMore', { step: item.heldStepLabel, count: moreHeld })
        : item.heldStepNeed === 'approval'
            ? t('workflows.run.attentionApprovalRow', { step: item.heldStepLabel })
            : t('workflows.run.attentionWaitRow', { step: item.heldStepLabel });
    return [sentence, ...(item.heldStepLaneLabel ? [item.heldStepLaneLabel] : [])];
}
