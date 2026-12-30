import { releaseCompletedServerRequest } from '@/sync/runtime/orchestration/serverScopedRpc/releaseCompletedServerRequest';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { resolveAuthCredentialsScopeKey } from '@/auth/storage/resolveAuthCredentialsScopeKey';
import { areServerProfileIdentifiersEquivalent } from '@/sync/domains/server/serverProfiles';
import { createServerAccountScope } from '@/sync/domains/scope/serverAccountScope';
import { storage } from '@/sync/domains/state/storage';
import { SESSION_LIST_DOCUMENT_ADMISSION } from '@/sync/domains/session/sessionDocumentAdmission';
import { readSessionListRowForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { resolveSessionLiveConsumption } from '@/sync/runtime/sessionLiveConsumption';
import { isSessionListRowVisible } from '@/sync/domains/session/sessionSurfaceVisibility';
import { captureSessionListRetirementFence, wasSessionRetiredSinceFence } from '@/sync/store/domains/sessions';
import {
    captureServerRequestAuthorityForServerAccountScope,
    type ServerAccountRequestAuthority,
} from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { parseToken } from '@/utils/auth/parseToken';
import { compareSessionMetadataRevisions } from './parsePlainSessionPayload';

type MetadataRevision = Readonly<{ metadataLayoutVersion?: number; metadataVersion?: number }>;
type MetadataHydrationDemand = Readonly<{
    sessionId: string;
    serverId: string;
    credentials: AuthCredentials;
    revision: MetadataRevision;
    sequence: number;
    isCurrent: () => boolean;
    activeRequest: Parameters<typeof captureServerRequestAuthorityForServerAccountScope>[0]['activeRequest'];
    hydrate: (authority: ServerAccountRequestAuthority, isCurrent: () => boolean,
        contentDemand: 'session' | 'list-projection', fresh: boolean) => Promise<unknown>;
}>;

type MetadataHydration = {
    latest: MetadataHydrationDemand;
    isCurrent: () => boolean;
    promise: Promise<void>;
};
const pendingHydrations = new Map<string, MetadataHydration>();

function compareRevisions(incoming: MetadataRevision, stored: MetadataRevision): number {
    return compareSessionMetadataRevisions({
        incomingLayoutVersion: incoming.metadataLayoutVersion, incomingMetadataVersion: incoming.metadataVersion,
        storedLayoutVersion: stored.metadataLayoutVersion, storedMetadataVersion: stored.metadataVersion,
    });
}

function readDemandedSession({ serverId, sessionId }: MetadataHydrationDemand) {
    const session = storage.getState().sessions[sessionId];
    if (!session || !areServerProfileIdentifiersEquivalent(session.serverId, serverId)) return null;
    return isSessionListRowVisible(sessionId, serverId)
        || resolveSessionLiveConsumption(sessionId, serverId).isFullContentConsumer
        ? session : null;
}

function isRequestedRevisionAhead(demand: MetadataHydrationDemand): boolean | undefined {
    if (demand.revision.metadataVersion === undefined) return undefined;
    const session = readDemandedSession(demand);
    if (session) return session.metadata == null ? undefined : compareRevisions(demand.revision, session) > 0;
    const { serverId, sessionId } = demand;
    const row = readSessionListRowForServerId(storage.getState().sessionListRowsByServerId, serverId, sessionId);
    const admission = row?.[SESSION_LIST_DOCUMENT_ADMISSION];
    if (admission?.openedMetadataVersion === undefined) return undefined;
    return compareRevisions(demand.revision, {
        metadataLayoutVersion: admission.metadataLayoutVersion, metadataVersion: admission.openedMetadataVersion,
    }) > 0;
}

/** One pending metadata hydration per Home, credential and Session, through the Session batch reader. */
export function hydrateSessionMetadataForHome(params: MetadataHydrationDemand): Promise<void> {
    const { serverId, sessionId, credentials } = params;
    if (!params.isCurrent() || (!readDemandedSession(params) && !isSessionListRowVisible(sessionId, serverId))) {
        return Promise.resolve();
    }
    const key = JSON.stringify([serverId, resolveAuthCredentialsScopeKey(credentials), sessionId]);
    const existing = pendingHydrations.get(key);
    if (existing?.isCurrent()) {
        const before = existing.latest;
        const newer = params.revision.metadataVersion !== undefined && before.revision.metadataVersion !== undefined
            ? compareRevisions(params.revision, before.revision) > 0
            : params.sequence > before.sequence;
        if (newer) existing.latest = params;
        return existing.promise;
    }
    const scope = createServerAccountScope(serverId, parseToken(credentials.token));
    if (!scope) return Promise.resolve();
    const retirement = captureSessionListRetirementFence();
    const entry: MetadataHydration = {
        latest: params,
        isCurrent: () => entry.latest.isCurrent() && !wasSessionRetiredSinceFence(retirement, serverId, sessionId),
        promise: Promise.resolve().then(async () => {
            try {
                for (let fresh = false; entry.isCurrent(); fresh = true) {
                    const demand = entry.latest;
                    const currentDemand = () => demand.isCurrent() && entry.isCurrent()
                        && (readDemandedSession(demand) !== null || isSessionListRowVisible(sessionId, serverId));
                    if (!currentDemand()) return;
                    try {
                        const authority = await captureServerRequestAuthorityForServerAccountScope({ scope, activeRequest: demand.activeRequest });
                        try {
                            if (currentDemand()) await demand.hydrate(authority, currentDemand,
                                readDemandedSession(demand) ? 'session' : 'list-projection', fresh);
                        } finally { await releaseCompletedServerRequest(authority); }
                    } catch (error) {
                        if (entry.latest === demand || !entry.isCurrent()) throw error;
                    }
                    // Even the first borrower may join a route read issued before
                    // its push. An older result needs one fresh read.
                    const ahead = isRequestedRevisionAhead(entry.latest);
                    if (ahead === false || (entry.latest === demand && (fresh || ahead !== true))) return;
                }
            } finally {
                if (pendingHydrations.get(key) === entry) pendingHydrations.delete(key);
            }
        }),
    };
    pendingHydrations.set(key, entry);
    return entry.promise;
}
