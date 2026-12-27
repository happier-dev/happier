import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';

import { readActiveRetainedSessionListReferenceCorpus } from '@/components/sessions/shell/sessionListPaneRetention';
import { isRuntimeFeatureEnabled } from '@/sync/domains/features/featureDecisionInputs';
import { listServerProfiles } from '@/sync/domains/server/serverProfiles';
import {
    fetchSessionListQueryPageForHome,
    isSessionListQueryHomeOnline,
    resolveOrdinarySessionListHomeOwner,
} from '@/sync/domains/session/listing/sessionListQueryRuntime';
import { sessionAddressKey, type SessionAddress } from '@/sync/domains/session/sessionAddress';
import type { SessionListPageSource } from '@/sync/engine/sessions/sessionHttpCompat';
import {
    advanceOrdinarySessionListFrontier,
    EMPTY_ORDINARY_SESSION_LIST_FRONTIER,
    isOrdinarySessionListFrontierExhausted,
    resolveOrdinarySessionListContinuation,
    type OrdinarySessionListContinuation,
} from '@/sync/engine/sessions/ordinarySessionListFrontier';

import type { VoiceSessionCorpusOptions } from './voiceSessionRows';

/**
 * The one corpus a bare Session reference may be resolved against.
 *
 * It is the focused data-active Sessions pane's exact qualified membership plus that pane's own
 * completeness, never raw row-cache presence: a row left behind by an ad-hoc read, a replaced
 * query or a removed Home must not make a bare id resolvable (Lane 07.1 §3, L07-I33).
 *
 * `null` means no single pane owns a corpus here, which resolves as `incomplete` rather than
 * absence — a Voice host with nothing loaded has not proven a Session does not exist.
 */
export function readAdmittedSessionReferenceCorpusOptions(
    state: Readonly<{
        ordinarySessionListMembershipByServerId: Readonly<Record<string, readonly string[] | undefined>>;
    }>,
): VoiceSessionCorpusOptions | null {
    const corpus = readActiveRetainedSessionListReferenceCorpus({
        ordinaryMembershipByServerId: state.ordinarySessionListMembershipByServerId,
    });
    if (!corpus) return null;
    return {
        knownServerIds: corpus.selectedServerIds,
        coverage: corpus.coverage,
        addresses: corpus.addresses,
    };
}

/** One Home's Sessions list, read page after page to its end. A page that cannot be read leaves it unfinished. */
async function readWholeSessionList(serverId: string, signal: AbortSignal) {
    const pages: Awaited<ReturnType<typeof fetchSessionListQueryPageForHome>>[] = [];
    let frontier = EMPTY_ORDINARY_SESSION_LIST_FRONTIER;
    let continuation: OrdinarySessionListContinuation | null = null;
    try {
        const supportsQuery = await isRuntimeFeatureEnabled({
            featureId: 'sessions.filteredListing', scope: { scopeKind: 'spawn', serverId }, signal,
        });
        const source: SessionListPageSource = supportsQuery
            ? { kind: 'query', allowV1Fallback: false, body: {
                v: 1, storage: 'active', includeInactive: true, scope: 'all_accessible', attention: 'any',
                audiences: { include: [], exclude: [] }, tagIds: { include: [], exclude: [] }, includeAttention: false,
            } }
            : { kind: 'ordinary', path: '/v2/sessions', allowV1Fallback: true };
        do {
            const page = await fetchSessionListQueryPageForHome(serverId, {
                membership: 'rowOnly',
                // A spoken reference is resolved by title, so every row of the corpus must be named.
                hydration: 'required',
                source,
                limit: SESSION_LIST_PAGE_MAX_LIMIT,
                ...(continuation?.kind === 'ordinary' ? { cursor: continuation.cursor } : {}),
                ...(continuation?.kind === 'attention' ? { attentionCursor: continuation.cursor } : {}),
                signal,
            });
            if (!page.current) break;
            pages.push(page);
            frontier = advanceOrdinarySessionListFrontier({ previous: frontier, continuation, result: page });
            continuation = resolveOrdinarySessionListContinuation(frontier);
        } while (continuation);
    } catch {
        // The frontier still names the page that is missing.
    }
    const sessionIds = new Set(pages.flatMap((page) => (
        page.sessionIds.filter((sessionId) => page.isSessionCurrent?.(sessionId) !== false)
    )));
    return {
        serverId,
        read: pages.length > 0,
        // A finished list that withheld historical rows is still not the whole corpus.
        complete: isOrdinarySessionListFrontierExhausted(frontier) && !frontier.metadataUpgradeRequiredCount,
        addresses: [...sessionIds].map((sessionId): SessionAddress => ({ serverId, sessionId })),
    };
}

/**
 * The corpus a bare or spoken Session reference is resolved against, acquiring one
 * when no pane has a complete one.
 *
 * A mounted pane with complete coverage is used as-is. An unfinished one still says
 * which Homes are meant, but how far a person scrolled is not the authority for
 * "which Sessions may this reference mean": the canonical `session.list` operation
 * is. So this reads each reachable Home's list to its end through the existing row-only
 * acquisition seam — the same seam ad-hoc Voice/Action reads already use, which
 * hydrates shared rows without publishing ordinary, archived or mounted-query
 * membership — and carries that read's exact coverage into the resolution.
 *
 * A Home that could not be read stays uncovered, so the resolution reports
 * `incomplete` instead of calling a single match unique (Lane 07.1 §3 and its
 * child 07.2 acquisition requirement). No Account crawler, no Voice-local cache
 * and no first-match fallback.
 */
export async function acquireAdmittedSessionReferenceCorpusOptions(
    state: Readonly<{
        ordinarySessionListMembershipByServerId: Readonly<Record<string, readonly string[] | undefined>>;
    }>,
    options?: Readonly<{ serverId?: string; signal?: AbortSignal }>,
): Promise<VoiceSessionCorpusOptions | null> {
    const retained = readAdmittedSessionReferenceCorpusOptions(state);
    const serverId = options?.serverId;
    const paneCorpus = !serverId ? retained : retained?.knownServerIds?.includes(serverId) ? {
        knownServerIds: [serverId],
        coverage: retained.coverage,
        addresses: retained.addresses?.filter(address => address.serverId === serverId),
    } : null;
    if (paneCorpus?.coverage === 'complete') return paneCorpus;

    // The intended corpus is the pane's Homes or every Home a runtime mounts, fixed before reachability
    // is consulted: an offline/pending mounted Home stays in it as uncovered, so a
    // match on the reachable Homes cannot be called unique. Reachability only
    // decides which members can be read now; it never decides membership.
    const serverIds = serverId ? [serverId] : paneCorpus?.knownServerIds?.length ? paneCorpus.knownServerIds : [...new Set(
        listServerProfiles()
            .map((profile) => String(profile.id ?? '').trim())
            .filter((serverId) => serverId.length > 0),
    )].filter((serverId) => resolveOrdinarySessionListHomeOwner(serverId) !== null);
    const readableServerIds = serverIds.filter((serverId) => isSessionListQueryHomeOnline(serverId));
    if (readableServerIds.length === 0) return paneCorpus;

    const signal = options?.signal ?? new AbortController().signal;
    const lists = (await Promise.all(readableServerIds.map((serverId) => readWholeSessionList(serverId, signal))))
        .filter((list) => list.read);
    if (lists.length === 0) return paneCorpus;

    const addresses = new Map<string, SessionAddress>();
    for (const list of lists) {
        for (const address of list.addresses) addresses.set(sessionAddressKey(address), address);
    }
    for (const address of paneCorpus?.addresses ?? []) {
        const key = sessionAddressKey(address);
        if (!addresses.has(key)) addresses.set(key, address);
    }
    return {
        knownServerIds: serverIds,
        coverage: lists.length === serverIds.length && lists.every((list) => list.complete) ? 'complete' : 'incomplete',
        addresses: [...addresses.values()],
    };
}
