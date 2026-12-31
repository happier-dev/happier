import { createActionExecuteFailureError, parseActionExecuteFailure, projectActionFailureCauseV1, readActionErrorCodeV1 } from '@happier-dev/protocol/actions/actionExecutionResult';
import { SessionStateFieldApprovalConflict } from '@happier-dev/agents/session/state/metadataWriters';
import type { MetadataUpdatePort } from '@happier-dev/agents';
import type { SessionMetadata } from '@happier-dev/protocol/sessions/control/contract';
import { readSessionMetadataMutationFailureCodeV1 } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { HappyError } from '@/utils/errors/errors';
import type { Metadata } from '@happier-dev/session-core/state';

function isForbiddenMetadataUpdateError(error: unknown): boolean {
    const record = error && typeof error === 'object'
        ? error as Record<string, unknown>
        : null;
    const code = typeof record?.code === 'string' ? record.code : '';
    if (code === 'forbidden' || code === 'not_authenticated' || code === 'unauthorized') {
        return true;
    }
    if (record?.status === 403 || record?.statusCode === 403) {
        return true;
    }
    const message = error instanceof Error ? error.message.toLowerCase() : '';
    return message.includes('forbidden')
        || message.includes('not authenticated')
        || message.includes('unauthorized')
        || message.includes('403');
}

export function createUiSessionStateMetadataUpdatePort(params: Readonly<{
    updateSessionMetadataWithRetry: (
        sessionId: string,
        updater: (metadata: Metadata, metadataRevision?: number) => Metadata,
    ) => Promise<unknown>;
}>): MetadataUpdatePort {
    return {
        update: async (sessionId, updater) => {
            try {
                const result = await params.updateSessionMetadataWithRetry(
                    sessionId,
                    (metadata, metadataRevision) => updater(metadata as SessionMetadata, metadataRevision) as Metadata,
                );
                const version = typeof (result as { version?: unknown } | null)?.version === 'number'
                    ? (result as { version: number }).version
                    : 0;
                return { ok: true, version };
            } catch (error) {
                if (parseActionExecuteFailure(error)) throw error;
                if (error instanceof SessionStateFieldApprovalConflict) {
                    return { ok: false, reason: error.code, effectAttempted: false };
                }
                const code = (error instanceof HappyError ? readActionErrorCodeV1(error) : null)
                    ?? readSessionMetadataMutationFailureCodeV1(error);
                if (code === 'metadata_tuple_conflict') return { ok: false, reason: 'conflict' };
                if (code === 'unsupported' || code === 'conflict' || code === 'forbidden' || code === 'unknown_error') {
                    return { ok: false, reason: code };
                }
                if (code === 'session_metadata_update_failed') {
                    return { ok: false, reason: isForbiddenMetadataUpdateError(error) ? 'forbidden' : 'unknown_error' };
                }
                throw createActionExecuteFailureError({
                    ok: false, errorCode: code, error: code,
                    failureCause: { ...projectActionFailureCauseV1(error, 'session.metadata_update'), errorCode: code },
                });
            }
        },
    };
}
