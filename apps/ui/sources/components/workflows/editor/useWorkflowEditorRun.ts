import * as React from 'react';
import { walkWorkflowBlocks, workflowDefinitionInvocationBlocksV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { useRefreshWorkflowRunDetail, useRetainedWorkflowRunDetail } from '@/components/workflows/run/useOpenedWorkflowRunDetail';
import { useWorkflowRunInvocationHistory } from '@/components/workflows/run/useWorkflowRunInvocationHistory';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { useActiveServerAccountScopeLifetime, useWorkflowRun } from '@/sync/domains/state/storage';

/** One inspected Run supplies the invocation history and its accepted placement to the editor. */
export function useWorkflowEditorRun(
    runId: string | null,
    accountLifetime?: ServerAccountScopeLifetime | null,
    options?: Readonly<{ canvasShown: boolean }>,
) {
    const activeLifetime = useActiveServerAccountScopeLifetime();
    const lifetime = accountLifetime === undefined ? activeLifetime : accountLifetime;
    const detail = useRetainedWorkflowRunDetail(runId, lifetime);
    const row = useWorkflowRun(runId, { scope: lifetime?.scope ?? null });
    const definition = detail?.definition;
    const frozenChildren = detail?.acceptedContext?.frozenChildren;
    const canvasShown = options?.canvasShown === true;
    const includeContent = React.useMemo(() => {
        if (!canvasShown || !definition) return undefined;
        // A bodyless index cannot tell apart equal ordinals on the two sides of an If.
        const definitions = [definition, ...Object.values(frozenChildren ?? {})];
        if (definitions.some(frozen => walkWorkflowBlocks(workflowDefinitionInvocationBlocksV1(frozen))
            .some(block => block.kind === 'if' && block.then.length > 0 && block.otherwise.length > 0))) return true;
        return undefined;
    }, [canvasShown, definition, frozenChildren]);
    const history = useWorkflowRunInvocationHistory(runId, lifetime, includeContent ? { includeContent } : undefined);
    useRefreshWorkflowRunDetail(runId, lifetime, detail, history);
    // Live updates reach the Run's row; the opened detail keeps the state it was read with.
    return { history, detail, lifetime, run: detail === undefined ? undefined : row?.summary ?? detail.run };
}
