import { SESSION_OPEN_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { isActionApprovalDeclinedErrorCode } from '@happier-dev/protocol/actions/actionExecutionResult';

import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { resolveResumeFailurePresentation } from '@/sync/domains/session/resume/resolveResumeFailurePresentation';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';
import { t } from '@/text';
import { alertActionFailure } from '@/utils/errors/alertActionFailure';
import { fireAndForget } from '@/utils/system/fireAndForget';
import { createFrontDoorActionExecute } from './frontDoorRuntimeActionExecutor';

type Target = Readonly<{ sessionId: string; serverId: string; accountId: string }>;

/**
 * Resumes the Session whose kept answer waits for it, the way its Resume button does. Nobody waits for it: the answer
 * is kept whatever comes of this, and a start that fails says why and offers to try again, which asks anew whether it may.
 */
export function startSessionForKeptAnswer(target: Target, tryAgain: () => Promise<void>): void {
    const { sessionId, serverId } = target;
    const session = selectHomeQualifiedSession(storage.getState(), sessionId, serverId, getActiveServerSnapshot().serverId);
    // Another answer of the same Session, or its Resume, is already starting it.
    if (session?.resumingAt != null) return;
    if (session) storage.getState().markSessionResuming(sessionId);
    fireAndForget(resume(target, tryAgain).then(opened => {
        if (!session) return;
        if (opened) storage.getState().armSessionResumingFallback(sessionId);
        else storage.getState().clearSessionResuming(sessionId);
    }), { tag: 'startSessionForKeptAnswer' });
}

async function resume(target: Target, tryAgain: () => Promise<void>): Promise<boolean> {
    const { sessionId, serverId, accountId } = target;
    let failure: Readonly<{ errorCode: string; error?: string; details?: unknown }> & Pick<Parameters<typeof alertActionFailure>[0], 'failureCause' | 'requestId'>;
    try {
        const result = await createFrontDoorActionExecute()(SESSION_OPEN_ACTION_ID_V1, { sessionId, serverId, intent: 'resume' },
            { surface: 'ui', authority: 'present_user', defaultSessionId: sessionId, serverId, expectedAccountId: accountId });
        if (result.ok) return typeof result.result === 'object' && result.result !== null
            && 'status' in result.result && result.result.status === 'opened';
        if (isActionApprovalDeclinedErrorCode(result.errorCode)) return false;
        failure = result;
    } catch {
        failure = { errorCode: 'resume_failed' };
    }
    const title = t('session.resumeFailed');
    const presentation = resolveResumeFailurePresentation({ errorCode: failure.errorCode, errorMessage: failure.error,
        details: failure.details, failureCause: failure.failureCause }, title);
    alertActionFailure({ title, reason: 'message' in presentation && presentation.message !== title ? presentation.message : null,
        code: failure.errorCode, failureCause: failure.failureCause, requestId: failure.requestId,
        recovery: { label: t('common.retry'), onPress: () => fireAndForget(tryAgain(), { tag: 'startSessionForKeptAnswer' }) } });
    return false;
}
