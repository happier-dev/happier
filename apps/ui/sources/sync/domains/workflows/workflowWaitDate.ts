import type { WorkflowWaitMetadataV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { t } from '@/text';
import { formatMoment } from '@/utils/datetime/formatMoment';

export type WorkflowWaitDate = Pick<WorkflowWaitMetadataV1, 'waitEndsAt' | 'dateOnly'>;

/** The date a waiting step ends at, said the same way in the editor, on its Run and in its history. */
export function formatWorkflowWaitTime(waitEndsAt: string): string {
    return formatMoment(Date.parse(waitEndsAt), Date.now());
}

/** What a waiting step with a date does, for its card in the editor; `null` when only a person ends it. */
export function formatWorkflowWaitRule(wait: WorkflowWaitDate): string | null {
    if (wait.waitEndsAt === undefined) return null;
    return t(wait.dateOnly ? 'workflows.review.waitsUntil' : 'workflows.review.waitsForYouUntil', { time: formatWorkflowWaitTime(wait.waitEndsAt) });
}
