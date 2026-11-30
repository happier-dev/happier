import { readSessionAwarenessPresentationRankV1 } from '@happier-dev/protocol/sessions/awareness/presentationV1';
import { followDeliveryMuteScopeKeyV1 } from '@happier-dev/protocol/sessions/follow/sessionDeliveryMuteV1';
import type { OtherAccountFollowV1 } from '@happier-dev/protocol/sessions/follow/accountFollow';
import type { WorkflowRunStepProgressV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { resolveInboxItemPageRoute, type InboxItemFocus } from '@/components/inbox/inboxItemFocus';
import { readWorkflowRunWorkStatusFacts } from '@/components/work/status/workflowWorkStatusFacts';
import { isTerminalWorkflowRunState, resolveWorkStatusTone } from '@/components/work/status/resolveWorkStatusTone';
import { formatWorkflowRunDisplayName, resolveWorkflowRunDisplayName } from '@/components/workflows/presentation/workflowRunDisplayName';
import { describeWorkflowRunProgress } from '@/components/workflows/presentation/workflowRunProgress';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import type { WorkflowRunRow } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';

import type { ActivityAttentionItem } from '../attention/activityAttentionTypes';
import { activityItemInstanceKey } from './activityItemInstanceKey';

export type ActivityWorkflowRunRow = Pick<WorkflowRunRow, 'id' | 'metadata' | 'summary' | 'updatedAt'>;

function readSingleRunningStepName(progress: WorkflowRunStepProgressV1 | null | undefined): string | null {
    let runningStepName: string | undefined;
    for (const destination of progress?.destinations ?? []) {
        if (destination.observation?.lifecycle !== 'running') continue;
        if (runningStepName !== undefined) return null;
        runningStepName = destination.name?.trim() ?? '';
    }
    return runningStepName || null;
}

export function buildWorkflowActivityItem(
    row: ActivityWorkflowRunRow,
    scope: ServerAccountScope,
    follow?: OtherAccountFollowV1,
): ActivityAttentionItem | null {
    const summary = row.summary;
    if (!summary) return null;

    const workStatus = resolveWorkStatusTone({ kind: 'workflow_run', facts: readWorkflowRunWorkStatusFacts(summary) });
    const active = !isTerminalWorkflowRunState(summary.state);
    const hold = active && summary.attentionRequired ? summary.heldStep : null;
    const holdType = hold?.kind === 'child_session_permission' ? 'approval' : 'decision';
    const attentionState = hold ? holdType === 'approval' ? 'permission_required' : 'action_required'
        : workStatus.tone === 'danger' ? 'failed'
            : workStatus.bucket === 'working' ? 'thinking' : 'ready';
    const openTarget: InboxItemFocus = hold?.kind === 'child_session_permission'
        ? { kind: 'session', serverId: scope.serverId, id: hold.sessionId }
        : { kind: 'workflow_run', serverId: scope.serverId, id: row.id, ...(hold ? { invocationId: hold.invocationId } : {}) };
    const subject = { kind: 'workflow_run', runId: row.id } as const;
    const sourceKey = followDeliveryMuteScopeKeyV1({ kind: 'source', source: subject });
    const progress = summary.stepProgress && summary.stepProgress.total > 0
        ? { completed: summary.stepProgress.completed, total: summary.stepProgress.total } : undefined;
    return {
        kind: 'item', glyph: 'workflow', scope, subject, sourceKey,
        occurrenceKey: hold ? JSON.stringify([sourceKey, hold.invocationId]) : sourceKey,
        activityInstanceKey: activityItemInstanceKey(scope, sourceKey),
        meaningfulActivityAt: row.updatedAt,
        // A hold has no entry time from the Run owner; the Run's age would misread as time waiting on you.
        ...(hold ? {} : { sinceMs: Date.parse(summary.createdAt) }),
        active, hasAttention: true,
        workStatus: hold ? { ...workStatus, attentionType: holdType } : { ...workStatus, attentionType: 'update' },
        attentionState, priority: readSessionAwarenessPresentationRankV1(attentionState),
        title: formatWorkflowRunDisplayName(resolveWorkflowRunDisplayName(row.metadata), summary.state),
        subtitle: hold?.label ?? (active && progress
            ? readSingleRunningStepName(summary.stepProgress) ?? describeWorkflowRunProgress(summary.stepProgress)
            : null),
        openTarget, openRoute: resolveInboxItemPageRoute(openTarget),
        template: hold ? 'needs_you' : active && progress ? 'progress' : 'status',
        ...(progress ? { progress } : {}),
        ...(follow && hold ? { follow: {
            policies: [follow.policy, ...(follow.onceDeliveries?.some(delivery => delivery.event.kind === 'needs_you'
                && delivery.event.type === holdType) ? [{ preset: 'everything' as const }] : [])],
            event: { kind: 'needs_you' as const, type: holdType },
        } } : {}),
    };
}
