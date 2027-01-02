import { POOL_WITHOUT_ACCOUNT } from '@happier-dev/protocol/connect/connectedServiceAuthGroupMemberRuntimeStatePolicy';
import { sameQualifiedConnectedAccountGroupRef, type QualifiedConnectedAccountGroupRef } from '@happier-dev/protocol/connect/qualifiedConnectedAccountProjectionsV4';
import { readExecutionRunEmptyPoolRef } from '@happier-dev/protocol/execution/runs/requestedConfiguration';
import type { WorkflowProgressEnvelopeV1, WorkflowRunSummaryV1 } from '@happier-dev/protocol/workflows/workflowProgressV1';

import { useQualifiedConnectedAccountTargetPresentations } from '@/hooks/server/connectedServices/useQualifiedConnectedAccountTargetPresentations';
import { useServerCredentialAccountScopeBinding } from '@/sync/domains/scope/useServerCredentialAccountScopes';

const noTargets: [] = [];

export function useExecutionRunEmptyPoolName(
    run: Parameters<typeof readExecutionRunEmptyPoolRef>[0],
    serverId: string | null | undefined,
    allowProfileFetch: boolean,
): string | undefined {
    return useOwnEmptyPoolName(readExecutionRunEmptyPoolRef(run), run?.startedByAccountId, serverId, allowProfileFetch);
}

function useOwnEmptyPoolName(
    pool: QualifiedConnectedAccountGroupRef | undefined,
    ownerAccountId: string | null | undefined,
    serverId: string | null | undefined,
    allowProfileFetch: boolean,
): string | undefined {
    const { binding } = useServerCredentialAccountScopeBinding(pool ? serverId : null);
    const ownBinding = binding?.accountId === ownerAccountId ? binding : null;
    const { groups } = useQualifiedConnectedAccountTargetPresentations({
        binding: ownBinding, targets: noTargets, readAccounts: Boolean(pool && ownBinding), allowProfileFetch,
    });
    if (!pool) return undefined;
    return groups.find(group => sameQualifiedConnectedAccountGroupRef(group.ref, pool))?.displayName ?? undefined;
}

/** The same for the Run of a Workflow step, whose starter is the Workflow Run's owner. */
export function useWorkflowStepEmptyPoolName(
    run: Pick<WorkflowRunSummaryV1, 'ownerAccountId'> | null,
    progress: WorkflowProgressEnvelopeV1 | null | undefined,
    serverId: string | null | undefined,
): string | undefined {
    const details = progress?.reason?.details;
    const pool = progress?.reason?.code === POOL_WITHOUT_ACCOUNT && details && 'code' in details && details.code === POOL_WITHOUT_ACCOUNT
        ? details.poolRef : readExecutionRunEmptyPoolRef(run && progress?.execution?.kind === 'detached_run' ? {
            startedByAccountId: run.ownerAccountId, resolvedSelection: progress.execution.runtimeSelection, error: progress.reason,
        } : undefined);
    return useOwnEmptyPoolName(pool, run?.ownerAccountId, serverId, true);
}
