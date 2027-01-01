import { parseActionExecuteFailure } from '@happier-dev/protocol/actions/actionExecutionResult';
import type { ExternalSessionCloudReadScope } from './externalSessionCloudReadScope';
import { buildLinkedExternalSessionQualifiedIdentityV1 } from '@happier-dev/protocol/sessions/external/linked-metadata';
import { deriveExternalSessionsAutoLinkSourcePolicyIdV1 } from '@happier-dev/protocol/sessions/external/followLifecycleV1';
import { ExternalSessionCandidateDeleteRequestSchema, ExternalSessionLinkEnsureRequestSchema, ExternalSessionsCandidatesListRequestSchema } from '@happier-dev/protocol/sessions/external/daemonRpcV1';
import type { ExternalSessionCandidateDeleteResponse, ExternalSessionLinkEnsureResponse, ExternalSessionsCandidatesListResponse } from '@happier-dev/protocol';

import {
    ensureExternalSessionLink,
    type ExternalSessionIndexedTagLookupProof,
} from '@/api/session/external/linking/ensureExternalSessionLink';
import { validateExternalMachineSource } from '@/api/session/external/security/validateExternalMachineSource';
import { readStoredCredentials } from '@/persistence';
import { configuration } from '@/configuration';
import { logger } from '@/utils/logger';
import { EXTERNAL_SESSIONS_INVOCATION_POLICY, shortenExternalSessionTitle } from '@/session/external/agentExternalSessionsInvocation';
import { ExternalSessionProviderFailureError, isExternalSessionProviderFailureError } from '@/session/external/providerOps';
import { readMemorySettingsFromDisk } from '@/settings/memorySettings';

import { annotateExternalSessionCandidates } from './candidateAnnotations';
import {
    executeExternalSessionCandidateQuery,
    isExternalSessionCandidateIndexCursorResetError,
} from './candidateQuery';
import {
    externalSessionsError,
    internalErrorResponse,
    mapExternalSessionProviderFailureToExternalSessionsError,
    mapExternalSessionCorridorFailureToExternalSessionsError,
} from './responseErrors';

export async function executeExternalSessionCandidatesListAction(
    raw: unknown,
    options: Readonly<{ signal?: AbortSignal; deadlineAtMs?: number; requestStartedAtMs?: number; cloudRead?: ExternalSessionCloudReadScope }> = {},
): Promise<ExternalSessionsCandidatesListResponse> {
    const parsed = ExternalSessionsCandidatesListRequestSchema.safeParse(raw);
    if (!parsed.success) return externalSessionsError('invalid_request') satisfies ExternalSessionsCandidatesListResponse;
    // Charge receiving preparation to the scan, not to a freshly renewed budget.
    // Finalization remains governed by the containing invocation's signal/deadline.
    const scanDeadlineAtMs = parsed.data.searchTarget === 'content' && parsed.data.budgetMs !== undefined
        ? Math.min(
            (options.requestStartedAtMs ?? Date.now()) + parsed.data.budgetMs,
            options.deadlineAtMs ?? Number.POSITIVE_INFINITY,
        )
        : undefined;
    try {
        options.signal?.throwIfAborted();
        if (parsed.data.searchTarget === 'content'
            && !(await readMemorySettingsFromDisk()).conversationSearch.standardSearch.enabled) {
            return {
                ok: true, candidates: [], nextCursor: null, contentCoverage: 'unsupported',
                contentCoverageReason: 'standard_search_disabled',
            };
        }
        const validatedSource = await validateExternalMachineSource({
            agentId: parsed.data.agentId,
            source: parsed.data.source,
            env: process.env,
            ...(options.cloudRead ? { cloudRead: options.cloudRead } : {}),
        });
        if (!validatedSource.ok) {
            return externalSessionsError(validatedSource.errorCode ?? 'invalid_request', validatedSource.error) satisfies ExternalSessionsCandidatesListResponse;
        }
        const { agentId, cursor, searchTerm, searchMode, searchTarget, includeThreads } = parsed.data;
        const source = validatedSource.source;
        const limit = parsed.data.limit
            ?? EXTERNAL_SESSIONS_INVOCATION_POLICY.listCandidates.maxItems;
        const startedAtMs = Date.now();
        const startMemory = process.memoryUsage();
        const providerOps = validatedSource.providerOps;
        if (!providerOps.listCandidates) {
            return externalSessionsError('agent_unavailable', 'candidates_list_not_supported') satisfies ExternalSessionsCandidatesListResponse;
        }
        if (searchTarget === 'content' && providerOps.contentSearch !== true) {
            return { ok: true, candidates: [], nextCursor: null, contentCoverage: 'unsupported' };
        }
        const currentAgent = validatedSource.currentAgent;
        const runCandidateQuery = () => executeExternalSessionCandidateQuery({
            activeServerDir: options.cloudRead ? null : configuration.activeServerDir,
            agentIdentity: currentAgent.identity,
            agentSourceCustody: validatedSource.agentSourceCustody,
            source,
            ...(cursor ? { cursor } : {}),
            limit,
            ...(searchTerm ? { searchTerm } : {}),
            ...(searchMode ? { searchMode } : {}),
            ...(searchTarget ? { searchTarget } : {}),
            ...(includeThreads ? { includeThreads } : {}),
            ...(options.signal ? { signal: options.signal } : {}),
            listCandidates: async (request) => await providerOps.listCandidates!({
                source,
                ...request,
                ...(options.signal ? { signal: options.signal } : {}),
                ...(options.deadlineAtMs === undefined ? {} : { deadlineAtMs: options.deadlineAtMs }),
                ...(scanDeadlineAtMs === undefined ? {} : { scanDeadlineAtMs }),
            }),
            ...(providerOps.hydrateCandidates ? {
                hydrateCandidates: async (candidates) => await providerOps.hydrateCandidates!({
                    source, candidates,
                    ...(options.signal ? { signal: options.signal } : {}),
                    ...(options.deadlineAtMs === undefined ? {} : { deadlineAtMs: options.deadlineAtMs }),
                }),
            } : {}),
        });
        /**
         * The destructive-capability fact belongs to this one listing request:
         * the host lifecycle scopes the query so the answer comes from the
         * connection(s) that actually served these rows, never from a previous
         * request.
         */
        const listing = validatedSource.candidateLifecycle
            ? await validatedSource.candidateLifecycle.runListingRequest(runCandidateQuery)
            : { value: await runCandidateQuery(), negotiatedDeleteSupport: false };
        const res = listing.value;
        const credentials = options.cloudRead ? options.cloudRead.credentials : await readStoredCredentials().catch(() => null);
        if (!credentials) {
            return externalSessionsError('agent_unavailable', 'not_authenticated') satisfies ExternalSessionsCandidatesListResponse;
        }
        const sourceKeyOwner = validatedSource.sourceKeyOwner;
        const qualifiedIdentity = buildLinkedExternalSessionQualifiedIdentityV1({
            agent: currentAgent.identity,
            sourceKind: source.kind,
        });
        const autoLinkPolicyScopeV1 = {
            qualifiedIdentity,
            sourcePolicyId: deriveExternalSessionsAutoLinkSourcePolicyIdV1({
                machineId: parsed.data.machineId,
                qualifiedIdentity,
                canonicalResolvedSourceKey: sourceKeyOwner.sourceKey,
            }),
        };
        const annotationResult = await annotateExternalSessionCandidates({
            credentials,
            machineId: parsed.data.machineId,
            agentId,
            source,
            candidates: res.candidates,
            sourceKeyOwner,
            ...(options.cloudRead?.accountEncryptionCurrentness
                ? { accountEncryptionCurrentness: options.cloudRead.accountEncryptionCurrentness }
                : {}),
            ...(options.signal ? { signal: options.signal } : {}),
        });
        logger.debug('[externalSessions.actions.candidates] list finished', {
            agentId,
            elapsedMs: Date.now() - startedAtMs,
            searchTermLength: typeof searchTerm === 'string' ? searchTerm.trim().length : 0,
            searchMode: searchMode ?? 'default',
            cursorPresent: Boolean(cursor),
            limit,
            returnedCandidates: annotationResult.candidates.length,
            hasNextCursor: Boolean(res.nextCursor),
            searchIncomplete: Boolean(res.searchIncomplete),
            annotationsIncomplete: annotationResult.annotationsIncomplete,
            heapDeltaBytes: process.memoryUsage().heapUsed - startMemory.heapUsed,
            rssBytes: process.memoryUsage().rss,
        });
        /**
         * The occurrence's lifecycle owns both the destructive capability
         * advertised for this listing and the effect invoked by delete.
         */
        const capabilities = listing.negotiatedDeleteSupport
            ? { deleteCandidate: true as const }
            : null;
        return {
            ok: true,
            candidates: [...annotationResult.candidates],
            nextCursor: res.nextCursor,
            ...(capabilities ? { capabilities } : {}),
            ...(res.searchIncomplete ? { searchIncomplete: true } : {}),
            ...(res.contentCoverage ? { contentCoverage: res.contentCoverage } : {}),
            ...(annotationResult.annotationsIncomplete ? { annotationsIncomplete: true } : {}),
            autoLinkPolicyScopeV1,
        } satisfies ExternalSessionsCandidatesListResponse;
    } catch (error) {
        /**
         * A dead continuation is a listing outcome, not a request error: the only
         * recovery is to drop it and rebuild from the root, so answering with a
         * retryable-looking failure would leave the caller re-sending a cursor that
         * can never resolve. It is reported as an empty typed reset instead, which
         * keeps the rows the caller already has while telling it to start over.
         */
        if (isExternalSessionCandidateIndexCursorResetError(error)) {
            return {
                ok: true,
                candidates: [],
                nextCursor: null,
                cursorReset: true,
            } satisfies ExternalSessionsCandidatesListResponse;
        }
        if (parseActionExecuteFailure(error)) throw error;
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionsCandidatesListResponse;
        return internalErrorResponse(
            'external_sessions_candidates_list',
            error,
            'external_sessions_candidates_list_failed',
        ) satisfies ExternalSessionsCandidatesListResponse;
    }
}

export async function executeExternalSessionLinkEnsureAction(
    raw: unknown,
    options: Readonly<{
        expectedSourceKey?: string;
        shouldCommit?: () => boolean;
        indexedTagLookupProof?: ExternalSessionIndexedTagLookupProof;
        requireIndexedTagLookup?: boolean;
        signal?: AbortSignal;
        deadlineAtMs?: number;
        cloudRead?: ExternalSessionCloudReadScope;
        admittedMachineId?: string;
    }> = {},
): Promise<ExternalSessionLinkEnsureResponse> {
    const parsed = ExternalSessionLinkEnsureRequestSchema.safeParse(raw);
    if (!parsed.success) return externalSessionsError('invalid_request') satisfies ExternalSessionLinkEnsureResponse;
    const { retainedSessionId } = parsed.data;
    if (retainedSessionId !== undefined
        && (options.cloudRead || options.admittedMachineId !== parsed.data.machineId)) {
        return externalSessionsError('invalid_request', 'machine_mismatch');
    }
    const retainedCredentials = retainedSessionId === undefined ? null : await readStoredCredentials().catch(() => null);
    if (retainedSessionId !== undefined && !retainedCredentials) {
        return externalSessionsError('agent_unavailable', 'not_authenticated');
    }
    let validatedSource: Awaited<ReturnType<typeof validateExternalMachineSource>>;
    try {
        validatedSource = await validateExternalMachineSource({
            agentId: parsed.data.agentId,
            source: parsed.data.source,
            env: process.env,
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.cloudRead ? { cloudRead: options.cloudRead } : {}),
            ...(retainedSessionId !== undefined && retainedCredentials ? { retainedNative: {
                sessionId: retainedSessionId,
                machineId: parsed.data.machineId,
                remoteSessionId: parsed.data.remoteSessionId,
                credentials: retainedCredentials,
                signal: options.signal,
                deadlineAtMs: options.deadlineAtMs,
            } } : {}),
        });
    } catch (error) {
        if (parseActionExecuteFailure(error)) throw error;
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionLinkEnsureResponse;
        return internalErrorResponse(
            'external_session_link_ensure.validate_source',
            error,
            'external_session_link_ensure_failed',
        ) satisfies ExternalSessionLinkEnsureResponse;
    }
    if (!validatedSource.ok) {
        return externalSessionsError(validatedSource.errorCode ?? 'invalid_request', validatedSource.error) satisfies ExternalSessionLinkEnsureResponse;
    }

    const credentials = retainedCredentials ?? options.cloudRead?.credentials ?? await readStoredCredentials().catch(() => null);
    if (!credentials) {
        return externalSessionsError('agent_unavailable', 'not_authenticated') satisfies ExternalSessionLinkEnsureResponse;
    }

    try {
        const res = await ensureExternalSessionLink({
            credentials,
            ...(options.cloudRead ? { accountEncryptionCurrentness: options.cloudRead.accountEncryptionCurrentness } : {}),
            machineId: parsed.data.machineId,
            retainedSessionId,
            retainedNativeSession: validatedSource.retainedNativeSession,
            agentId: parsed.data.agentId,
            remoteSessionId: parsed.data.remoteSessionId,
            linkData: parsed.data.linkData,
            runtimeDescriptor: parsed.data.runtimeDescriptorV1,
            sourceDates: parsed.data.sourceDates,
            titleHint: parsed.data.titleHint && shortenExternalSessionTitle(parsed.data.titleHint),
            directoryHint: parsed.data.directoryHint,
            source: validatedSource.source,
            ...(options.expectedSourceKey !== undefined
                ? { expectedSourceKey: options.expectedSourceKey }
                : {}),
            ...(options.shouldCommit
                ? { shouldCommit: options.shouldCommit }
                : {}),
            ...(options.indexedTagLookupProof
                ? { indexedTagLookupProof: options.indexedTagLookupProof }
                : {}),
            ...(options.cloudRead || options.requireIndexedTagLookup === true
                ? { requireIndexedTagLookup: true }
                : {}),
            ...(options.signal ? { signal: options.signal } : {}),
            ...(options.deadlineAtMs !== undefined
                ? { deadlineAtMs: options.deadlineAtMs }
                : {}),
        }, {
            resolveExternalSessionProviderOps: async () => validatedSource.providerOps,
            resolveCurrentAgent: async () => validatedSource.currentAgent,
            resolveSourceKeyOwner: async (_agentId, source) => {
                const sourceKey = validatedSource.sourceKeyOwner.resolveSourceKey(source);
                if (!sourceKey) return null;
                return sourceKey === validatedSource.sourceKeyOwner.sourceKey
                    ? validatedSource.sourceKeyOwner
                    : Object.freeze({
                        ...validatedSource.sourceKeyOwner,
                        sourceKey,
                    });
            },
        });
        return { ok: true, sessionId: res.sessionId, created: res.created } satisfies ExternalSessionLinkEnsureResponse;
    } catch (error) {
        if (parseActionExecuteFailure(error)) throw error;
        if (parsed.data.retainedSessionId !== undefined && isExternalSessionProviderFailureError(error)
            && error.code === 'candidate_not_found') {
            return externalSessionsError('invalid_request', 'native_transcript_missing');
        }
        const corridorFailure = mapExternalSessionCorridorFailureToExternalSessionsError(error);
        if (corridorFailure) return corridorFailure satisfies ExternalSessionLinkEnsureResponse;
        return internalErrorResponse(
            'external_session_link_ensure',
            error,
            'external_session_link_ensure_failed',
        ) satisfies ExternalSessionLinkEnsureResponse;
    }
}

/**
 * Delete one Agent-owned session a resume-only listing surfaced. The Happier
 * Session store is never touched here: the request addresses the Agent's own
 * record through the occurrence-bound lifecycle for that source.
 */
export async function executeExternalSessionCandidateDeleteAction(
    raw: unknown,
    options: Readonly<{ signal?: AbortSignal }> = {},
): Promise<ExternalSessionCandidateDeleteResponse> {
    const parsed = ExternalSessionCandidateDeleteRequestSchema.safeParse(raw);
    if (!parsed.success) return externalSessionsError('invalid_request') satisfies ExternalSessionCandidateDeleteResponse;
    try {
        const validatedSource = await validateExternalMachineSource({
            agentId: parsed.data.agentId,
            source: parsed.data.source,
            env: process.env,
        });
        if (!validatedSource.ok) {
            return externalSessionsError(
                validatedSource.errorCode ?? 'invalid_request',
                validatedSource.error,
            ) satisfies ExternalSessionCandidateDeleteResponse;
        }
        const lifecycle = validatedSource.candidateLifecycle;
        if (!lifecycle) {
            return externalSessionsError(
                'agent_unavailable',
                'candidate_delete_not_supported',
            ) satisfies ExternalSessionCandidateDeleteResponse;
        }
        const result = await lifecycle.deleteCandidate({
            source: validatedSource.source,
            // The listing handed out opaque Agent bytes; deletion addresses the
            // same record, so the identifier crosses unchanged.
            remoteSessionId: parsed.data.remoteSessionId,
            ...(options.signal ? { signal: options.signal } : {}),
        });
        if (!result.ok) {
            throw new ExternalSessionProviderFailureError({
                code: result.code,
                message: result.message ?? result.code,
                operation: 'deleteCandidate',
            });
        }
        return { ok: true, deleted: true } satisfies ExternalSessionCandidateDeleteResponse;
    } catch (error) {
        const providerFailure = mapExternalSessionProviderFailureToExternalSessionsError(error);
        if (providerFailure) return providerFailure satisfies ExternalSessionCandidateDeleteResponse;
        return internalErrorResponse(
            'external_session_candidate_delete',
            error,
            'external_session_candidate_delete_failed',
        ) satisfies ExternalSessionCandidateDeleteResponse;
    }
}
