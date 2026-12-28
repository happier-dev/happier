import type { ActionOperationProjection } from '@/sync/domains/actionOperations/actionOperationSelectors';
import type { ActionOperationSnapshotV1 } from '@happier-dev/protocol/actions/operations/v1';
import { readActionOperationSessionSpawnNewInitialInput } from '@/components/inbox/actionOperations/actionOperationPresentation';
import type { ServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { readSpawnAttemptCustodyState } from '@/sync/domains/session/spawn/custodyPersistence';
import { buildManualSessionCreationKey } from '@/sync/domains/session/spawn/manualSessionSpawnOperation';
import type { NewSessionDraftProjection } from '@/sync/ops/sessionDrafts/sessionDraftRepository';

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
        && operation.scope.accountId === params.accountId
        && operation.actionId === 'session.spawn_new'
        // A start sent straight to the Machine is named by its creation key, not by the click.
        && (operation.requestId === launchUserAttemptId
            || operation.requestId === buildManualSessionCreationKey(launchUserAttemptId))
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
    for (const { snapshot, isUnavailableProjection } of params.operations) {
        if (isUnavailableProjection || !isNewSessionDraftLaunchOperation({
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
    return params.operations.some(({ snapshot, isUnavailableProjection }) =>
        !isUnavailableProjection && isNewSessionDraftLaunchOperationInCustody({
            accountId: params.accountId,
            launchUserAttemptId: params.launchUserAttemptId,
            operation: snapshot,
        }));
}

/** The launches of this Home and Account whose Session exists, as one comparable value. */
export function readCreatedLaunchAttemptIds(scope: ServerAccountScope): string {
    const custody = readSpawnAttemptCustodyState(scope);
    return custody.status === 'valid' ? Object.values(custody.attempts)
        .filter(attempt => attempt.createdSessionId !== null).map(attempt => attempt.userAttemptId).sort().join('\n') : '';
}

/**
 * The message this draft holds is already shown in the Session its launch created. It is a draft again
 * when the start is refused, when nothing current says that the start goes on, or once the person changes it.
 */
export function isNewSessionDraftShownInCreatedSession(params: Readonly<{
    draft: Pick<NewSessionDraftProjection, 'readView' | 'localSupplement'>;
    accountId: string;
    createdLaunchAttemptIds: string;
    operations: readonly ActionOperationProjection[];
}>): boolean {
    const { launchUserAttemptId, launchCurrentnessCapture } = params.draft.localSupplement;
    if (!launchUserAttemptId || !params.createdLaunchAttemptIds.split('\n').includes(launchUserAttemptId)) return false;
    const composer = params.draft.readView?.composer;
    const sent = launchCurrentnessCapture?.currentness.mutationIds;
    if (!composer || !sent || (['text', 'mentions', 'attachments'] as const).some(
        field => composer[field].mutationId !== sent[`composer.${field}`])) return false;
    return params.operations.some(({ snapshot, isUnavailableProjection }) => {
        if (isUnavailableProjection || snapshot.observation || !isNewSessionDraftLaunchOperation({
            accountId: params.accountId, launchUserAttemptId, operation: snapshot })) return false;
        if (snapshot.state === 'accepted' || snapshot.state === 'running') return true;
        // A settled start keeps the message only when it says so; a list row without its result does not.
        const firstTurn = readActionOperationSessionSpawnNewInitialInput(snapshot);
        return firstTurn?.status === 'accepted' || firstTurn?.status === 'alreadyAccepted';
    });
}
