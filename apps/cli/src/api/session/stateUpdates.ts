import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { SessionRuntimeScheduledWake } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { backoff } from '@/utils/time';
import { emitSocketWithAck } from '@/session/transport/shared/socketAck';
import { SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT, SessionRuntimeActivitySnapshotAckSchema, SessionRuntimeActivitySnapshotRequestSchema, type SessionRuntimeActivitySnapshotAck, type SessionRuntimeActivitySnapshotRequest } from '@happier-dev/protocol/sessions/runtime/activity/transport';
import { SessionMetadataTuplePatchSuccessV1Schema, SessionMetadataVersionConflictV1Schema, type SessionMetadataOwnerPatchV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import type { PatchSessionMetadataEnvelopeTupleResult } from '@/session/transport/http/sessionsHttp';

const sessionRuntimeActivitySnapshotAnswer = answerReader(SessionRuntimeActivitySnapshotAckSchema);
const sessionMetadataTuplePatchSuccessAnswer = answerReader(SessionMetadataTuplePatchSuccessV1Schema);
const sessionMetadataVersionConflictAnswer = answerReader(SessionMetadataVersionConflictV1Schema);

type AckableSocket = {
    emitWithAck(event: string, ...args: unknown[]): Promise<unknown>;
    connected?: boolean;
    timeout?: (ms: number) => AckableSocket;
};

type SessionStateUpdateError = Error & {
    code: string;
    retryable: boolean;
};

export class SessionRuntimeActivitySnapshotRejectedError extends Error {
    readonly code = 'runtime_activity_update_failed';
    readonly retryable = false;

    constructor(readonly reason: Extract<SessionRuntimeActivitySnapshotAck, { status: 'rejected' }>['reason']) {
        super(`runtime activity update failed: ${reason}`);
        this.name = 'SessionRuntimeActivitySnapshotRejectedError';
    }
}

function createSessionStateUpdateError(message: string, code: string, retryable: boolean): SessionStateUpdateError {
    const error = new Error(message) as SessionStateUpdateError;
    error.code = code;
    error.retryable = retryable;
    return error;
}

/**
 * Commits one layout-1 owner tuple over a restricted Session socket. A
 * restricted Session process holds this Session's key but not its owner's
 * Account credentials, so it reaches the tuple owner through the socket bound
 * to its Session instead of the Account-authenticated HTTP route. The answers
 * mirror that route's tuple results; refusals become coded, non-retryable errors.
 */
export async function commitSessionMetadataTupleOnSocketWithAck(opts: {
    socket: AckableSocket;
    signal?: AbortSignal;
    sessionId: string;
    patch: SessionMetadataOwnerPatchV1;
}): Promise<PatchSessionMetadataEnvelopeTupleResult> {
    const answer = await emitSocketWithAck<unknown>({
        socket: opts.socket,
        event: 'update-state',
        timeoutMs: null,
        signal: opts.signal,
        payload: { sid: opts.sessionId, patch: opts.patch },
    });
    const committed = sessionMetadataTuplePatchSuccessAnswer.safeParse(answer);
    if (committed.success) {
        return {
            success: true,
            metadataLayoutVersion: committed.data.metadataLayoutVersion,
            sharedMetadata: { version: committed.data.sharedMetadata.version },
            ...(committed.data.agentState ? { agentState: { version: committed.data.agentState.version } } : {}),
        };
    }
    const conflict = sessionMetadataVersionConflictAnswer.safeParse(answer);
    if (conflict.success) {
        return {
            success: false,
            error: 'session_metadata_version_conflict',
            metadataLayoutVersion: conflict.data.metadataLayoutVersion,
            sharedMetadata: { version: conflict.data.sharedMetadata.version },
            ...(conflict.data.agentState ? { agentState: { version: conflict.data.agentState.version } } : {}),
        };
    }
    const refusal = typeof answer === 'object' && answer !== null && !Array.isArray(answer)
        ? answer as Readonly<Record<string, unknown>> : null;
    if (refusal?.code === 'metadata_privacy_upgrade_required') {
        throw createSessionStateUpdateError('Session metadata requires a privacy-compatible server',
            'metadata_privacy_upgrade_required', false);
    }
    if (refusal?.error === 'session-not-found') {
        throw createSessionStateUpdateError('Session not found', 'session_not_found', false);
    }
    if (refusal?.error === 'forbidden') {
        throw createSessionStateUpdateError('Session metadata tuple refused for this Session runtime', 'forbidden', false);
    }
    throw createSessionStateUpdateError('Session metadata tuple update failed', 'session_metadata_update_failed', false);
}

export async function updateSessionRuntimeActivityProjectionWithAck(opts: {
    socket: AckableSocket;
    signal?: AbortSignal;
    sessionId: string;
    mutationId: string;
    state: 'active' | 'idle' | 'unknown';
    runtimeActivityActiveCount: number;
    runtimeActivityScheduledWake?: SessionRuntimeScheduledWake;
    readRetainedContext?: () => SessionRuntimeActivitySnapshotRequest['retainedContext'];
}): Promise<Readonly<{
    disposition: 'applied' | 'unchanged';
    projection: Readonly<{
    runtimeActivityState: 'active' | 'idle' | 'unknown';
    runtimeActivityActiveCount: number;
    runtimeActivityScheduledWake?: SessionRuntimeScheduledWake;
    runtimeActivityObservedAt: number | null;
    runtimeActivityRevision: number;
    }>;
}>> {
    return await backoff(async () => {
        const retainedContext = opts.readRetainedContext?.();
        const request = SessionRuntimeActivitySnapshotRequestSchema.parse({
            sessionId: opts.sessionId,
            mutationId: opts.mutationId,
            ...(retainedContext ? { retainedContext } : {}),
            snapshot: {
                state: opts.state,
                activeCount: opts.runtimeActivityActiveCount,
                ...(opts.runtimeActivityScheduledWake ? { scheduledWake: opts.runtimeActivityScheduledWake } : {}),
            },
        });
        const rawAnswer = await emitSocketWithAck<unknown>({
            socket: opts.socket,
            event: SESSION_RUNTIME_ACTIVITY_SNAPSHOT_EVENT,
            timeoutMs: null,
            signal: opts.signal,
            payload: request,
        });
        const parsedAnswer =
            sessionRuntimeActivitySnapshotAnswer.safeParse(rawAnswer);
        if (!parsedAnswer.success) {
            throw createSessionStateUpdateError(
                'runtime activity update failed: invalid acknowledgement',
                'runtime_activity_update_failed',
                true,
            );
        }
        const answer = parsedAnswer.data;

        if (answer.status === 'rejected' && (
            answer.reason === 'invalid_request'
            || (answer.sessionId === opts.sessionId && answer.mutationId === opts.mutationId)
        )) {
            throw new SessionRuntimeActivitySnapshotRejectedError(answer.reason);
        }

        if (
            (answer.status === 'applied' || answer.status === 'unchanged')
            && answer.sessionId === opts.sessionId
            && answer.mutationId === opts.mutationId
        ) {
            return {
                disposition: answer.status,
                projection: {
                    runtimeActivityState: answer.projection.state,
                    runtimeActivityActiveCount: answer.projection.activeCount,
                    ...(answer.projection.scheduledWake ? { runtimeActivityScheduledWake: answer.projection.scheduledWake } : {}),
                    runtimeActivityObservedAt: answer.projection.observedAt,
                    runtimeActivityRevision: answer.projection.revision,
                },
            };
        }

        throw createSessionStateUpdateError(
            `runtime activity update failed: ${
                'reason' in answer ? answer.reason : answer.status
            }`,
            'runtime_activity_update_failed',
            true,
        );
    });
}
