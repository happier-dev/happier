import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { buildSessionOrganizationSnapshotQuery, fetchSessionOrganizationSnapshot } from '@/sync/api/session/sessionOrganizationApi';
import { isHomeCredentialCurrent, readHomeAccountReadRevision } from '@/sync/runtime/orchestration/homeAccountChange';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { getActiveServerSnapshot, resolveServerProfileScopeIdForIdentifier } from '@/sync/domains/server/serverProfiles';
import { getStorage } from '@/sync/domains/state/storageStore';
import type { UiSessionOrganizationSnapshot } from '@/sync/domains/session/organization';
import type { SessionOrganizationSnapshotRequest } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS } from '@happier-dev/protocol/sessions/organization/constants';
import { openSessionOrganizationSnapshotDisplayEnvelopes } from './sessionOrganizationDisplayEnvelope';
import { createScopedResolutionSingleFlight } from '@/sync/runtime/orchestration/serverScopedRpc/scopedResolutionSingleFlight';

type SharedSnapshotRead = Readonly<{ snapshot: UiSessionOrganizationSnapshot; received: boolean }>;
/** Concurrent readers of one Account request (Sync's list, reminder inventory) share one settled read. */
const snapshotReads = createScopedResolutionSingleFlight<SharedSnapshotRead>();

export async function fetchAndApplySessionOrganizationSnapshot(params: Readonly<{
    credentials: AuthCredentials;
    serverId: string;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request?: Partial<SessionOrganizationSnapshotRequest>;
    shouldContinue?: () => boolean;
    /** Runs only after a real response was admitted for the still-current Account. */
    onSnapshotReceived?: () => void;
}>): Promise<UiSessionOrganizationSnapshot | null> {
    const chunks = splitScopedAssignmentRequest(params.request);
    if (chunks) {
        // One batch write can name more Sessions than one scoped snapshot admits; each chunk applies its own rows.
        let last: UiSessionOrganizationSnapshot | null = null;
        for (const request of chunks) {
            last = await fetchAndApplySessionOrganizationSnapshot({ ...params, request });
            if (!last) return null;
        }
        return last;
    }
    // A Home wake advances the read revision, so demand after a change never joins an older read.
    const key = JSON.stringify([resolveServerProfileScopeIdForIdentifier(params.serverId),
        resolveAuthCredentialsScopeKey(params.credentials), readHomeAccountReadRevision(params.serverId), buildSessionOrganizationSnapshotQuery(params.request)]);
    if (params.shouldContinue && !params.shouldContinue()) return null;
    const { snapshot, received } = await snapshotReads.run(key, () => readSnapshot(params));
    if (params.shouldContinue && !params.shouldContinue()) return null;
    // Its version is that Account's, so a late answer would also block the next one.
    if (!isHomeCredentialCurrent(params.serverId, params.credentials)) return null;
    // Older route compatibility may return a synthetic empty body. It proves neither
    // membership nor absence, and must not clear retained values or seed known-null entries.
    if (received) {
        // Each still-current caller applies; an equal snapshot publishes nothing new.
        getStorage().getState().applySessionOrganizationSnapshot(params.serverId, snapshot, params.request);
        params.onSnapshotReceived?.();
    }
    return snapshot;
}

/** Chunks of one scoped request over the protocol's id cap; definitions are read with the first chunk only. */
function splitScopedAssignmentRequest(
    request: Partial<SessionOrganizationSnapshotRequest> | undefined,
): Partial<SessionOrganizationSnapshotRequest>[] | null {
    const sessionIds = request?.assignmentSessionIds ?? [];
    if (sessionIds.length <= SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) return null;
    const chunks: Partial<SessionOrganizationSnapshotRequest>[] = [];
    for (let index = 0; index < sessionIds.length; index += SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) {
        const assignmentSessionIds = sessionIds.slice(index, index + SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS);
        chunks.push(index === 0 ? { ...request, assignmentSessionIds } : {
            ...request, assignmentSessionIds, includeFolders: false, includeTags: false, includeLabels: false,
            folderIds: [], tagIds: [], orderScopes: [],
        });
    }
    return chunks;
}

export async function ensureSessionOrganizationReminderInventory(
    params: Parameters<typeof fetchAndApplySessionOrganizationSnapshot>[0],
): Promise<void> {
    const scopeId = resolveServerProfileScopeIdForIdentifier(params.serverId);
    const activeScopeId = resolveServerProfileScopeIdForIdentifier(getActiveServerSnapshot().serverId);
    // The active Home's catch-up keeps admitted reminder times current. Other Homes
    // use the clock's reconnect and foreground refreshes to recover their inventory.
    if (scopeId && scopeId === activeScopeId && isHomeCredentialCurrent(params.serverId, params.credentials)
        && getStorage().getState().sessionOrganizationReminderInventoryCompleteByServerId[params.serverId] === true) return;
    await fetchAndApplySessionOrganizationSnapshot(params);
}

async function readSnapshot(params: Parameters<typeof fetchAndApplySessionOrganizationSnapshot>[0]): Promise<SharedSnapshotRead> {
    let snapshotReceived = false;
    const response = await fetchSessionOrganizationSnapshot({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        request: params.request,
        onSnapshotReceived: () => { snapshotReceived = true; },
    });
    const snapshot = await openSessionOrganizationSnapshotDisplayEnvelopes({
        credentials: params.credentials,
        serverId: params.serverId,
        serverUrl: params.serverUrl,
        request: params.requestAtEndpoint,
        snapshot: response.snapshot,
    });
    return { snapshot, received: snapshotReceived };
}
