import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { readSessionListRowsForServerId } from '@/sync/domains/session/listing/sessionListRowStateLookup';
import { readSessionOwnerMetadataView } from '@/sync/domains/session/readSessionOwnerMetadataView';
import { selectHomeQualifiedSession } from '@/sync/domains/session/selectHomeQualifiedSession';
import { storage } from '@/sync/domains/state/storage';
import { serverFetch } from '@/sync/http/client';
import { getAppliedActiveServerSnapshot } from '@/sync/runtime/orchestration/appliedActiveServerRuntime';
import { runWithServerRequestAuthorityForServerAccountScope } from '@/sync/runtime/orchestration/serverScopedRpc/createServerRequestWithServerScope';
import { readSessionSnapshotsForAuthority } from '@/sync/runtime/orchestration/serverScopedRpc/readSessionSnapshotForAuthority';

import type { SessionForkChildCandidate } from './sessionForkStrategy';

/** Compact lineage identifies siblings worth opening, never the request that created them. */
export function readForkSiblings(parentSessionId: string, account: ServerAccountScopeLifetime | null) {
    const siblings = new Map<string, ReturnType<typeof readSessionOwnerMetadataView>>();
    if (!account?.isCurrent()) return siblings;
    const { serverId } = account.scope;
    const state = storage.getState();
    const rows = readSessionListRowsForServerId(state.sessionListRowsByServerId, serverId);
    for (const row of Object.values(rows ?? {})) {
        if (row.forkV1?.parentSessionId === parentSessionId) siblings.set(row.id, null);
    }
    const activeServerId = getAppliedActiveServerSnapshot().serverId;
    for (const session of Object.values(state.sessions)) {
        const metadata = readSessionOwnerMetadataView(session);
        if (metadata?.forkV1?.parentSessionId === parentSessionId
            && selectHomeQualifiedSession(state, session.id, serverId, activeServerId)) {
            siblings.set(session.id, metadata);
        }
    }
    return siblings;
}

export async function readForkCandidates(params: Readonly<{
    parentSessionId: string;
    account: ServerAccountScopeLifetime | null;
    checked: boolean;
    knownChildSessionIds: ReadonlySet<string>;
}>): Promise<SessionForkChildCandidate[]> {
    const { account } = params;
    const candidates: SessionForkChildCandidate[] = [];
    const missing: string[] = [];
    for (const [sessionId, metadata] of readForkSiblings(params.parentSessionId, account)) {
        if (metadata) candidates.push({ sessionId, metadata });
        else if (!params.knownChildSessionIds.has(sessionId)) missing.push(sessionId);
    }
    if (!account || !params.checked || !missing.length) return candidates;
    // Only the explicit check needs owner lineage for newly listed siblings.
    // The chosen child's full route hydration still belongs to navigation.
    const snapshots = await runWithServerRequestAuthorityForServerAccountScope({
        scope: account.scope, activeRequest: (path, init) => serverFetch(path, init),
    }, authority => readSessionSnapshotsForAuthority({
        authority, sessionIds: missing, includeTurns: false, ownerMetadataOnly: true,
        includeMetadataTupleMutationSnapshot: false, isCurrent: account.isCurrent,
    })).catch(() => null);
    // An unavailable metadata batch cannot invalidate already hydrated evidence.
    if (!snapshots) return candidates;
    for (const [sessionId, result] of snapshots) {
        if (result.ok) candidates.push({ sessionId, metadata: readSessionOwnerMetadataView(result.snapshot.session) });
    }
    return candidates;
}
