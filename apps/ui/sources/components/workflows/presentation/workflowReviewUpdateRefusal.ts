import type { WorkflowProgressEnvelopeV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { t } from '@/text';

/** An answer counts even when the change that came with it wasn't taken. Says so and why; null where nothing was refused. */
export function describeWorkflowReviewUpdateRefusal(reason: WorkflowProgressEnvelopeV1['reason'] | null): string | null {
    if (reason?.reviewUpdateRefused !== true) return null;
    const why = reason.code === 'stale_revision' ? t('workflows.run.stepsEdit.changedMeanwhile')
        : reason.code === 'needs_new_start' ? t('workflows.run.stepsEdit.needsNewStartBody')
            : reason.code === 'run_access_denied' ? t('workflows.run.stepsEdit.notAllowed') : t('workflows.run.stepsEdit.notAccepted');
    return `${t('workflows.run.stepsEdit.answeredWithout')} ${why}`;
}
