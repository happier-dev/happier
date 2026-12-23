import type {
    ExternalSessionOperationSharedPresentationV1,
} from '@happier-dev/protocol/sessions/external/operationV1';

import { isForkContinuationOf } from '@/sync/domains/sessionFork/sessionForkStrategy';
import { useStorage } from '@/sync/domains/state/storageStore';

/**
 * Whether a finished import was carried on in a new Session. "Continue in a new session" imports the transcript
 * first, so its receipt names what the person did. Read from the Home's Session list only while such a receipt shows.
 */
export function useExternalSessionImportContinued(
    sessionId: string,
    operation: Pick<ExternalSessionOperationSharedPresentationV1, 'kind' | 'status'>,
): boolean {
    const finishedImport = operation.kind === 'materialize' && operation.status === 'completed';
    const serverId = useStorage(
        (state) => finishedImport ? state.sessions[sessionId]?.serverId ?? null : null,
        finishedImport ? { sessions: [sessionId] } : {},
    );
    return useStorage(
        (state) => serverId !== null && Object.values(state.sessionListRowsByServerId[serverId] ?? {})
            .some((row) => row.forkV1 !== undefined && isForkContinuationOf(row, sessionId)),
        serverId !== null ? { sessionListRowsByServerId: [serverId] } : {},
    );
}
