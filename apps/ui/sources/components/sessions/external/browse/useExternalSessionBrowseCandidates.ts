import * as React from 'react';
import { useLayoutPresentationActive } from '@/components/ui/presentation/PluginSurfaceFocusEligibility';
import type {
    ExternalSessionActivityV1,
    ExternalSessionCandidateThreadV1,
    ExternalSessionSourceDatesV1,
    ExternalSessionsCandidatesListResponse} from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import type {
    ExternalSessionsAgentId,
    ExternalSessionsSource} from '@happier-dev/protocol/sessions/external/sourceCatalog';
import type {
    PluginAgentExternalSessionLinkData,
} from '@happier-dev/protocol/plugins/contributions/agentExternalSessions';

import { captureActiveServerAccountScopeCurrentness } from '@/sync/domains/scope/activeServerAccountScope';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { retainKeyedRows } from '@/sync/domains/state/structuralSharing';
import type { ActionExecutorContext } from '@happier-dev/protocol/actions/executor/types';
import { createFrontDoorActionExecute, requireActionSuccess } from '@/sync/ops/actions/frontDoorRuntimeActionExecutor';
import { t } from '@/text';
import { HappyError } from '@/utils/errors/errors';
import {
    resolveExternalSessionBrowseRpcErrorMessage,
    resolveExternalSessionBrowseThrownErrorMessage,
} from './externalSessionBrowseErrorPresentation';

export type ExternalSessionBrowseCandidate = Readonly<{
    remoteSessionId: string;
    candidateKey?: string;
    title?: string;
    cwd?: string;
    messageCount?: number;
    sourceDates?: ExternalSessionSourceDatesV1;
    updatedAtMs: number;
    activity?: ExternalSessionActivityV1;
    /** Present only for one of the Agent's internal threads. */
    thread?: ExternalSessionCandidateThreadV1;
    details?: Record<string, unknown>;
    linkData?: PluginAgentExternalSessionLinkData;
    linkedSessionId?: string;
    imported?: boolean;
    materializedThrough?: number;
    searchMode?: 'indexed' | 'standard';
    /** Native indexed hits have a source item identity, not a transcript ordinal. */
    match?: Readonly<Omit<NonNullable<Extract<ExternalSessionsCandidatesListResponse, { ok: true }>['candidates'][number]['match']>, 'messageIndex'> & { messageIndex?: number }>;
}>;

export type ExternalSessionBrowseAutoLinkPolicyScope = NonNullable<
    Extract<ExternalSessionsCandidatesListResponse, { ok: true }>['autoLinkPolicyScopeV1']
>;

export function readExternalSessionBrowseCandidateKey(
    candidate: Pick<ExternalSessionBrowseCandidate, 'candidateKey' | 'remoteSessionId'>,
): string {
    return candidate.candidateKey ?? candidate.remoteSessionId;
}

export function readExternalSessionBrowseCandidatePath(
    candidate: Pick<ExternalSessionBrowseCandidate, 'cwd' | 'details'>,
): string | null {
    const cwd = typeof candidate.cwd === 'string' ? candidate.cwd.trim() : '';
    if (cwd) return cwd;
    const details = candidate.details;
    const legacyCwd = typeof details?.cwd === 'string' ? details.cwd.trim() : '';
    if (legacyCwd) return legacyCwd;
    const path = typeof details?.path === 'string' ? details.path.trim() : '';
    return path || null;
}

const CANDIDATES_PAGE_LIMIT = 50;

/**
 * `republish` is the completed-full-search arm: the served page is authoritative
 * for its own order and field values, but it is not a superset of what is on
 * screen — the fast pass reads on-disk rollouts (exec-mode sessions no app
 * server owns) that a full search cannot return. It therefore leads with the
 * canonical page and keeps the rows this page did not serve, instead of
 * blanking candidates the user was already looking at.
 */
type CandidateApplyMode = 'replace' | 'append' | 'merge' | 'republish';
type CandidateSearchMode = 'fast' | 'full';

const UNCONFIRMED_FAST_MATCH = Symbol('unconfirmedFastMatch');
type CandidateListingRow = ExternalSessionBrowseCandidate & Readonly<{
    [UNCONFIRMED_FAST_MATCH]?: true;
}>;
type CandidateContinuation = Readonly<{
    cursor: string;
    searchMode?: CandidateSearchMode;
}>;

function readCandidateContinuationKey(continuation: CandidateContinuation): string {
    return JSON.stringify([continuation.searchMode ?? null, continuation.cursor]);
}

function hasCandidateTitle(candidate: ExternalSessionBrowseCandidate): boolean {
    return typeof candidate.title === 'string' && candidate.title.trim().length > 0;
}

function mergeCandidateDetails(
    current: ExternalSessionBrowseCandidate['details'],
    next: ExternalSessionBrowseCandidate['details'],
): ExternalSessionBrowseCandidate['details'] {
    if (!current) return next;
    if (!next) return current;
    return { ...current, ...next };
}

function mergeExternalSessionBrowseCandidate(
    current: CandidateListingRow,
    next: CandidateListingRow,
): CandidateListingRow {
    return {
        remoteSessionId: current.remoteSessionId,
        candidateKey: next.candidateKey ?? current.candidateKey,
        title: hasCandidateTitle(next) ? next.title : current.title,
        cwd: next.cwd ?? current.cwd,
        messageCount: next.messageCount,
        sourceDates: current.sourceDates && next.sourceDates ? {
            createdAtMs: next.sourceDates.createdAtMs ?? current.sourceDates.createdAtMs,
            updatedAtMs: Math.max(current.sourceDates.updatedAtMs ?? 0, next.sourceDates.updatedAtMs ?? 0) || undefined,
        } : next.sourceDates ?? current.sourceDates,
        updatedAtMs: Math.max(current.updatedAtMs, next.updatedAtMs),
        activity: next.activity ?? current.activity,
        thread: next.thread ?? current.thread,
        details: mergeCandidateDetails(current.details, next.details),
        linkData: next.linkData ?? current.linkData,
        linkedSessionId: next.linkedSessionId ?? current.linkedSessionId,
        imported: next.imported ?? current.imported,
        materializedThrough: next.materializedThrough ?? current.materializedThrough,
        match: next.match ?? current.match,
        ...(current[UNCONFIRMED_FAST_MATCH] && next[UNCONFIRMED_FAST_MATCH]
            ? { [UNCONFIRMED_FAST_MATCH]: true }
            : {}),
    };
}

function mergeExternalSessionBrowseCandidates(
    current: readonly CandidateListingRow[],
    next: readonly CandidateListingRow[],
): readonly CandidateListingRow[] {
    const merged = new Map<string, CandidateListingRow>();
    for (const candidate of current) {
        merged.set(readExternalSessionBrowseCandidateKey(candidate), candidate);
    }
    for (const candidate of next) {
        const candidateKey = readExternalSessionBrowseCandidateKey(candidate);
        const existing = merged.get(candidateKey);
        merged.set(candidateKey, existing ? mergeExternalSessionBrowseCandidate(existing, candidate) : candidate);
    }
    return Array.from(merged.values());
}

/**
 * Publish an authoritative page in its own canonical order while keeping the
 * rows it did not serve. Overlapping rows take the served page's fields, so a
 * refreshed title still wins; unserved rows follow, still reachable.
 */
function republishExternalSessionBrowseCandidates(
    current: readonly CandidateListingRow[],
    next: readonly CandidateListingRow[],
): readonly CandidateListingRow[] {
    const currentByKey = new Map(current.map((candidate) => [
        readExternalSessionBrowseCandidateKey(candidate),
        candidate,
    ] as const));
    const servedKeys = new Set<string>();
    const served = next.map((candidate) => {
        const candidateKey = readExternalSessionBrowseCandidateKey(candidate);
        servedKeys.add(candidateKey);
        const existing = currentByKey.get(candidateKey);
        return existing
            ? mergeExternalSessionBrowseCandidate(existing, candidate)
            : candidate;
    });
    return [
        ...served,
        ...current.filter((candidate) => !servedKeys.has(
            readExternalSessionBrowseCandidateKey(candidate),
        )),
    ];
}

const EMPTY_CANDIDATE_LISTING: Readonly<{
    candidates: readonly CandidateListingRow[];
    pageSearchIncomplete: boolean;
}> = { candidates: [], pageSearchIncomplete: false };

export function useExternalSessionBrowseCandidates(params: Readonly<{
    machineId: string | null;
    serverId?: string | null;
    providerId: ExternalSessionsAgentId | null;
    source: ExternalSessionsSource | null;
    searchTerm?: string;
    /** Exact selected Home credentials; legacy browser callers retain the active Account fence. */
    accountLifetime?: ServerAccountScopeLifetime;
    /** A mounted Browse retains its originating caller; this listing owns cancellation. */
    callerContext?: ActionExecutorContext;
    /** List the Agent's internal threads too (the "Sub-agent threads" filter). */
    includeThreads?: boolean;
    /** Catalog name of the selected Agent, for failures that name it. */
    agentName?: string | null;
    enabled?: boolean;
}>) {
    const presentationActive = useLayoutPresentationActive();
    const { accountLifetime, callerContext, machineId, providerId, searchTerm, source, serverId } = params;
    // Read when a failure arrives; a renamed catalog entry does not restart the listing.
    const agentNameRef = React.useRef(params.agentName ?? null);
    agentNameRef.current = params.agentName ?? null;
    const accountScope = accountLifetime?.scope;
    const execute = React.useMemo(() => createFrontDoorActionExecute(), []);
    const includeThreads = params.includeThreads === true;
    const normalizedSearchTerm = typeof searchTerm === 'string' ? searchTerm.trim() : '';
    const effectiveSearchTerm = normalizedSearchTerm;
    const enabled = presentationActive && params.enabled !== false
        && (!accountLifetime || accountLifetime.isCurrent());
    const currentScopeKey = React.useMemo(() => JSON.stringify({
        machineId,
        serverId: serverId ?? null,
        providerId,
        source,
        includeThreads,
        searchTerm: effectiveSearchTerm || null,
        ...(accountScope ? { accountScope } : {}),
    }), [accountScope, effectiveSearchTerm, includeThreads, machineId, providerId, serverId, source]);
    /**
     * The listing the rows belong to: machine, Home, Agent, source and whether it includes internal
     * threads. Metadata searches retain their preview while replacing the query.
     */
    const currentListingKey = React.useMemo(() => JSON.stringify({
        machineId,
        serverId: serverId ?? null,
        providerId,
        source,
        includeThreads,
        ...(accountScope ? { accountScope } : {}),
    }), [accountScope, includeThreads, machineId, providerId, serverId, source]);
    const scopedSourceRef = React.useRef<Readonly<{
        scopeKey: string;
        source: ExternalSessionsSource | null;
    }>>({
        scopeKey: currentScopeKey,
        source,
    });
    if (scopedSourceRef.current.scopeKey !== currentScopeKey) {
        scopedSourceRef.current = {
            scopeKey: currentScopeKey,
            source,
        };
    }
    const scopedSource = scopedSourceRef.current.source;

    const [{ candidates, pageSearchIncomplete }, setCandidateListing] = React.useState(EMPTY_CANDIDATE_LISTING);
    const [nextPage, setNextPage] = React.useState<CandidateContinuation | null>(null);
    const [loading, setLoading] = React.useState(false);
    const [loadingMore, setLoadingMore] = React.useState(false);
    const [searchAugmenting, setSearchAugmenting] = React.useState(false);
    const [annotationsIncomplete, setAnnotationsIncomplete] = React.useState(false);
    const [autoLinkPolicyScope, setAutoLinkPolicyScope] =
        React.useState<ExternalSessionBrowseAutoLinkPolicyScope | null>(null);
    const [error, setError] = React.useState<string | null>(null);
    const [loadedScopeKey, setLoadedScopeKey] = React.useState<string | null>(null);
    /**
     * Whether the rows on screen were published by the request that owns the current
     * scope, rather than retained from a superseded one while a new request
     * re-establishes authority.
     *
     * This is a statement about the listing's provenance, never about how much of
     * the source it covers.
     */
    const [candidatesAuthoritative, setCandidatesAuthoritative] = React.useState(false);
    /**
     * Whether the listing that published the rows on screen advertised
     * Agent-side candidate deletion. Absence is never inverted into an offer:
     * a failed, superseded or capability-free listing leaves this false.
     */
    const [candidateDeleteSupported, setCandidateDeleteSupported] = React.useState(false);

    const loadGenerationRef = React.useRef(0);
    const loadedScopeKeyRef = React.useRef<string | null>(null);
    /** The listing that served the rows in `candidates` (see `currentListingKey`). */
    const candidatesListingKeyRef = React.useRef<string | null>(null);
    const [activePageRequestKeysRef] = React.useState(() => ({ current: new Set<string>() }));
    const activeScopeAbortControllerRef = React.useRef<AbortController | null>(null);
    /**
     * The Account lifetime that owns the in-flight scope request, captured from the
     * canonical active-scope owner. Browse rows, annotations and continuations are
     * Account-scoped data: a listing started under Account A must never publish into
     * Account B after a switch. Paging requests join the scope request's fence rather
     * than capturing a second one.
     */
    const activeScopeAccountCurrentnessRef = React.useRef<Readonly<{
        isCurrent(): boolean;
    }> | null>(null);
    const activeScopeAccountRetirementRef = React.useRef<Readonly<{ dispose(): void }> | null>(null);
    const seenPageContinuationsRef = React.useRef<{
        scopeKey: string;
        continuations: Set<string>;
    }>({ scopeKey: currentScopeKey, continuations: new Set<string>() });

    type PageSettlement = { ok: true; value: { status: 'loaded' | 'unchanged' } } | { ok: false; code: string };
    const loadCandidates = React.useCallback(async (opts?: Readonly<{
        continuation?: CandidateContinuation;
        append?: boolean;
        callerContext?: ActionExecutorContext;
        afterCursorReset?: boolean;
    }>): Promise<PageSettlement> => {
        const unchanged = { ok: true, value: { status: 'unchanged' } } as const;
        const loaded = { ok: true, value: { status: 'loaded' } } as const;
        const cancelled = { ok: false, code: 'cancelled' } as const;
        const append = opts?.append === true;
        const requestedContinuation = opts?.continuation ?? null;
        const requestedCursor = requestedContinuation?.cursor ?? null;
        const requestedSearchMode = requestedContinuation?.searchMode;
        const hasValidScope = Boolean(machineId && providerId && scopedSource);
        const preserveExistingCandidatesOnFailure = !append
            && loadedScopeKeyRef.current === currentScopeKey;

        if (!enabled) {
            if (!append) {
                loadGenerationRef.current += 1;
                activeScopeAbortControllerRef.current?.abort();
                activeScopeAbortControllerRef.current = null;
                // The Account lifetime holds this registration until it is disposed or
                // the Account is retired. Retiring the request without disposing leaves a
                // dead closure (and its abort controller) alive for the rest of the
                // Account, once per browse mount.
                activeScopeAccountRetirementRef.current?.dispose();
                activeScopeAccountRetirementRef.current = null;
                activePageRequestKeysRef.current.clear();
                setCandidatesAuthoritative(false);
                setCandidateDeleteSupported(false);
                setLoading(false);
                setLoadingMore(false);
                setSearchAugmenting(false);
                setAutoLinkPolicyScope(null);
                setError(null);
            }
            return unchanged;
        }

        let abortController: AbortController;
        if (!append) {
            activeScopeAbortControllerRef.current?.abort();
            activeScopeAbortControllerRef.current = null;
            activePageRequestKeysRef.current.clear();
            loadGenerationRef.current += 1;
            // Rows already on screen belong to the superseded request until this one
            // publishes; a paging (`append`) request never revokes that authority.
            setCandidatesAuthoritative(false);
            // A destructive affordance belongs to the listing that advertised it,
            // so it is withdrawn until the new request publishes its own answer.
            setCandidateDeleteSupported(false);
            if (!hasValidScope) {
                activeScopeAccountRetirementRef.current?.dispose();
                activeScopeAccountRetirementRef.current = null;
                loadedScopeKeyRef.current = currentScopeKey;
                setLoadedScopeKey(currentScopeKey);
                seenPageContinuationsRef.current = {
                    scopeKey: currentScopeKey,
                    continuations: new Set<string>(),
                };
                setCandidateListing(EMPTY_CANDIDATE_LISTING);
                setNextPage(null);
                setLoading(false);
                setLoadingMore(false);
                setSearchAugmenting(false);
                setAnnotationsIncomplete(false);
                setAutoLinkPolicyScope(null);
                setError(null);
                return unchanged;
            }
            abortController = new AbortController();
            activeScopeAbortControllerRef.current = abortController;
            activeScopeAccountRetirementRef.current?.dispose();
            const accountCurrentness = accountLifetime ?? captureActiveServerAccountScopeCurrentness();
            activeScopeAccountCurrentnessRef.current = accountCurrentness;
            activeScopeAccountRetirementRef.current = accountCurrentness.onRetire(() => {
                abortController.abort();
                // Completed rows are just as Account-private as pending replies. Retire
                // their presentation here so every consumer loses the old authority at once.
                loadedScopeKeyRef.current = null;
                setLoadedScopeKey(null);
                setCandidateListing(EMPTY_CANDIDATE_LISTING);
                setNextPage(null);
                setCandidatesAuthoritative(false);
                setCandidateDeleteSupported(false);
                setAutoLinkPolicyScope(null);
                setAnnotationsIncomplete(false);
                setError(null);
                setLoading(false);
                setLoadingMore(false);
                setSearchAugmenting(false);
            });
            if (loadedScopeKeyRef.current !== currentScopeKey) {
                loadedScopeKeyRef.current = null;
                setLoadedScopeKey(null);
                setAutoLinkPolicyScope(null);
            }
            if (candidatesListingKeyRef.current !== currentListingKey) {
                // Another Agent, source or machine: its rows are not this listing's, even while
                // this one is still building its index or answers with nothing yet.
                candidatesListingKeyRef.current = currentListingKey;
                setCandidateListing(EMPTY_CANDIDATE_LISTING);
                setNextPage(null);
                setAnnotationsIncomplete(false);
            }
            seenPageContinuationsRef.current = {
                scopeKey: currentScopeKey,
                continuations: new Set<string>(),
            };
        } else {
            if (!hasValidScope) return unchanged;
            abortController = activeScopeAbortControllerRef.current ?? new AbortController();
        }
        if (!machineId || !providerId || !scopedSource) return unchanged;
        const accountCurrentness = activeScopeAccountCurrentnessRef.current;
        const accountScopeIsCurrent = () => accountCurrentness?.isCurrent() !== false;
        const currentGeneration = loadGenerationRef.current;
        const pageRequestKey = JSON.stringify([
            currentGeneration,
            currentScopeKey,
            requestedContinuation ? readCandidateContinuationKey(requestedContinuation) : null,
        ]);
        if (activePageRequestKeysRef.current.has(pageRequestKey)) return unchanged;
        activePageRequestKeysRef.current.add(pageRequestKey);

        if (append) {
            setLoadingMore(true);
        } else {
            setLoading(true);
            setLoadingMore(false);
            setSearchAugmenting(false);
            setError(null);
        }

        const shouldStartWithFastSearch = !append && !requestedContinuation && normalizedSearchTerm.length > 0;
        const requestCandidates = async (
            searchMode?: CandidateSearchMode,
            cursor: string | null = requestedCursor,
        ) => {
            const request = {
                machineId,
                agentId: providerId,
                source: scopedSource,
                limit: CANDIDATES_PAGE_LIMIT,
                ...(normalizedSearchTerm ? { searchTerm: effectiveSearchTerm } : {}),
                ...(cursor ? { cursor } : {}),
                ...(searchMode ? { searchMode } : {}),
                // Absent means top-level only, which is also all a daemon predating the field lists.
                ...(includeThreads ? { includeThreads: true } : {}),
            };
            const result = await execute('sessions.external.candidates.list', request, {
                ...(opts?.callerContext ?? callerContext ?? { surface: 'ui' as const }),
                ...(serverId ? { serverId } : {}),
                ...(accountScope ? { expectedAccountId: accountScope.accountId } : {}),
                signal: abortController.signal,
            });
            requireActionSuccess(result);
            // The Action front door has already decoded this Action's terminal output.
            return result.result as ExternalSessionsCandidatesListResponse;
        };
        const applyResult = (
            result: ExternalSessionsCandidatesListResponse,
            mode: CandidateApplyMode,
            searchMode?: CandidateSearchMode,
        ): boolean => {
            // Account lifetime is the outermost fence on this listing. A response that
            // resolves after a switch describes Account A's machines and sources; it can
            // publish neither rows, annotations, continuations nor an auto-link policy
            // scope into Account B.
            if (!accountScopeIsCurrent()) return false;
            if (!result.ok) {
                loadedScopeKeyRef.current = currentScopeKey;
                setLoadedScopeKey(currentScopeKey);
                if (mode === 'merge') {
                    return false;
                }
                if (!append) setCandidateDeleteSupported(false);
                if (!append) setAutoLinkPolicyScope(null);
                setError(resolveExternalSessionBrowseRpcErrorMessage(result.errorCode, 'list', {
                    agentName: agentNameRef.current,
                    agentError: result.error,
                }));
                if (!append) {
                    if (!preserveExistingCandidatesOnFailure) {
                        setCandidateListing(EMPTY_CANDIDATE_LISTING);
                        setAnnotationsIncomplete(false);
                    }
                    setNextPage(null);
                }
                return false;
            }

            const pageSearchIncomplete = result.searchIncomplete === true;
            const unconfirmedFastMatch = searchMode === 'fast' && pageSearchIncomplete;
            const nextItems = result.candidates.map((candidate): CandidateListingRow => ({
                remoteSessionId: candidate.remoteSessionId,
                candidateKey: candidate.candidateKey,
                title: candidate.title,
                cwd: candidate.cwd,
                messageCount: candidate.messageCount,
                sourceDates: candidate.createdAtMs === undefined && candidate.updatedAtMs === 0 ? undefined : {
                    createdAtMs: candidate.createdAtMs,
                    updatedAtMs: candidate.updatedAtMs || undefined,
                },
                updatedAtMs: candidate.updatedAtMs,
                activity: candidate.activity,
                thread: candidate.thread,
                details: candidate.details,
                linkData: candidate.linkData,
                linkedSessionId: candidate.linkedSessionId,
                imported: candidate.imported,
                materializedThrough: candidate.materializedThrough,
                match: candidate.match,
                ...(unconfirmedFastMatch ? { [UNCONFIRMED_FAST_MATCH]: true } : {}),
            }));

            loadedScopeKeyRef.current = currentScopeKey;
            setLoadedScopeKey(currentScopeKey);
            /**
             * Published rows are what confer authority. A merge that carries none only
             * keeps whatever is already on screen, so it must not re-authorize rows this
             * request never served.
             */
            if (mode !== 'merge' || nextItems.length > 0) setCandidatesAuthoritative(true);
            if (mode !== 'append') {
                // Older daemons advertised OpenCode deletion using instance-local activity.
                setCandidateDeleteSupported(scopedSource.kind !== 'opencodeServer' && result.capabilities?.deleteCandidate === true);
            }
            if (mode !== 'append') {
                setAutoLinkPolicyScope(result.autoLinkPolicyScopeV1 ?? null);
            }
            setCandidateListing((current) => {
                const nextCandidates = retainKeyedRows(
                    current.candidates,
                    mode === 'replace'
                        ? mergeExternalSessionBrowseCandidates([], nextItems)
                        : mode === 'republish'
                            ? republishExternalSessionBrowseCandidates(current.candidates, nextItems)
                            : mergeExternalSessionBrowseCandidates(current.candidates, nextItems),
                    readExternalSessionBrowseCandidateKey,
                );
                return nextCandidates === current.candidates && pageSearchIncomplete === current.pageSearchIncomplete
                    ? current
                    : { candidates: nextCandidates, pageSearchIncomplete };
            });
            setAnnotationsIncomplete((current) => mode === 'replace' || mode === 'republish'
                ? result.annotationsIncomplete === true
                : current || result.annotationsIncomplete === true);
            if (mode === 'merge') {
                if (result.nextCursor) {
                    const returnedContinuation = {
                        cursor: result.nextCursor,
                        ...(searchMode ? { searchMode } : {}),
                    };
                    const continuationKey = readCandidateContinuationKey(returnedContinuation);
                    const seenContinuations = seenPageContinuationsRef.current.continuations;
                    if (seenContinuations.has(continuationKey)) {
                        setNextPage(null);
                    } else {
                        seenContinuations.add(continuationKey);
                        setNextPage(returnedContinuation);
                    }
                } else if (!result.searchIncomplete) {
                    setNextPage(null);
                }
            } else {
                const returnedCursor = result.nextCursor ?? null;
                const continuationState = seenPageContinuationsRef.current;
                if (continuationState.scopeKey !== currentScopeKey) {
                    seenPageContinuationsRef.current = {
                        scopeKey: currentScopeKey,
                        continuations: new Set<string>(),
                    };
                }
                const returnedContinuation = returnedCursor
                    ? { cursor: returnedCursor, ...(searchMode ? { searchMode } : {}) }
                    : null;
                const continuationKey = returnedContinuation
                    ? readCandidateContinuationKey(returnedContinuation)
                    : null;
                const seenContinuations = seenPageContinuationsRef.current.continuations;
                if (continuationKey && seenContinuations.has(continuationKey)) {
                    setNextPage(null);
                } else {
                    if (continuationKey) seenContinuations.add(continuationKey);
                    setNextPage(returnedContinuation);
                }
            }
            setError(null);
            return true;
        };
        const requestCandidatePage = async (
            searchMode?: CandidateSearchMode,
            cursor: string | null = requestedCursor,
        ): Promise<ExternalSessionsCandidatesListResponse | null> => {
            const result = await requestCandidates(searchMode, cursor);
            if (
                abortController.signal.aborted
                || loadGenerationRef.current !== currentGeneration
                || !accountScopeIsCurrent()
            ) {
                return null;
            }
            return result;
        };
        const recoverCursorReset = (result: ExternalSessionsCandidatesListResponse): Promise<PageSettlement> | null => {
            if (!result.ok || result.cursorReset !== true) return null;

            setNextPage(null);
            // Both Load More and automatic search can receive a retired cursor.
            // Keep the preview on a second reset and let the existing Retry start fresh.
            if (opts?.afterCursorReset) {
                setError(t('externalSessions.browseFailedToLoad'));
                return Promise.resolve(loaded);
            }
            return loadCandidates({ callerContext: opts?.callerContext, afterCursorReset: true });
        };

        try {
            const initialSearchMode = shouldStartWithFastSearch ? 'fast' : requestedSearchMode;
            const result = await requestCandidatePage(initialSearchMode);
            if (!result) return cancelled;

            const recovery = recoverCursorReset(result);
            if (recovery) return await recovery;

            const ok = applyResult(result, append ? 'append' : 'replace', initialSearchMode);
            if (!result.ok) return { ok: false, code: result.errorCode };
            if (!ok) return cancelled;
            if (!shouldStartWithFastSearch || !result.searchIncomplete) return loaded;

            setLoading(false);
            setSearchAugmenting(true);
            try {
                let augmentedPageResult = await requestCandidatePage('full');
                if (!augmentedPageResult) return cancelled;
                const observedEmptySearchCursors = new Set<string>();
                while (
                    augmentedPageResult.ok
                    && augmentedPageResult.searchIncomplete
                    && augmentedPageResult.candidates.length === 0
                    && augmentedPageResult.nextCursor
                ) {
                    const continuationCursor = augmentedPageResult.nextCursor;
                    if (observedEmptySearchCursors.has(continuationCursor)) {
                        throw new Error(t('externalSessions.browseFailedToLoad'));
                    }
                    observedEmptySearchCursors.add(continuationCursor);
                    const continuationPage = await requestCandidatePage('full', continuationCursor);
                    if (!continuationPage) return cancelled;
                    augmentedPageResult = continuationPage;
                }
                const recovery = recoverCursorReset(augmentedPageResult);
                if (recovery) return await recovery;

                const fullSearchIsComplete = augmentedPageResult.ok
                    && !augmentedPageResult.searchIncomplete;
                applyResult(
                    augmentedPageResult,
                    fullSearchIsComplete ? 'republish' : 'merge',
                    'full',
                );
            } catch (augmentationError) {
                if (
                    abortController.signal.aborted
                    || loadGenerationRef.current !== currentGeneration
                    || !accountScopeIsCurrent()
                ) {
                    return cancelled;
                }
                // Keep fast search results visible if slower augmentation fails.
            }
            return loaded;
        } catch (loadError) {
            if (
                abortController.signal.aborted
                || loadGenerationRef.current !== currentGeneration
                || !accountScopeIsCurrent()
            ) {
                return cancelled;
            }
            loadedScopeKeyRef.current = currentScopeKey;
            setLoadedScopeKey(currentScopeKey);
            setError(resolveExternalSessionBrowseThrownErrorMessage(loadError, 'list'));
            if (!append) {
                if (!preserveExistingCandidatesOnFailure) {
                    setCandidateListing(EMPTY_CANDIDATE_LISTING);
                    setAnnotationsIncomplete(false);
                }
                setNextPage(null);
            }
            return { ok: false, code: loadError instanceof HappyError ? loadError.code ?? 'internal_error' : 'internal_error' };
        } finally {
            activePageRequestKeysRef.current.delete(pageRequestKey);
            if (!abortController.signal.aborted && loadGenerationRef.current === currentGeneration) {
                if (append) {
                    setLoadingMore(false);
                } else {
                    setLoading(false);
                    setSearchAugmenting(false);
                }
            }
        }
    }, [accountLifetime, accountScope, callerContext, currentListingKey, currentScopeKey, effectiveSearchTerm, enabled, execute, includeThreads, machineId, normalizedSearchTerm, providerId, scopedSource, serverId]);

    React.useEffect(() => {
        void loadCandidates();
    }, [loadCandidates]);

    React.useEffect(() => () => {
        loadGenerationRef.current += 1;
        activeScopeAbortControllerRef.current?.abort();
        activeScopeAccountRetirementRef.current?.dispose();
        activeScopeAccountRetirementRef.current = null;
        activePageRequestKeysRef.current.clear();
    }, []);

    const loadMore = React.useCallback(async (callerContext?: ActionExecutorContext) => {
        if (!nextPage || loadingMore) return { ok: true, value: { status: 'unchanged' } } as const;
        return loadCandidates({ continuation: nextPage, append: true, callerContext });
    }, [loadCandidates, loadingMore, nextPage]);
    const reload = React.useCallback(async () => {
        await loadCandidates();
    }, [loadCandidates]);

    const scopeMatches = loadedScopeKey === currentScopeKey;
    const visibleCandidates: readonly ExternalSessionBrowseCandidate[] = scopeMatches ? candidates : [];
    // A full page can report complete coverage while earlier fast hits are still visible.
    const searchIncomplete = React.useMemo(() => scopeMatches && (
        pageSearchIncomplete
        || (effectiveSearchTerm.length > 0 && candidates.some(candidate => candidate[UNCONFIRMED_FAST_MATCH] === true))
    ), [scopeMatches, pageSearchIncomplete, effectiveSearchTerm, candidates]);
    const paginationRequestKey = scopeMatches && nextPage !== null
        ? `${currentScopeKey}\u0000${readCandidateContinuationKey(nextPage)}`
        : null;

    /**
     * Drop one row after its Agent-side deletion is committed. Removal follows
     * the confirmed outcome; a failed deletion leaves the row exactly as it was
     * so the user can retry it.
     */
    const removeCandidate = React.useCallback((candidateKey: string) => {
        setCandidateListing((current) => {
            const next = current.candidates.filter(
                (candidate) => readExternalSessionBrowseCandidateKey(candidate) !== candidateKey,
            );
            return next.length === current.candidates.length ? current : { ...current, candidates: next };
        });
    }, []);

    return {
        candidates: visibleCandidates,
        candidatesAuthoritative: scopeMatches && candidatesAuthoritative && (!accountLifetime || accountLifetime.isCurrent()),
        candidateDeleteSupported: scopeMatches && candidateDeleteSupported && (!accountLifetime || accountLifetime.isCurrent()),
        /**
         * The normalized query the rows on screen actually answer, or `null` while no
         * request owning the current scope has published. A surface whose visible
         * query runs ahead of this — a debounced search field between keystroke and
         * request — is showing rows from a query the user has already replaced, and
         * compares the two to decide whether those rows may still be acted on.
         */
        publishedSearchTerm: scopeMatches ? effectiveSearchTerm : null,
        nextCursor: scopeMatches ? nextPage?.cursor ?? null : null,
        paginationRequestKey,
        loading: loading || (enabled && !scopeMatches),
        loadingMore,
        searchAugmenting: scopeMatches ? searchAugmenting : false,
        searchIncomplete,
        annotationsIncomplete: scopeMatches ? annotationsIncomplete : false,
        autoLinkPolicyScope: scopeMatches ? autoLinkPolicyScope : null,
        error: scopeMatches ? error : null,
        loadMore,
        reload,
        removeCandidate,
    } as const;
}
