import { projectWorkflowWaitV1, type WorkflowWaitPresentation } from '@happier-dev/plugin-ui/presentation';
import type { WorkflowInvocationDetailV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

export function projectWorkflowWaitsByRun(details: readonly WorkflowInvocationDetailV1[] | undefined) {
    const waitsByRunId = new Map<string, WorkflowWaitPresentation[]>();
    for (const detail of details ?? []) {
        const wait = projectWorkflowWaitV1(detail);
        if (!wait) continue;
        const runId = detail.index.runId;
        const waits = waitsByRunId.get(runId);
        if (waits) waits.push(wait);
        else waitsByRunId.set(runId, [wait]);
    }
    return waitsByRunId;
}
