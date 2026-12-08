import type { MutateSessionTagAssignmentsRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import { SetSessionTagAssignmentsResponseSchema } from '@happier-dev/protocol/sessions/organization/mutations';
import type { SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';

import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { sessionOrganizationStoreFor } from './sessionOrganizationAccountStore';
import { writeSessionOrganizationBatch, type SessionOrganizationBatchTransport } from './sessionOrganizationBatch';

/** One tag batch: the same replacement or delta applies to every named Session of one Home. */
export async function setSessionTagAssignments(params: SessionOrganizationBatchTransport & Readonly<{
    sessionIds: readonly string[];
} & (Readonly<{ tagIds: readonly string[] }> | Readonly<{ addTagIds: readonly string[]; removeTagIds: readonly string[] }>)>): Promise<SessionOrganizationBatchResponseV1> {
    const request: MutateSessionTagAssignmentsRequest = 'tagIds' in params ? { tagIds: [...params.tagIds] }
        : { addTagIds: [...params.addTagIds], removeTagIds: [...params.removeTagIds] };
    return await writeSessionOrganizationBatch({
        ...params,
        op: { kind: 'tags', request },
        writeOptimistic: (sessionId) => {
            const store = sessionOrganizationStoreFor(params);
            const current = store.sessionOrganizationTagAssignmentsBySessionKey[
                buildSessionOrganizationSessionKey(params.serverId, sessionId)]?.tagIds ?? [];
            const optimisticIds = 'tagIds' in request ? request.tagIds
                : [...new Set([...current.filter(id => !request.removeTagIds.includes(id)), ...request.addTagIds])];
            return store.setSessionTagAssignmentsOptimistic(params.serverId, sessionId, optimisticIds);
        },
        // Same rule as the pin and reminder writes: confirm this response's own key instead of
        // republishing it over a newer tag change that is still in flight for this Session.
        confirm: (recordId, entry) => {
            const response = SetSessionTagAssignmentsResponseSchema.parse(entry.result);
            sessionOrganizationStoreFor(params).confirmSessionOrganizationOptimistic(
                recordId,
                'sessionOrganizationTagAssignmentsBySessionKey',
                buildSessionOrganizationSessionKey(params.serverId, entry.sessionId),
                { sessionId: response.sessionId, tagIds: [...response.tagIds] },
            );
        },
    });
}
