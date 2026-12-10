import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';

/**
 * Where a draft stands in the launch it handed to the Action-operation owner: still starting, or
 * failed to start. The operation answers it; a retained local attempt id alone is not evidence that
 * anything is running.
 */
export type NewSessionDraftLaunchState = 'launching' | 'failed';

function isNewSessionDraftLaunchOperation(params: Readonly<{
    accountId: string;
    launchUserAttemptId: string | null | undefined;
    operation: ActionOperationSnapshotV1 | null;
}>): params is typeof params & Readonly<{ operation: ActionOperationSnapshotV1 }> {
    const { launchUserAttemptId, operation } = params;
    return Boolean(
        launchUserAttemptId
        && operation
        && operation.requestId === launchUserAttemptId
        && operation.scope.accountId === params.accountId
        && operation.actionId === 'session.spawn_new'
    );
}

export function isNewSessionDraftLaunchOperationInCustody(params: Readonly<{
    accountId: string;
    launchUserAttemptId: string | null | undefined;
    operation: ActionOperationSnapshotV1 | null;
}>): boolean {
    if (!isNewSessionDraftLaunchOperation(params)) return false;
    const { state } = params.operation;
    return state === 'accepted' || state === 'running' || state === 'succeeded';
}

export function resolveNewSessionDraftLaunchState(params: Readonly<{
    accountId: string;
    launchUserAttemptId?: string;
    operations: readonly ActionOperationProjection[];
}>): NewSessionDraftLaunchState | null {
    if (!params.launchUserAttemptId) return null;
    let failed = false;
    for (const { snapshot } of params.operations) {
        if (!isNewSessionDraftLaunchOperation({
            accountId: params.accountId,
            launchUserAttemptId: params.launchUserAttemptId,
            operation: snapshot,
        })) continue;
        if (snapshot.state === 'accepted' || snapshot.state === 'running') return 'launching';
        if (snapshot.state === 'failed') failed = true;
    }
    return failed ? 'failed' : null;
}

export function isNewSessionDraftLaunchInCustody(params: Readonly<{
    accountId: string;
    launchUserAttemptId?: string;
    operations: readonly ActionOperationProjection[];
}>): boolean {
    if (!params.launchUserAttemptId) return false;
    return params.operations.some(({ snapshot }) => isNewSessionDraftLaunchOperationInCustody({
        accountId: params.accountId,
        launchUserAttemptId: params.launchUserAttemptId,
        operation: snapshot,
    }));
}
