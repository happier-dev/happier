import { SetSessionFolderAssignmentResponseSchema } from '@happier-dev/protocol/sessions/organization/mutations';
import type { SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';

import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization/keys';

import { sessionOrganizationStoreFor } from './sessionOrganizationAccountStore';
import { writeSessionOrganizationBatch, type SessionOrganizationBatchTransport } from './sessionOrganizationBatch';

/** One folder batch for the named Sessions of one Home, each with its own optimistic row. */
export async function setSessionFolderAssignments(params: SessionOrganizationBatchTransport & Readonly<{
    sessionIds: readonly string[];
    folderId: string | null;
}>): Promise<SessionOrganizationBatchResponseV1> {
    return await writeSessionOrganizationBatch({
        ...params,
        op: { kind: 'folder', request: { folderId: params.folderId } },
        writeOptimistic: (sessionId) => sessionOrganizationStoreFor(params)
            .setSessionOrganizationFolderAssignmentOptimistic(params.serverId, sessionId, params.folderId),
        confirm: (recordId, entry) => sessionOrganizationStoreFor(params).confirmSessionOrganizationOptimistic(
            recordId,
            'sessionOrganizationFolderAssignmentsBySessionKey',
            buildSessionOrganizationSessionKey(params.serverId, entry.sessionId),
            SetSessionFolderAssignmentResponseSchema.parse(entry.result),
        ),
    });
}
