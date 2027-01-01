import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    invalidateConditionalHttpCacheForScope,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    runCoalescedConditionalHttpRequest,
    writeConditionalHttpCache,
    type ResolvedHttpConditionalScope,
} from '@/sync/api/httpConditionalCache';
import { serverFetch } from '@/sync/http/client';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import { HappyError } from '@/utils/errors/errors';
import { readTransientAvailabilityFailure } from '@/utils/errors/transientAvailability';
import { CreateOrUpdateSessionOrganizationFolderResponseSchema, CreateOrUpdateSessionOrganizationTagResponseSchema, DeleteSessionOrganizationLabelResponseSchema, DeleteSessionOrganizationFolderResponseSchema, DeleteSessionOrganizationTagResponseSchema, ImportLegacySessionOrganizationRequestSchema, ImportLegacySessionOrganizationResponseSchema, MoveSessionFolderAssignmentsResponseSchema, ReorderSessionOrganizationResponseSchema, SessionFolderAssignmentListResponseSchema, UpsertSessionOrganizationLabelResponseSchema, type SessionOrganizationFolderWriteRequest, type CreateOrUpdateSessionOrganizationFolderResponse, type CreateOrUpdateSessionOrganizationTagRequest, type CreateOrUpdateSessionOrganizationTagResponse, type DeleteSessionOrganizationFolderRequest, type DeleteSessionOrganizationFolderResponse, type DeleteSessionOrganizationLabelRequest, type DeleteSessionOrganizationLabelResponse, type DeleteSessionOrganizationTagRequest, type DeleteSessionOrganizationTagResponse, type ImportLegacySessionOrganizationRequest, type ImportLegacySessionOrganizationResponse, type MoveSessionFolderAssignmentsRequest, type MoveSessionFolderAssignmentsResponse, type ReorderSessionOrganizationRequest, type ReorderSessionOrganizationResponse, type SessionFolderAssignmentListResponse, type UpsertSessionOrganizationLabelRequest, type UpsertSessionOrganizationLabelResponse } from '@happier-dev/protocol/sessions/organization/mutations';
import { SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION, SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS, SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { SessionOrganizationSnapshotRequestSchema, SessionOrganizationSnapshotResponseSchema, type SessionOrganizationSnapshotRequest, type SessionOrganizationSnapshotResponse } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1, SessionOrganizationBatchRequestV1Schema, SessionOrganizationBatchResponseV1Schema, readSessionOrganizationBatchResponseV1, type SessionOrganizationBatchRequestV1, type SessionOrganizationBatchResponseV1 } from '@happier-dev/protocol/sessions/organization/batch';
import type { z } from 'zod/mini';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { projectConfirmedActionHttpRefusal } from '@happier-dev/protocol/actions/executor/actionFailureEnvelope';
import { SetSessionAppearanceRequestSchema, SetSessionAppearanceResponseSchema, type SetSessionAppearanceRequest, type SetSessionAppearanceResponse } from '@happier-dev/protocol/sessions/organization/appearances';

const SESSION_ORGANIZATION_ROUTE = '/v2/session-organization';
const SESSION_ORGANIZATION_CACHE_NAMESPACE = 'session-organization-v2';

function resolveSessionOrganizationConditionalScope(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: object;
}>): ResolvedHttpConditionalScope {
    const endpointUrl = normalizeServerUrl(params.serverUrl);
    return resolveHttpConditionalScope({
        namespace: SESSION_ORGANIZATION_CACHE_NAMESPACE,
        token: params.credentials.token,
        credentials: params.credentials,
        ...(endpointUrl ? { endpointUrl } : {}),
        ...(params.requestAtEndpoint ? { request: params.requestAtEndpoint } : {}),
    });
}

function normalizeServerUrl(serverUrl: string | null | undefined): string {
    return String(serverUrl ?? '').trim().replace(/\/+$/, '');
}

function buildServerScopedPath(serverUrl: string | null | undefined, path: string): string {
    const base = normalizeServerUrl(serverUrl);
    if (!base) return path;
    return `${base}${path.startsWith('/') ? path : `/${path}`}`;
}

function authHeaders(credentials: AuthCredentials): Record<string, string> {
    return {
        Authorization: `Bearer ${credentials.token}`,
        'Content-Type': 'application/json',
    };
}

async function readJsonBody(response: Response): Promise<unknown> {
    try {
        return await response.json();
    } catch {
        return null;
    }
}

const sessionOrganizationSnapshotAnswer = answerReader(SessionOrganizationSnapshotResponseSchema);

function parseJsonBody<T>(raw: unknown, schema: Pick<z.ZodMiniType<T>, 'safeParse'>, fallbackMessage: string): T {
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
        throw new HappyError(fallbackMessage, false);
    }
    return parsed.data;
}

function readErrorMessage(raw: unknown, fallbackMessage: string): string {
    if (raw && typeof raw === 'object' && typeof (raw as { error?: unknown }).error === 'string') {
        return (raw as { error: string }).error;
    }
    return fallbackMessage;
}

async function parseJsonResponse<T>(response: Response, schema: z.ZodMiniType<T>, fallbackMessage: string, typedBadRequest?: string): Promise<T> {
    const raw = await readJsonBody(response);
    if (!response.ok) {
        const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, raw);
        if (scopeDenial) throw new HappyError(scopeDenial.error, false, {
            code: scopeDenial.errorCode, status: response.status,
            details: scopeDenial.details, failureCause: scopeDenial.failureCause, requestId: scopeDenial.requestId,
        });
        const message = readErrorMessage(raw, fallbackMessage);
        const transient = readTransientAvailabilityFailure(message);
        if (transient) {
            const refusal = projectConfirmedActionHttpRefusal(
                { ok: false, errorCode: transient.code, error: transient.code }, response.status, raw);
            throw new HappyError(refusal.error, true, { ...refusal, code: refusal.errorCode, status: response.status });
        }
        if (response.status === 503) {
            throw new HappyError(message, true, { code: 'service_unavailable', status: response.status });
        }
        const refusal = response.status === 400 && message === typedBadRequest
            ? { code: typedBadRequest, status: response.status }
            : undefined;
        throw new HappyError(message, false, refusal);
    }
    return parseJsonBody(raw, schema, fallbackMessage);
}

function looksLikeMissingSessionOrganizationRoute(status: number, raw: unknown): boolean {
    if (status === 405 || status === 501) return true;
    if (status !== 404 || !raw || typeof raw !== 'object') return false;
    const record = raw as Record<string, unknown>;
    const error = typeof record.error === 'string' ? record.error : '';
    const path = typeof record.path === 'string' ? record.path : '';
    const message = typeof record.message === 'string' ? record.message : '';
    return error === 'Not found'
        && (
            (path === '' && message === '')
            || path.includes(SESSION_ORGANIZATION_ROUTE)
            || message.includes(SESSION_ORGANIZATION_ROUTE)
        );
}

function emptySessionOrganizationSnapshotResponse(): SessionOrganizationSnapshotResponse {
    return SessionOrganizationSnapshotResponseSchema.parse({
        snapshot: {
            schemaVersion: SESSION_ORGANIZATION_SNAPSHOT_VERSION,
            version: 0,
            pins: [],
            folders: [],
            folderAssignments: [],
            tags: [],
            tagAssignments: [],
            orderEntries: [],
            labels: [],
        },
    });
}

async function fetchSessionOrganizationRoute(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    path: string;
    init: RequestInit;
}>): Promise<Response> {
    const dispatch = async (): Promise<Response> => {
        if (params.requestAtEndpoint) {
            return await params.requestAtEndpoint(params.path, params.init);
        }
        const serverUrl = normalizeServerUrl(params.serverUrl);
        if (serverUrl) {
            return runtimeFetchWithServerReachability({
                serverUrl,
                token: params.credentials.token,
                url: buildServerScopedPath(serverUrl, params.path),
                init: params.init,
            });
        }
        return serverFetch(params.path, params.init, { includeAuth: false });
    };
    const method = (params.init.method ?? 'GET').toUpperCase();
    if (method !== 'GET' && method !== 'HEAD') {
        const scope = resolveSessionOrganizationConditionalScope(params);
        invalidateConditionalHttpCacheForScope(scope);
        try {
            return await dispatch();
        } finally {
            invalidateConditionalHttpCacheForScope(scope);
        }
    }
    return await dispatch();
}

function appendBooleanParam(params: URLSearchParams, key: string, value: boolean | undefined): void {
    if (typeof value === 'boolean') {
        params.set(key, String(value));
    }
}

function appendArrayParam(params: URLSearchParams, key: string, values: readonly string[] | undefined): void {
    if (values && values.length > 0) {
        params.set(key, values.join(','));
    }
}

export function buildSessionOrganizationSnapshotQuery(request: Partial<SessionOrganizationSnapshotRequest> | undefined): string {
    request ??= {};
    SessionOrganizationSnapshotRequestSchema.parse(request);
    const params = new URLSearchParams();
    params.set('projectionVersion', String(SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION));
    appendBooleanParam(params, 'includeFolders', request.includeFolders);
    appendBooleanParam(params, 'includeTags', request.includeTags);
    appendBooleanParam(params, 'includeLabels', request.includeLabels);
    appendBooleanParam(params, 'includeSessionAppearances', request.includeSessionAppearances);
    appendBooleanParam(params, 'includeAllFolderAssignments', request.includeAllFolderAssignments);
    appendBooleanParam(params, 'includeAllTagAssignments', request.includeAllTagAssignments);
    appendBooleanParam(params, 'includeAttentionStandings', request.includeAttentionStandings);
    appendBooleanParam(params, 'includeAttentionReminderTimes', request.includeAttentionReminderTimes);
    appendArrayParam(params, 'assignmentSessionIds', request.assignmentSessionIds);
    appendArrayParam(params, 'assignmentEntityIds', request.assignmentEntityIds);
    if (request.entityKind !== undefined) params.set('entityKind', request.entityKind);
    appendArrayParam(params, 'folderIds', request.folderIds);
    appendArrayParam(params, 'tagIds', request.tagIds);
    if (request.orderScopes && request.orderScopes.length > 0) {
        params.set('orderScopes', JSON.stringify(request.orderScopes));
    }
    const query = params.toString();
    return query ? `?${query}` : '';
}

export async function fetchSessionOrganizationSnapshot(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request?: Partial<SessionOrganizationSnapshotRequest>;
    /** Transport admission only: missing-route compatibility data is not an observed snapshot. */
    onSnapshotReceived?: () => void;
}>): Promise<SessionOrganizationSnapshotResponse> {
    const path = `${SESSION_ORGANIZATION_ROUTE}${buildSessionOrganizationSnapshotQuery(params.request)}`;
    const scope = resolveSessionOrganizationConditionalScope(params);
    const cacheKey = buildHttpConditionalCacheKey(scope, path);
    const execute = async (
        isCurrent: () => boolean,
    ): Promise<Readonly<{ response: SessionOrganizationSnapshotResponse; observed: boolean }>> => {
        const cached = readConditionalHttpCache<SessionOrganizationSnapshotResponse>(cacheKey);
        const response = await fetchSessionOrganizationRoute({
            credentials: params.credentials,
            serverUrl: params.serverUrl,
            requestAtEndpoint: params.requestAtEndpoint,
            path,
            init: {
                headers: {
                    ...authHeaders(params.credentials),
                    ...(cached ? { 'If-None-Match': cached.etag } : {}),
                },
            },
        });
        if (response.status === 304) {
            if (cached) {
                const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                if (isCurrent() && nextEtag !== cached.etag) {
                    writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                }
                return { response: cached.value, observed: true };
            }
            deleteConditionalHttpCacheEntry(cacheKey);
            throw new HappyError('Failed to fetch session organization snapshot', false);
        }
        const raw = await readJsonBody(response);
        if (!response.ok) {
            if (response.status === 401 || response.status === 403) {
                invalidateConditionalHttpCacheForScope(scope);
            } else if (isCurrent() && response.status === 404) {
                writeConditionalHttpCache(scope, cacheKey, null);
            }
            if (looksLikeMissingSessionOrganizationRoute(response.status, raw)) {
                return { response: emptySessionOrganizationSnapshotResponse(), observed: false };
            }
            throw new HappyError(readErrorMessage(raw, 'Failed to fetch session organization snapshot'), false);
        }
        const parsed = parseJsonBody(raw, sessionOrganizationSnapshotAnswer, 'Failed to fetch session organization snapshot');
        const etag = response.headers?.get?.('etag')?.trim();
        if (isCurrent()) {
            writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
        }
        return { response: parsed, observed: true };
    };
    const settled = await runCoalescedConditionalHttpRequest(
        cacheKey,
        (_sharedSignal, isCurrent) => execute(isCurrent),
        undefined,
        params.requestAtEndpoint ? { fresh: true } : undefined,
    );
    if (settled.observed) params.onSnapshotReceived?.();
    return settled.response;
}

export async function importLegacySessionOrganization(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: ImportLegacySessionOrganizationRequest;
}>): Promise<ImportLegacySessionOrganizationResponse> {
    const request = ImportLegacySessionOrganizationRequestSchema.parse(params.request);
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/import`,
        init: {
            method: 'POST',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(request),
        },
    });
    return parseJsonResponse(response, ImportLegacySessionOrganizationResponseSchema, 'Failed to import legacy session organization');
}

/**
 * The one organization mutation route: every pin, attention standing, tag and folder edit names a
 * list of Sessions (Workflow ids for a Workflow folder op). Each entity reports its own result in
 * request order; only a route-level failure throws.
 */
export async function applySessionOrganizationBatch(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: SessionOrganizationBatchRequestV1;
}>): Promise<SessionOrganizationBatchResponseV1> {
    const request = SessionOrganizationBatchRequestV1Schema.parse(params.request);
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: SESSION_ORGANIZATION_BATCH_HTTP_PATH_V1,
        init: {
            method: 'POST',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(request),
        },
    });
    const fallbackMessage = 'Failed to update session organization';
    const parsed = readSessionOrganizationBatchResponseV1(request.sessionIds,
        await parseJsonResponse(response, SessionOrganizationBatchResponseV1Schema, fallbackMessage));
    if (!parsed) throw new HappyError(fallbackMessage, false);
    return parsed;
}

export async function setSessionAppearance(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    sessionId: string;
    request: SetSessionAppearanceRequest;
}>): Promise<SetSessionAppearanceResponse> {
    const request = SetSessionAppearanceRequestSchema.parse(params.request);
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/appearances/${encodeURIComponent(params.sessionId)}`,
        init: { method: 'PUT', headers: authHeaders(params.credentials), body: JSON.stringify(request) },
    });
    return parseJsonResponse(response, SetSessionAppearanceResponseSchema, 'Failed to set session appearance');
}

export async function reorderSessionOrganization(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: ReorderSessionOrganizationRequest;
}>): Promise<ReorderSessionOrganizationResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/order`,
        requestAtEndpoint: params.requestAtEndpoint,
        init: {
            method: 'PUT',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, ReorderSessionOrganizationResponseSchema, 'Failed to reorder session organization');
}

export async function upsertSessionOrganizationFolder(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: SessionOrganizationFolderWriteRequest;
}>): Promise<CreateOrUpdateSessionOrganizationFolderResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/folders`,
        requestAtEndpoint: params.requestAtEndpoint,
        init: {
            method: 'POST',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, CreateOrUpdateSessionOrganizationFolderResponseSchema, 'Failed to save session folder', 'invalid-parent-folder');
}

export async function deleteSessionOrganizationFolder(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: DeleteSessionOrganizationFolderRequest;
}>): Promise<DeleteSessionOrganizationFolderResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/folders/${encodeURIComponent(params.request.folderId)}`,
        requestAtEndpoint: params.requestAtEndpoint,
        init: {
            method: 'DELETE',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, DeleteSessionOrganizationFolderResponseSchema, 'Failed to delete session folder');
}

export async function moveSessionFolderAssignments(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    request: MoveSessionFolderAssignmentsRequest;
}>): Promise<MoveSessionFolderAssignmentsResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/folder-assignments/move`,
        init: {
            method: 'POST',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, MoveSessionFolderAssignmentsResponseSchema, 'Failed to move session folder assignments');
}

export async function fetchSessionFolderAssignmentsForSessions(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    sessionIds: readonly string[];
}>): Promise<SessionFolderAssignmentListResponse> {
    if (params.sessionIds.length === 0) return { assignments: [] };
    const assignments: SessionFolderAssignmentListResponse['assignments'] = [];
    const scope = resolveSessionOrganizationConditionalScope(params);
    for (let index = 0; index < params.sessionIds.length; index += SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) {
        const chunk = params.sessionIds.slice(index, index + SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS);
        const path = `${SESSION_ORGANIZATION_ROUTE}${buildSessionOrganizationSnapshotQuery({
            includeFolders: false,
            includeTags: false,
            includeLabels: false,
            assignmentSessionIds: chunk,
        })}`;
        const cacheKey = buildHttpConditionalCacheKey(scope, path);
        const chunkResult = await runCoalescedConditionalHttpRequest(cacheKey, async (_sharedSignal, isCurrent) => {
            const cached = readConditionalHttpCache<SessionOrganizationSnapshotResponse>(cacheKey);
            const response = await fetchSessionOrganizationRoute({
                credentials: params.credentials,
                serverUrl: params.serverUrl,
                path,
                init: {
                    headers: {
                        ...authHeaders(params.credentials),
                        ...(cached ? { 'If-None-Match': cached.etag } : {}),
                    },
                },
            });
            if (response.status === 304) {
                if (cached) {
                    const nextEtag = response.headers?.get?.('etag')?.trim() || cached.etag;
                    if (isCurrent() && nextEtag !== cached.etag) {
                        writeConditionalHttpCache(scope, cacheKey, { etag: nextEtag, value: cached.value });
                    }
                    return { missing: false as const, parsed: cached.value };
                }
                deleteConditionalHttpCacheEntry(cacheKey);
                throw new HappyError('Failed to fetch session organization snapshot', false);
            }
            const raw = await readJsonBody(response);
            if (!response.ok) {
                if (response.status === 401 || response.status === 403) {
                    invalidateConditionalHttpCacheForScope(scope);
                } else if (isCurrent() && response.status === 404) {
                    writeConditionalHttpCache(scope, cacheKey, null);
                }
                if (looksLikeMissingSessionOrganizationRoute(response.status, raw)) {
                    return { missing: true as const };
                }
                throw new HappyError(readErrorMessage(raw, 'Failed to fetch session organization snapshot'), false);
            }
            const parsed = parseJsonBody(raw, sessionOrganizationSnapshotAnswer, 'Failed to fetch session organization snapshot');
            const etag = response.headers?.get?.('etag')?.trim();
            if (isCurrent()) {
                writeConditionalHttpCache(scope, cacheKey, etag ? { etag, value: parsed } : null);
            }
            return { missing: false as const, parsed };
        });
        if (chunkResult.missing) return { assignments: [] };
        assignments.push(...chunkResult.parsed.snapshot.folderAssignments);
    }
    return SessionFolderAssignmentListResponseSchema.parse({ assignments });
}

export async function upsertSessionOrganizationTag(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: CreateOrUpdateSessionOrganizationTagRequest;
}>): Promise<CreateOrUpdateSessionOrganizationTagResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/tags`,
        requestAtEndpoint: params.requestAtEndpoint,
        init: {
            method: 'POST',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, CreateOrUpdateSessionOrganizationTagResponseSchema, 'Failed to save session tag');
}

export async function deleteSessionOrganizationTag(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: DeleteSessionOrganizationTagRequest;
}>): Promise<DeleteSessionOrganizationTagResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/tags/${encodeURIComponent(params.request.tagId)}`,
        requestAtEndpoint: params.requestAtEndpoint,
        init: {
            method: 'DELETE',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, DeleteSessionOrganizationTagResponseSchema, 'Failed to delete session tag');
}

export async function upsertSessionOrganizationLabel(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: UpsertSessionOrganizationLabelRequest;
}>): Promise<UpsertSessionOrganizationLabelResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/labels`,
        init: {
            method: 'POST',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, UpsertSessionOrganizationLabelResponseSchema, 'Failed to save session organization label');
}

export async function deleteSessionOrganizationLabel(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    request: DeleteSessionOrganizationLabelRequest;
}>): Promise<DeleteSessionOrganizationLabelResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/labels`,
        init: {
            method: 'DELETE',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, DeleteSessionOrganizationLabelResponseSchema, 'Failed to delete session organization label');
}
