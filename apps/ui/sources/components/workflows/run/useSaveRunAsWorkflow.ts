import * as React from 'react';
import type { WorkflowRunAcceptedContextV1, WorkflowRunGetResultV1 } from '@happier-dev/protocol/workflows/actionsV1';
import type { WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';
import { useDestinationRouter } from '@/components/appShell/workspace/DestinationInstanceHost';
import type { ReturnedResultRow } from '@/components/results/useReturnedResults';
import { isTerminalWorkflowRunState } from '@/components/work/status/resolveWorkStatusTone';
import { useEventCallback } from '@/hooks/ui/useEventCallback';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { buildWorkflowSaveFromRunSeed, storeWorkflowReviewedRunSeed } from '@/sync/domains/workflows/workflowReviewedRunSeed';

type RunWorkflowDraftScope = Readonly<{
    accountLifetime: ServerAccountScopeLifetime | null;
    serverId?: string;
    isCurrent: () => boolean;
}>;

function useOpenRunWorkflowDraft(params: RunWorkflowDraftScope, setupOnly?: true) {
    const router = useDestinationRouter();
    const { accountLifetime, serverId, isCurrent } = params;
    return React.useCallback(({ run, definition, acceptedContext, name }: Readonly<{
        run: WorkflowRunSummaryV1 | null;
        definition: WorkflowDefinitionV1 | null;
        acceptedContext: WorkflowRunAcceptedContextV1 | null;
        /** What the person called it; the editor starts with that name. */
        name?: string;
    }>) => {
        if (run === null || definition === null || acceptedContext?.workspaceTarget == null) return false;
        if (accountLifetime === null || !accountLifetime.isCurrent() || !isCurrent()) return false;
        const seed = buildWorkflowSaveFromRunSeed({ run, definition, acceptedContext }, setupOnly ? { setupOnly } : undefined);
        const seedId = storeWorkflowReviewedRunSeed(name ? { ...seed, name } : seed, serverId ? accountLifetime : undefined);
        router.push({ pathname: '/workflows/new', params: { reviewedRunSeedId: seedId,
            ...(serverId ? { serverId } : {}) } } as never);
        return true;
    }, [accountLifetime, serverId, isCurrent, router, setupOnly]);
}

/** Opens the Run page's unsaved editor draft. */
export function useSaveRunAsWorkflow(params: RunWorkflowDraftScope) {
    return useOpenRunWorkflowDraft(params);
}

type ResultRunDetail = Pick<WorkflowRunGetResultV1, 'run' | 'authoredDefinition' | 'acceptedContext' | 'callerAccess'>;

/** Opens just the setup of the Run that returned this result. */
export function useSaveResultRunAsWorkflow(params: RunWorkflowDraftScope) {
    const { accountLifetime, isCurrent } = params;
    const openDraft = useOpenRunWorkflowDraft({ ...params, serverId: accountLifetime?.scope.serverId }, true);
    const canOpen = (result: Pick<ReturnedResultRow, 'serverId' | 'returned'>, detail: ResultRunDetail): boolean => {
        const { by } = result.returned;
        return by.kind === 'workflow_run' && by.id === detail.run.id
            && isTerminalWorkflowRunState(detail.run.state) && !detail.callerAccess.historyOnly
            && detail.acceptedContext.workspaceTarget != null && detail.acceptedContext.executionTarget != null
            && accountLifetime !== null && accountLifetime.scope.accountId === detail.run.ownerAccountId
            && accountLifetime.isCurrent() && isCurrent()
            && areServerProfileIdentifiersEquivalent(result.serverId, accountLifetime.scope.serverId);
    };
    const open = useEventCallback((result: Parameters<typeof canOpen>[0], detail: ResultRunDetail, name?: string) => {
        if (!canOpen(result, detail)) return false;
        return openDraft({ run: detail.run, definition: detail.authoredDefinition, acceptedContext: detail.acceptedContext, name });
    });
    return {
        readResultSetup: (result: Parameters<typeof canOpen>[0], detail: ResultRunDetail | null) =>
            detail !== null && canOpen(result, detail) ? { kind: 'workflow' as const, open: (name?: string) => open(result, detail, name) } : null,
    };
}
