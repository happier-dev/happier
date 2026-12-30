import type { ActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import { INTERNAL_TASK_TRANSITION_ACTION_ID_V1 } from '@happier-dev/protocol/actions/internalTaskActionIdsV1';
import { InternalTaskTransitionOutputSchema } from '@happier-dev/protocol/actions/internalTaskActions';
import type { SessionAccessGrantsListResponseV1 } from '@happier-dev/protocol/sessions/access/sessionAccessOperationsV1';
import type { TaskResourceAddressV1 } from '@happier-dev/protocol/todos/taskResourceAddressV1';
import type { TodoClaimAttemptBindingV1 } from '@happier-dev/protocol/todos/todoSessionLinkV1';

import { createSessionAccessClient, SessionAccessApiError, type SessionAccessRequestOptions } from '@/sync/api/session/sessionAccessApi';
import type { SessionAddress } from '@/sync/domains/session/sessionAddress';
import { createFrontDoorActionExecute } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';

type ReleaseOutput = ReturnType<typeof InternalTaskTransitionOutputSchema.parse>;
type AppliedRelease = Extract<ReleaseOutput, { status: 'applied' }>;
type DeclinedRelease = Exclude<ReleaseOutput, AppliedRelease>;
type RemainingSessionAccess =
    | { kind: 'listed'; roster: SessionAccessGrantsListResponseV1 }
    | { kind: 'unavailable'; reason: string; error: unknown };

export type LeaveVisibleTaskSessionResult =
    | { kind: 'released'; release: AppliedRelease; session: SessionAddress; access: RemainingSessionAccess }
    | { kind: DeclinedRelease['status']; release: DeclinedRelease }
    | { kind: 'actionFailed'; failure: ActionExecuteFailure };

export async function leaveVisibleTaskSession(input: Readonly<{
    taskRef: TaskResourceAddressV1 & Pick<SessionAccessRequestOptions, 'scope'>;
    version: number;
    attemptBinding: TodoClaimAttemptBindingV1;
}> & Pick<SessionAccessRequestOptions, 'availability' | 'isCurrent'>): Promise<LeaveVisibleTaskSessionResult> {
    const { taskRef, attemptBinding, availability, isCurrent } = input;
    const { scope, ownerAccountId, taskId } = taskRef;
    const session = { serverId: scope.serverId, sessionId: attemptBinding.sessionId };
    const execute = createFrontDoorActionExecute();
    const result = await execute(INTERNAL_TASK_TRANSITION_ACTION_ID_V1, {
        scope, ownerAccountId, taskId, expectedVersion: input.version, state: 'unstarted',
        claim: { kind: 'release', attemptBinding },
    }, {
        surface: 'ui', authority: 'present_user', serverId: scope.serverId, expectedAccountId: scope.accountId,
    });
    if (!result.ok) return { kind: 'actionFailed', failure: result };
    const parsed = InternalTaskTransitionOutputSchema.safeParse(result.result);
    if (!parsed.success) {
        return { kind: 'actionFailed', failure: { ok: false, errorCode: 'invalid_action_output', error: 'invalid_action_output' } };
    }
    const release = parsed.data;
    if (release.status !== 'applied') return { kind: release.status, release };

    // The Session's grants outlive the Task claim. The roster read may fail after release has committed.
    try {
        const roster = await createSessionAccessClient({ scope, sessionId: session.sessionId, availability, isCurrent }).list();
        return { kind: 'released', release, session, access: { kind: 'listed', roster } };
    } catch (error) {
        const reason = error instanceof SessionAccessApiError ? error.code : 'session_access_request_failed';
        return { kind: 'released', release, session, access: { kind: 'unavailable', reason, error } };
    }
}
