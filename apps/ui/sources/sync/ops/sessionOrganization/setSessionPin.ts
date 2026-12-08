import { SetSessionPinResponseSchema, type SetSessionPinRequest } from '@happier-dev/protocol/sessions/organization/mutations';
import type { SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';

import { buildSessionOrganizationSessionKey } from '@/sync/domains/session/organization';
import { sessionOrganizationStoreFor } from './sessionOrganizationAccountStore';
import { writeSessionOrganizationBatch, type SessionOrganizationBatchTransport } from './sessionOrganizationBatch';

/** One pin batch for the named Sessions of one Home, each with its own optimistic row. */
export async function setSessionPins(params: SessionOrganizationBatchTransport & Readonly<{
    sessionIds: readonly string[];
    pinned: boolean;
    surface?: SetSessionPinRequest['surface'];
    sortKey?: string | null;
}>): Promise<SessionOrganizationBatchResponseV1> {
    return await writeSessionOrganizationBatch({
        ...params,
        op: { kind: 'pin', request: { pinned: params.pinned, surface: params.surface, sortKey: params.sortKey } },
        writeOptimistic: (sessionId) => {
            const store = sessionOrganizationStoreFor(params);
            const previous = store.sessionOrganizationPinsBySessionKey[buildSessionOrganizationSessionKey(params.serverId, sessionId)];
            const listPinned = params.surface !== 'rail' ? params.pinned : previous?.listPinned === true;
            const railPinned = params.surface === 'rail' ? params.pinned : previous?.railPinned === true;
            return store.setSessionPinOptimistic(params.serverId, sessionId, listPinned || railPinned ? {
                sessionId,
                sortKey: params.sortKey === undefined ? previous?.sortKey ?? null : params.sortKey,
                pinnedAt: previous?.pinnedAt ?? Date.now(),
                listPinned,
                railPinned,
            } : null);
        },
        // Same rule as every other organization write: confirm this response's own key instead
        // of republishing it over a newer pin change that is still in flight.
        confirm: (recordId, entry) => sessionOrganizationStoreFor(params).confirmSessionOrganizationOptimistic(
            recordId,
            'sessionOrganizationPinsBySessionKey',
            buildSessionOrganizationSessionKey(params.serverId, entry.sessionId),
            SetSessionPinResponseSchema.parse(entry.result).pin,
        ),
    });
}
