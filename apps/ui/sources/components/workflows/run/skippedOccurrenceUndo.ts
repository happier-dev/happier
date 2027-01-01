import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowTriggerSetV1 } from '@happier-dev/protocol/workflows/triggers/workflowTriggerActionsV1';

import { publishPresentationNotice } from '@/components/sessions/presentation/presentationNotices';
import { resolveSkipUndoProblem } from '@/components/workflows/presentation/workflowProblemPresentation';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { getStorage } from '@/sync/domains/state/storageStore';
import { refreshWorkflowRunById } from '@/sync/engine/workflows/refreshWorkflowRun';
import { workflowRunStoreKey } from '@/sync/store/domains/workflowRuns';
import { t } from '@/text';
import { fireAndForget } from '@/utils/system/fireAndForget';

import { executeOccurrenceRunAction } from './occurrenceRunActions';
import { isSkippedScheduleDate } from '@/components/work/status/workflowWorkStatusFacts';
import { describeSkippedOccurrence } from './waitingOccurrence';

async function readCurrentDate(runId: string, lifetime: ServerAccountScopeLifetime): Promise<WorkflowRunSummaryV1 | null> {
    await refreshWorkflowRunById(runId, { accountLifetime: lifetime, fence: lifetime });
    return getStorage().getState().workflowRunsById[workflowRunStoreKey(runId, lifetime.scope)]?.summary ?? null;
}

/** Says that a date was left out, with Undo. Silent when a computer took it first: its row then says what happened. */
export async function offerSkippedOccurrenceUndo(
    runId: string, saved: WorkflowTriggerSetV1 | undefined, lifetime: ServerAccountScopeLifetime,
): Promise<void> {
    // The Home counts the skip as a change of its own, and only its Run says that nothing took the date before it.
    const skipped = await readCurrentDate(runId, lifetime);
    if (!skipped || !isSkippedScheduleDate(skipped) || !lifetime.isCurrent()) return;
    const key = `waiting-occurrence-skipped:${lifetime.scope.serverId}:${runId}`;
    publishPresentationNotice({
        key,
        severity: 'info',
        message: describeSkippedOccurrence(skipped, saved),
        undo: {
            label: t('common.undo'),
            run: () => fireAndForget(undoSkip(key, skipped, lifetime), { tag: 'skippedOccurrenceUndo.undo' }),
        },
    });
}

async function undoSkip(key: string, skipped: WorkflowRunSummaryV1, lifetime: ServerAccountScopeLifetime): Promise<void> {
    try {
        const settled = await executeOccurrenceRunAction('automation.run.undo_skip',
            { runId: skipped.id, expectedRevision: skipped.revision }, lifetime);
        if (!settled) publishPresentationNotice({ key, severity: 'info', message: t('workflows.waiting.asked') });
    } catch (error) {
        const current = await readCurrentDate(skipped.id, lifetime).catch(() => null);
        const message = resolveSkipUndoProblem(error, current?.state ?? null);
        if (message && lifetime.isCurrent()) publishPresentationNotice({ key, severity: 'error', message });
    }
}
