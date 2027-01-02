import type { JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { ReviewModelOutputV1Schema } from '@happier-dev/protocol/reviews/reviewModelOutputV1';
import type { WorkerUpdateV1 } from '@happier-dev/protocol/sessions/relations/workerUpdateV1';
import { formatElapsedDuration } from '@/components/machines/durationWords';
import { t } from '@/text';
import { readWorkflowResultRows } from '@/components/workflows/presentation/workflowResultReading';
import { readWorkflowResultReviewId } from '@/components/workflows/run/workflowRunReviewResult';

/** The producer put the runtime failure in the result field. */
export function isWorkerResultFailure(update: WorkerUpdateV1, unreadableAnswer: string | null): boolean {
    const preview = update.runtimeIssueV1?.sanitizedPreview;
    const failure = update.workerKind === 'execution_run' ? update.executionRunOutcome?.error?.message : undefined;
    return Boolean(update.runtimeIssueV1 && update.result
        && (update.result === unreadableAnswer || update.result === update.runtimeIssueV1.code || update.result === preview || update.result === failure
            || (preview && update.result.includes(preview))));
}

/**
 * A worker's structured result reaches its Session as stored, for the Agent that reads it. A person reads its named
 * fields, a reviewer's own overview, or the Review a Run is the record of; one cut in the middle can't be read, and
 * the worker has it whole.
 */
export function readWorkerResult(update: WorkerUpdateV1): Readonly<{ text: string | undefined; reviewId: string | null; format?: 'plain' }> {
    const { result, quietV1 } = update;
    if (quietV1) {
        const duration = formatElapsedDuration(quietV1.elapsedMs, 'long');
        const text = quietV1.command
            ? t('sessionWork.workerUpdate.quietWithCommand', { duration, command: quietV1.command.name,
                runningFor: formatElapsedDuration(quietV1.command.elapsedMs, 'long') })
            : t('sessionWork.workerUpdate.quiet', { duration });
        return { text, reviewId: null, format: 'plain' };
    }
    // Retained Run reports can carry the executor's stop summary as their result. The card already shows the stopped state.
    if (update.workerKind === 'execution_run' && update.ownerState === 'cancelled' && result === 'Cancelled') {
        return { text: undefined, reviewId: null };
    }
    if (!result || !/^[[{]/.test(result)) return { text: result, reviewId: null };
    // A follow-up fact can stand after the value, on its own lines.
    const end = result.indexOf('\n\n');
    const stored = end === -1 ? result : result.slice(0, end);
    let value: JsonValue;
    try {
        value = JSON.parse(stored) as JsonValue;
    } catch {
        return { text: update.truncated && /^(?:\{"|\[\{?")/.test(result) ? undefined : result, reviewId: null };
    }
    const reviewed = ReviewModelOutputV1Schema.safeParse(value);
    if (reviewed.success) return { text: reviewed.data.overviewMarkdown, reviewId: null };
    const reviewId = update.workerKind === 'workflow_run' ? readWorkflowResultReviewId(value) : null;
    const fields = reviewId === null ? (readWorkflowResultRows(value) ?? []).map(row => `**${row.label}:** ${row.text}`) : [];
    const text = [...fields, ...(end === -1 ? [] : [result.slice(end + 2)])].join('\n\n');
    return { text: text || undefined, reviewId };
}
