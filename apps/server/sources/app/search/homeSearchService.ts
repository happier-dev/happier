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
                let searchableConstraints: readonly SessionTranscriptPublicationConstraint[] | undefined;
                if (scope.type === 'session') {
                    if (data.eligibleSessionIds !== undefined && !data.eligibleSessionIds.includes(scope.sessionId)) {
                        return { v: 1, ok: true, hits: [] };
                    }
                    if (context?.visibleSessions) {
                        const matched: SessionTranscriptPublicationConstraint[] = [];
                        for (let i = 0; i < context.visibleSessions.length; i += 1) {
                            const constraint = context.visibleSessions[i]!;
                            if (constraint.sessionId === scope.sessionId) matched.push(constraint);
                        }
                        if (matched.length === 0) {
                            return { v: 1, ok: true, hits: [] };
                        }
                        searchableConstraints = matched;
                    }
                } else if (context?.visibleSessions) {
                    if (data.eligibleSessionIds === undefined) {
                        searchableConstraints = context.visibleSessions;
                    } else {
                        const eligibleSessionIdSet = new Set(data.eligibleSessionIds);
                        const filtered: SessionTranscriptPublicationConstraint[] = [];
                        for (let i = 0; i < context.visibleSessions.length; i += 1) {
                            const constraint = context.visibleSessions[i]!;
                            if (eligibleSessionIdSet.has(constraint.sessionId)) filtered.push(constraint);
                        }
                        searchableConstraints = filtered;
                    }
                } else if (data.eligibleSessionIds !== undefined) {
                    const eligibleSessionIdSet = new Set(data.eligibleSessionIds);
                    const constraints: SessionTranscriptPublicationConstraint[] = [];
                    for (const sessionId of eligibleSessionIdSet) {
                        constraints.push({ sessionId, maximumSeq: null });
                    }
                    searchableConstraints = constraints;
                }
                const hits = db.search({
                    query: data.query,
                    sessionId: searchableConstraints === undefined && scope.type === 'session'
                        ? scope.sessionId
                        : undefined,
                    sessionConstraints: searchableConstraints,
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
