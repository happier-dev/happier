import { MemorySearchQueryV1Schema, type MemorySearchQueryV1, type MemorySearchResultV1 } from '@happier-dev/protocol/memory/memorySearch';
import type { SessionTranscriptPublicationConstraint } from '@/app/session/sessionTranscriptPublicationPolicy';
import { isPlainHomeStoragePolicy, resolveHomeSearchCapability } from './homeSearchCapability';
import type { HomeSearchDb } from './homeSearchDb';

export type HomeSearchRequestContext = Readonly<{
    visibleSessions?: readonly SessionTranscriptPublicationConstraint[];
}>;

/** Tracks queries already admitted by Fastify's `MemorySearchQueryV1Schema` route validator. */
const validatedRouteQueries = new WeakSet<object>();

export function markHomeSearchQueryValidated(query: MemorySearchQueryV1): void {
    validatedRouteQueries.add(query);
}

/** The Sessions this query can return, out of those its reader may see. */
export function selectSearchableSessions(
    query: Pick<MemorySearchQueryV1, 'scope' | 'eligibleSessionIds'>,
    sessions: readonly SessionTranscriptPublicationConstraint[],
): readonly SessionTranscriptPublicationConstraint[] {
    const scopedId = query.scope.type === 'session' ? query.scope.sessionId : undefined;
    const eligibleIds = query.eligibleSessionIds && new Set(query.eligibleSessionIds);
    if (scopedId === undefined && !eligibleIds) return sessions;
    return sessions.filter(({ sessionId }) => (scopedId === undefined || sessionId === scopedId)
        && (!eligibleIds || eligibleIds.has(sessionId)));
}

export type HomeSearchService = Readonly<{
    capability(): ReturnType<typeof resolveHomeSearchCapability>;
    search(query: MemorySearchQueryV1, context?: HomeSearchRequestContext): MemorySearchResultV1;
}>;

/**
 * Serves Home search from the shared derived index database. The database is owned by
 * the Home search lifecycle; a `null` database degrades to a typed unavailable result
 * instead of failing, because the index is derived and rebuildable.
 */
export function createHomeSearchService(params: Readonly<{
    db: HomeSearchDb | null;
    homeServerIdentityId: string;
    storagePolicy: string;
    /** Reports whether the initial index reconciliation has completed; ready only when true. */
    isReady?: () => boolean;
    onFailure?: (error: unknown) => void;
}>): HomeSearchService {
    const capability = () => resolveHomeSearchCapability({
        indexReady: isPlainHomeStoragePolicy(params.storagePolicy) && params.db !== null,
        indexing: isPlainHomeStoragePolicy(params.storagePolicy)
            && (params.isReady ? !params.isReady() : false),
    });

    return {
        capability,
        search(query, context) {
            let data: MemorySearchQueryV1;
            if (query && typeof query === 'object' && validatedRouteQueries.has(query)) {
                data = query;
            } else {
                const parsed = MemorySearchQueryV1Schema.safeParse(query);
                if (!parsed.success) {
                    return { v: 1, ok: false, errorCode: 'memory_invalid_query', error: 'Invalid Home search query' };
                }
                data = parsed.data;
            }
            if (data.scope.type === 'project') {
                return { v: 1, ok: false, errorCode: 'memory_project_scope_unsupported',
                    error: 'Project memory search requires a selected daemon.' };
            }
            const currentCapability = capability();
            if (!currentCapability.enabled || !params.db) {
                if (!isPlainHomeStoragePolicy(params.storagePolicy)) {
                    return {
                        v: 1,
                        ok: false,
                        errorCode: 'memory_disabled',
                        error: 'Personal Home search is unavailable for encrypted content',
                    };
                }
                return {
                    v: 1,
                    ok: false,
                    errorCode: 'memory_index_missing',
                    error: currentCapability.reason === 'indexing'
                        ? 'Personal Home search is still indexing'
                        : 'Personal Home search index is unavailable',
                };
            }
            const db = params.db;
            const scope = data.scope;
            try {
                const candidates = context?.visibleSessions
                    ?? data.eligibleSessionIds?.map(sessionId => ({ sessionId, maximumSeq: null }));
                const searchableConstraints = candidates && selectSearchableSessions(data, candidates);
                const hits = db.search({
                    query: data.query,
                    sessionId: searchableConstraints === undefined && scope.type === 'session'
                        ? scope.sessionId
                        : undefined,
                    sessionConstraints: searchableConstraints,
                    createdAfterMs: data.createdAfterMs,
                    createdBeforeMs: data.createdBeforeMs,
                    maxResults: data.maxResults,
                });
                const minScore = data.minScore ?? 0;
                const projectedHits = [];
                for (let i = 0; i < hits.length; i += 1) {
                    const hit = hits[i]!;
                    if (hit.score < minScore) continue;
                    projectedHits.push({
                        sessionId: hit.sessionId,
                        seqFrom: hit.seqFrom,
                        seqTo: hit.seqTo,
                        createdAtFromMs: hit.createdAtFromMs,
                        createdAtToMs: hit.createdAtToMs,
                        summary: hit.snippet || hit.text,
                        score: hit.score,
                        homeServerIdentityId: params.homeServerIdentityId,
                        role: hit.role,
                    });
                }
                return {
                    v: 1,
                    ok: true,
                    hits: projectedHits,
                };
            } catch (error) {
                params.onFailure?.(error);
                return {
                    v: 1,
                    ok: false,
                    errorCode: 'memory_failed',
                    error: error instanceof Error ? error.message : 'Personal Home search failed',
                };
            }
        },
    };
}
