import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { SetWorkflowFolderAssignmentResponseV1Schema } from '@happier-dev/protocol/sessions/organization/mutations';
import { serverFetch } from '@/sync/http/client';
import { runtimeFetchWithServerReachability } from '@/sync/runtime/connectivity/serverReachabilityRuntimeFetch';
import { HappyError } from '@/utils/errors/errors';
import { CreateOrUpdateSessionOrganizationFolderResponseSchema, CreateOrUpdateSessionOrganizationTagResponseSchema, DeleteSessionOrganizationLabelResponseSchema, DeleteSessionOrganizationFolderResponseSchema, DeleteSessionOrganizationTagResponseSchema, ImportLegacySessionOrganizationRequestSchema, ImportLegacySessionOrganizationResponseSchema, MoveSessionFolderAssignmentsResponseSchema, ReorderSessionOrganizationResponseSchema, SessionFolderAssignmentListResponseSchema, SetSessionFolderAssignmentResponseSchema, SetSessionPinResponseSchema, SetSessionTagAssignmentsResponseSchema, UpsertSessionOrganizationLabelResponseSchema, type CreateOrUpdateSessionOrganizationFolderRequest, type CreateOrUpdateSessionOrganizationFolderResponse, type CreateOrUpdateSessionOrganizationTagRequest, type CreateOrUpdateSessionOrganizationTagResponse, type DeleteSessionOrganizationFolderRequest, type DeleteSessionOrganizationFolderResponse, type DeleteSessionOrganizationLabelRequest, type DeleteSessionOrganizationLabelResponse, type DeleteSessionOrganizationTagRequest, type DeleteSessionOrganizationTagResponse, type ImportLegacySessionOrganizationRequest, type ImportLegacySessionOrganizationResponse, type MoveSessionFolderAssignmentsRequest, type MoveSessionFolderAssignmentsResponse, type ReorderSessionOrganizationRequest, type ReorderSessionOrganizationResponse, type SessionFolderAssignmentListResponse, type SetSessionFolderAssignmentRequest, type SetSessionFolderAssignmentResponse, type SetSessionPinRequest, type SetSessionPinResponse, type MutateSessionTagAssignmentsRequest, type SetSessionTagAssignmentsResponse, type UpsertSessionOrganizationLabelRequest, type UpsertSessionOrganizationLabelResponse } from '@happier-dev/protocol/sessions/organization/mutations';
import { SESSION_ORGANIZATION_CURRENT_PROJECTION_VERSION, SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS, SESSION_ORGANIZATION_SNAPSHOT_VERSION } from '@happier-dev/protocol/sessions/organization/constants';
import { SessionOrganizationSnapshotRequestSchema, SessionOrganizationSnapshotResponseSchema, type SessionOrganizationSnapshotRequest, type SessionOrganizationSnapshotResponse } from '@happier-dev/protocol/sessions/organization/snapshot';
import { SESSION_ATTENTION_CHANGED, SetSessionAttentionStandingResponseSchema, type SetSessionAttentionStandingRequest, type SetSessionAttentionStandingResponse } from '@happier-dev/protocol/sessions/organization/standings';
import type { z } from 'zod/mini';
import { SetSessionPinRequestSchema } from '@happier-dev/protocol/sessions/organization/mutations';
import { readActionCredentialScopeDeniedHttpFailureV1 } from '@happier-dev/protocol/actions/externalActionApi';
import { SetSessionAppearanceRequestSchema, SetSessionAppearanceResponseSchema, type SetSessionAppearanceRequest, type SetSessionAppearanceResponse } from '@happier-dev/protocol/sessions/organization/appearances';

const SESSION_ORGANIZATION_ROUTE = '/v2/session-organization';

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

function parseJsonBody<T>(raw: unknown, schema: z.ZodMiniType<T>, fallbackMessage: string): T {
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

async function parseJsonResponse<T>(response: Response, schema: z.ZodMiniType<T>, fallbackMessage: string): Promise<T> {
    const raw = await readJsonBody(response);
    if (!response.ok) {
        const scopeDenial = readActionCredentialScopeDeniedHttpFailureV1(response.status, raw);
        if (scopeDenial) throw new HappyError(scopeDenial.error, false, { code: scopeDenial.errorCode, status: response.status });
        throw new HappyError(readErrorMessage(raw, fallbackMessage), false);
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
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}${buildSessionOrganizationSnapshotQuery(params.request)}`,
        init: { headers: authHeaders(params.credentials) },
    });
    const raw = await readJsonBody(response);
    if (!response.ok) {
        if (looksLikeMissingSessionOrganizationRoute(response.status, raw)) {
            return emptySessionOrganizationSnapshotResponse();
        }
        throw new HappyError(readErrorMessage(raw, 'Failed to fetch session organization snapshot'), false);
    }
    const parsed = parseJsonBody(raw, SessionOrganizationSnapshotResponseSchema, 'Failed to fetch session organization snapshot');
    params.onSnapshotReceived?.();
    return parsed;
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

export async function setSessionPin(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    sessionId: string;
    request: SetSessionPinRequest;
}>): Promise<SetSessionPinResponse> {
    const request = SetSessionPinRequestSchema.parse(params.request);
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/pins/${encodeURIComponent(params.sessionId)}`,
        init: {
            method: 'PUT',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(request),
        },
    });
    return parseJsonResponse(response, SetSessionPinResponseSchema, 'Failed to set session pin');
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

export async function setSessionAttentionStanding(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    sessionId: string;
    request: SetSessionAttentionStandingRequest;
}>): Promise<SetSessionAttentionStandingResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/attention-standings/${encodeURIComponent(params.sessionId)}`,
        init: {
            method: 'PUT',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    if (response.status === 409) {
        const raw = await readJsonBody(response);
        const error = readErrorMessage(raw, 'Failed to set session attention standing');
        throw new HappyError(error, false, {
            status: response.status,
            ...(error === SESSION_ATTENTION_CHANGED ? { code: SESSION_ATTENTION_CHANGED } : {}),
        });
    }
    return parseJsonResponse(response, SetSessionAttentionStandingResponseSchema, 'Failed to set session attention standing');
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
    request: CreateOrUpdateSessionOrganizationFolderRequest;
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
    return parseJsonResponse(response, CreateOrUpdateSessionOrganizationFolderResponseSchema, 'Failed to save session folder');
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

type FolderAssignmentTransport = Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    sessionId: string;
    request: SetSessionFolderAssignmentRequest;
}>;

export function setSessionFolderAssignment(params: FolderAssignmentTransport & Readonly<{
    request: SetSessionFolderAssignmentRequest & { entityKind?: 'session' };
}>): Promise<SetSessionFolderAssignmentResponse>;
export function setSessionFolderAssignment(params: FolderAssignmentTransport & Readonly<{
    request: SetSessionFolderAssignmentRequest & { entityKind: 'workflow' };
}>): Promise<z.infer<typeof SetWorkflowFolderAssignmentResponseV1Schema>>;
export async function setSessionFolderAssignment(params: FolderAssignmentTransport) {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        path: `${SESSION_ORGANIZATION_ROUTE}/folder-assignments/${encodeURIComponent(params.sessionId)}`,
        requestAtEndpoint: params.requestAtEndpoint,
        init: {
            method: 'PUT',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    if (params.request.entityKind === 'workflow') {
        return parseJsonResponse(response, SetWorkflowFolderAssignmentResponseV1Schema, 'Failed to set Workflow folder assignment');
    }
    return parseJsonResponse(response, SetSessionFolderAssignmentResponseSchema, 'Failed to set session folder assignment');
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
    for (let index = 0; index < params.sessionIds.length; index += SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS) {
        const chunk = params.sessionIds.slice(index, index + SESSION_ORGANIZATION_MAX_SCOPED_SNAPSHOT_IDS);
        const response = await fetchSessionOrganizationRoute({
            credentials: params.credentials,
            serverUrl: params.serverUrl,
            path: `${SESSION_ORGANIZATION_ROUTE}${buildSessionOrganizationSnapshotQuery({
                includeFolders: false,
                includeTags: false,
                includeLabels: false,
                assignmentSessionIds: chunk,
            })}`,
            init: { headers: authHeaders(params.credentials) },
        });
        const raw = await readJsonBody(response);
        if (!response.ok) {
            if (looksLikeMissingSessionOrganizationRoute(response.status, raw)) {
                return { assignments: [] };
            }
            throw new HappyError(readErrorMessage(raw, 'Failed to fetch session organization snapshot'), false);
        }
        const parsed = parseJsonBody(raw, SessionOrganizationSnapshotResponseSchema, 'Failed to fetch session organization snapshot');
        assignments.push(...parsed.snapshot.folderAssignments);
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

export async function setSessionTagAssignments(params: Readonly<{
    credentials: AuthCredentials;
    serverUrl?: string;
    requestAtEndpoint?: (path: string, init?: RequestInit) => Promise<Response>;
    sessionId: string;
    request: MutateSessionTagAssignmentsRequest;
}>): Promise<SetSessionTagAssignmentsResponse> {
    const response = await fetchSessionOrganizationRoute({
        credentials: params.credentials,
        serverUrl: params.serverUrl,
        requestAtEndpoint: params.requestAtEndpoint,
        path: `${SESSION_ORGANIZATION_ROUTE}/tag-assignments/${encodeURIComponent(params.sessionId)}`,
        init: {
            method: 'PUT',
            headers: authHeaders(params.credentials),
            body: JSON.stringify(params.request),
        },
    });
    return parseJsonResponse(response, SetSessionTagAssignmentsResponseSchema, 'Failed to set session tag assignments');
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
