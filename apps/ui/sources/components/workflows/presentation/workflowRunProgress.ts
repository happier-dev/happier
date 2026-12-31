import { REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1, reviewImproveEvaluationCountV1 } from '@happier-dev/protocol/workflows/builtins/reviewAndConverge';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import { t } from '@/text';
import { formatWithCachedNumberFormatter } from '@/utils/datetime/cachedIntlFormatters';

const REVIEW_IMPROVE_NO_LIMIT_EVALUATIONS = reviewImproveEvaluationCountV1({
    automaticFixRounds: REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1,
});

/** A loop carries a number even when nothing bounds it: the largest one a Run can count to, which nobody chose. */
export function isWorkflowRoundCountUnlimited(count: number): boolean {
    return count >= REVIEW_IMPROVE_MAX_FIX_ROUNDS_V1;
}

/** The wire progress carries the technical loop bound as the total for No limit. */
export function describeWorkflowRunUnboundedLoopProgress(progress: WorkflowRunSummaryV1['stepProgress']): string | null {
    const loop = progress?.currentLoop;
    return loop?.total === REVIEW_IMPROVE_NO_LIMIT_EVALUATIONS
        ? formatWithCachedNumberFormatter(loop.completed)
        : null;
}

/** FIN's authored-step summary is distinct from public invocation counts. */
export function describeWorkflowRunProgress(progress: WorkflowRunSummaryV1['stepProgress']): string | null {
    if (!progress) return null;
    return describeWorkflowRunUnboundedLoopProgress(progress) ?? [
        progress.skipped !== undefined && progress.skipped > 0
            ? t('workflows.run.completedWithSkipped', { completed: progress.completed, skipped: progress.skipped })
            : t('workflows.list.stepsProgress', progress),
        progress.currentLoop ? t('workflows.list.loopProgress', progress.currentLoop) : null,
    ].filter(Boolean).join(' · ');
}

/**
 * Accepted destination identity for a lean Run row, never a guessed loop total.
 * The row's Run status owns its lifecycle word; destination observations belong in Run detail.
 * A step named like the Run row it qualifies (`runName`) adds nothing and is left out, as the scheduled
 * occurrence row leaves it out.
 */
export function describeWorkflowRunDestinationProgress(progress: WorkflowRunSummaryV1['stepProgress'], sessionId: string, runName?: string): string[] {
    return progress?.destinations?.flatMap(leaf => {
        if (!leaf.sessionIds.includes(sessionId) || leaf.ordinal === undefined) return [];
        const title = leaf.name?.trim() || t('message.provenanceWorkflow');
        if (runName !== undefined && title === runName.trim()) return [];
        return [t('sessionWork.scheduled.step', { ordinal: leaf.ordinal, title })];
    }) ?? [];
}
