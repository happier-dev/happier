import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { homeDomainReadError } from '@/sync/api/home/homeDomainHttpFailure';
import { isSessionTeamAuthenticationRefusalCode } from '@/sync/domains/session/sessionRouteHydrationState';
import type { ServerFetchOptions } from '@/sync/http/client';
import {
    buildHttpConditionalCacheKey,
    deleteConditionalHttpCacheEntry,
    readConditionalHttpCache,
    resolveHttpConditionalScope,
    writeConditionalHttpCache,
} from '@/sync/api/httpConditionalCache';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import { SessionListQueryResponseV1Schema, type SessionListQueryResponseV1 } from '@happier-dev/protocol/sessions/listing/response';
import { V2SessionListResponseSchema, V2SessionRecordSchema, V2SessionByIdNotFoundSchema, type V2SessionListResponse, type V2SessionRecord } from '@happier-dev/protocol/sessions/control/contract';
import { parseSessionRuntimeActivityProjectionFields } from '@happier-dev/protocol/sessions/runtime/activity/sessionRuntimeActivity';
import { buildSessionListServerQueryV1, type SessionListQueryV1 } from '@happier-dev/protocol/sessions/listing/query';

import { createNotAuthenticatedError } from '@/sync/runtime/connectivity/authErrors';
import {
    syncPerformanceTelemetry,
    type SyncPerformanceTelemetryFields,
} from '@/sync/runtime/syncPerformanceTelemetry';
import { HappyError } from '@/utils/errors/errors';

type SessionRequest = (path: string, init: RequestInit, options?: ServerFetchOptions) => Promise<Response>;
export type SessionListPageSource =
    | Readonly<{ kind: 'ordinary'; path: string; allowV1Fallback: boolean }>
    | Readonly<{ kind: 'query'; body: SessionListQueryV1; allowV1Fallback: false }>;

export const DEFAULT_SESSION_LIST_PATH = '/v2/sessions';

/**
 * The one answer to "which ordinary list resource does this read address".
 * Ordinary and archived reads address different resources. Cancellation belongs
 * to each acquisition's caller and is independent of this route selection.
 */
export function resolveSessionListRequestPath(params: Readonly<{
    source?: SessionListPageSource;
    sessionListPath?: string;
}>): string {
    const source = params.source;
    if (source?.kind === 'ordinary') {
        return source.path.trim() || DEFAULT_SESSION_LIST_PATH;
    }
    return typeof params.sessionListPath === 'string' && params.sessionListPath.trim().length > 0
        ? params.sessionListPath.trim()
        : DEFAULT_SESSION_LIST_PATH;
}
type SessionListRequestHeadersOptions = Readonly<{
    includeSessionListTiming?: boolean;
}>;
type ReadJsonSafeOptions = Readonly<{
    telemetryNamePrefix?: string;
    fields?: SyncPerformanceTelemetryFields;
    onResponseChars?: (responseChars: number) => void;
}>;

const V2_SESSIONS_SERVER_TIMING_FIELD_BY_NAME: Readonly<Record<string, string>> = {
    happier_v2_sessions_cursor: 'serverTimingCursorMs',
    happier_v2_sessions_query: 'serverTimingQueryMs',
    happier_v2_sessions_page: 'serverTimingPageMs',
    happier_v2_sessions_total: 'serverTimingTotalMs',
};

function buildSessionRequestHeaders(token: string, options?: SessionListRequestHeadersOptions): HeadersInit {
    const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
    };
    if (options?.includeSessionListTiming === true && syncPerformanceTelemetry.isEnabled()) {
        headers['X-Happier-Session-List-Timing'] = '1';
    }
    return headers;
}

async function readJsonSafe(response: Response, options?: ReadJsonSafeOptions): Promise<unknown> {
    try {
        if (!options?.telemetryNamePrefix) {
            return await response.json();
        }

        const bodyFields: Record<string, unknown> = { ...(options.fields ?? {}) };
        const text = await syncPerformanceTelemetry.measureAsync(
            `${options.telemetryNamePrefix}.responseBody`,
            bodyFields,
            async () => {
                const responseText = await response.text();
                const responseChars = responseText.length;
                bodyFields.responseChars = responseChars;
                options.onResponseChars?.(responseChars);
                return responseText;
            },
        );
        return syncPerformanceTelemetry.measure(
            `${options.telemetryNamePrefix}.responseJson`,
            bodyFields,
            () => JSON.parse(text),
        );
    } catch {
        return null;
    }
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Current access is an explicit authority projection, even when its payload is malformed.
 * List readers use this marker to fail closed instead of
 * retrying the same response through a released-shape fallback that has no way to preserve
 * or validate current access semantics.
 */
function hasCurrentSessionRecordMarker(value: unknown): boolean {
    return isRecord(value) && (
        Object.prototype.hasOwnProperty.call(value, 'effectiveAccess')
        || Object.prototype.hasOwnProperty.call(value, 'viewer')
        || value.metadataLayoutVersion === 1
        || Object.prototype.hasOwnProperty.call(value, 'ownerMetadata')
    );
}

function hasResponsibilityProjectionClaim(value: unknown): boolean {
    return isRecord(value) && (
        Object.prototype.hasOwnProperty.call(value, 'responsibleAccountId')
        || Object.prototype.hasOwnProperty.call(value, 'responsibleAccount')
    );
}

function hasExplicitCurrentOrResponsibilitySessionListProjection(value: unknown): boolean {
    return isRecord(value) && Array.isArray(value.sessions)
        && value.sessions.some(entry => hasCurrentSessionRecordMarker(entry) || hasResponsibilityProjectionClaim(entry));
}

function readNonNegativeInteger(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value)
        ? Math.max(0, Math.trunc(value))
        : undefined;
}

function readOptionalString(value: unknown): string | undefined {
    return typeof value === 'string' ? value : undefined;
}

function readRuntimeActivityProjectionFields(
    value: unknown,
): Pick<
    V2SessionRecord,
    'runtimeActivityState'
    | 'runtimeActivityActiveCount'
    | 'runtimeActivityScheduledWake'
    | 'runtimeActivityObservedAt'
    | 'runtimeActivityRevision'
> | null {
    const parsed = parseSessionRuntimeActivityProjectionFields(value);
    if (parsed.kind !== 'valid') return null;
    return {
        runtimeActivityState: parsed.projection.state,
        runtimeActivityActiveCount: parsed.projection.activeCount,
        runtimeActivityScheduledWake: parsed.projection.scheduledWake,
        runtimeActivityObservedAt: parsed.projection.observedAt,
        runtimeActivityRevision: parsed.projection.revision,
    };
}

const EXTERNAL_SESSION_STORAGE_STATES: ReadonlySet<string> = new Set([
    'machine_only',
    'server_partial',
    'snapshot_complete',
    'hosted',
    'legacy_external_unknown',
]);

/** The one reader of a wire storage state (HTTP records and the socket `new-session` body). */
export function readExternalSessionStorageState(value: unknown): V2SessionRecord['currentStorageState'] {
    return typeof value === 'string' && EXTERNAL_SESSION_STORAGE_STATES.has(value)
        ? value as V2SessionRecord['currentStorageState']
        : undefined;
}

function mergeCompatSessionAdditiveFields(session: V2SessionRecord, raw: unknown): V2SessionRecord {
    if (!isRecord(raw)) return session;
    const pendingBlockedCount = readNonNegativeInteger(raw.pendingBlockedCount);
    const runtimeActivity = readRuntimeActivityProjectionFields(raw);
    if (
        pendingBlockedCount === undefined
        && runtimeActivity === null
    ) {
        return session;
    }
    return {
        ...session,
        ...(pendingBlockedCount !== undefined ? { pendingBlockedCount } : {}),
        ...(runtimeActivity ?? {}),
    } as V2SessionRecord;
}

function parseServerTimingDurationMs(value: string): number | null {
    const match = /(?:^|;)\s*dur=([0-9]+(?:\.[0-9]+)?)/.exec(value);
    if (!match?.[1]) return null;
    const durationMs = Number(match[1]);
    return Number.isFinite(durationMs) ? durationMs : null;
}

function readV2SessionsServerTimingFields(response: Response): Record<string, number> {
    const header = response.headers.get('Server-Timing') ?? response.headers.get('server-timing') ?? '';
    if (!header) return {};

    const fields: Record<string, number> = {};
    for (const metric of header.split(',')) {
        const trimmedMetric = metric.trim();
        if (!trimmedMetric) continue;
        const metricName = trimmedMetric.split(';', 1)[0]?.trim() ?? '';
        const fieldName = V2_SESSIONS_SERVER_TIMING_FIELD_BY_NAME[metricName];
        if (!fieldName) continue;
        const durationMs = parseServerTimingDurationMs(trimmedMetric);
        if (durationMs == null) continue;
        fields[fieldName] = durationMs;
    }
    return fields;
}

function parseCompatSessionListResponse(raw: unknown, telemetryFields?: SyncPerformanceTelemetryFields): V2SessionListResponse | null {
    return syncPerformanceTelemetry.measure(
        'sync.sessions.snapshot.fetchPage.responseSchema',
        telemetryFields,
        () => parseCompatSessionListResponseValue(raw),
    );
}

function parseCompatSessionListResponseValue(raw: unknown): V2SessionListResponse | null {
    const parsed = answerReader(V2SessionListResponseSchema).safeParse(raw);
    return parsed.success ? parsed.data : null;
}

function hasUnsupportedExplicitSessionMetadataLayout(raw: unknown): boolean {
    if (!isRecord(raw) || !Array.isArray(raw.sessions)) return false;
    return raw.sessions.some((entry) =>
        isRecord(entry)
        && typeof entry.metadataLayoutVersion === 'number'
        && entry.metadataLayoutVersion !== 0
        && entry.metadataLayoutVersion !== 1,
    );
}

function hasExplicitNonLegacySessionMetadataEnvelope(raw: unknown): boolean {
    if (!isRecord(raw) || !Array.isArray(raw.sessions)) return false;
    return raw.sessions.some((entry) =>
        isRecord(entry)
        && (
            entry.metadataLayoutVersion === 1
            || entry.ownerMetadata !== undefined
        ),
    );
}

export function parseCompatSessionByIdResponse(raw: unknown): { session: V2SessionRecord } | null {
    if (isRecord(raw) && isRecord(raw.session)) {
        const parsed = answerReader(V2SessionRecordSchema).safeParse(raw.session);
        if (parsed.success) {
            return { session: mergeCompatSessionAdditiveFields(parsed.data, raw.session) };
        }
    }

    return null;
}

function readSessionListHttpErrorCode(body: unknown): string | undefined {
    if (!isRecord(body)) return undefined;
    const code = readOptionalString(body.errorCode) ?? readOptionalString(body.code);
    return code?.trim() || undefined;
}

function throwSessionListHttpError(status: number, routeLabel: string, body: unknown, requestId?: string | null): never {
    const refusal = homeDomainReadError(status, body, requestId, 'Failed to fetch sessions');
    if (status === 401) throw createNotAuthenticatedError(status, refusal.requestId);
    if (refusal.code) throw refusal;
    if (status === 403) throw createNotAuthenticatedError(status, refusal.requestId);
    const code = readSessionListHttpErrorCode(body);
    if (status >= 400 && status < 500 && status !== 408 && status !== 429) {
        throw new HappyError(`Failed to fetch sessions (${status})`, false, {
            status,
            kind: 'server',
            ...(code ? { code } : {}),
            requestId: refusal.requestId,
        });
    }
    throw new HappyError(`Failed to fetch ${routeLabel}: ${status}`, true, {
        status,
        kind: status >= 500 ? 'server' : 'network',
        ...(code ? { code } : {}),
        requestId: refusal.requestId,
    });
}

/**
 * Classifies the scoped refusals emitted by Session detail reads. Other
 * failures still belong to the caller's transport and compatibility handling.
 */
export function readSessionDetailRefusal(status: number, body: unknown) {
    if ((status === 403 || status === 503) && isRecord(body)
        && isSessionTeamAuthenticationRefusalCode(body.error)) {
        const signInTeamId = typeof body.signInTeamId === 'string' ? body.signInTeamId : undefined;
        return { errorCode: body.error, ...(signInTeamId ? { signInTeamId } : {}) };
    }
    if (status === 403) return { errorCode: 'forbidden' as const };
    if (status === 404 && looksLikeCurrentV2SessionNotFound404(body)) return { errorCode: 'not_found' as const };
    return null;
}

const v2SessionByIdNotFoundAnswer = answerReader(V2SessionByIdNotFoundSchema);
export function looksLikeCurrentV2SessionNotFound404(body: unknown): boolean {
    return v2SessionByIdNotFoundAnswer.safeParse(body).success;
}

function readMetadataUpgradeRequiredCount(value: unknown): number {
    return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : 0;
}

export type SessionListPageCompat = {
    sessions: V2SessionListResponse['sessions'];
    nextCursor: string | null;
    hasNext: boolean;
    attentionNextCursor: string | null;
    attentionHasNext: boolean;
    /** Rows the Home selected but withheld pending their owner's metadata upgrade. */
    metadataUpgradeRequiredCount: number;
    membershipUnavailableReason?: SessionListQueryResponseV1['membershipUnavailableReason'];
    observationCursor?: number;
    includedActive?: true;
    source: 'v2' | 'v1';
    /** The ordinary first page a query page carried (`ordinaryPage`), parsed exactly as `GET /v2/sessions`. */
    ordinary?: SessionListPageCompat;
};

/** The `GET /v2/sessions` page reader, shared by the GET and by a query that carried that page. */
function readOrdinarySessionListPageBody(v2Body: unknown, fields: SyncPerformanceTelemetryFields | undefined): SessionListPageCompat {
    const parsed = parseCompatSessionListResponse(v2Body, fields);
    if (parsed) {
        return {
            sessions: parsed.sessions,
            ...(typeof parsed.observationCursor === 'number' ? { observationCursor: parsed.observationCursor } : {}),
            ...(parsed.includedActive === true ? { includedActive: true } : {}),
            nextCursor: typeof parsed.nextCursor === 'string' ? parsed.nextCursor : null,
            hasNext: parsed.hasNext === true,
            attentionNextCursor: typeof parsed.attentionNextCursor === 'string'
                ? parsed.attentionNextCursor
                : null,
            attentionHasNext: parsed.attentionHasNext === true,
            metadataUpgradeRequiredCount: readMetadataUpgradeRequiredCount(
                parsed.metadataUpgradeRequiredCount ?? (isRecord(v2Body) ? v2Body.metadataUpgradeRequiredCount : undefined),
            ),
            source: 'v2',
        };
    }
    if (hasUnsupportedExplicitSessionMetadataLayout(v2Body)) {
        throw new HappyError('Unsupported Session metadata layout', false, { code: 'invalid_response' });
    }
    if (hasExplicitNonLegacySessionMetadataEnvelope(v2Body)) {
        throw new HappyError('Invalid layout-1 Session metadata response', false, { code: 'invalid_response' });
    }
    if (hasExplicitCurrentOrResponsibilitySessionListProjection(v2Body)) {
        throw new HappyError('Invalid current Session projection', false, { code: 'invalid_response' });
    }
    throw new HappyError('Invalid /v2/sessions response', false, { code: 'invalid_response' });
}

/**
 * Rebuild the GET page body a query response carried: each id names the ordinary row
 * when only that page has it, otherwise the query row: both are one observation, and
 * the GET names only the person's own and direct access while the query names every way
 * they may use the Session. Raw rows, so the GET reader parses the GET's own shape.
 */
function readCarriedOrdinarySessionListBody(v2Body: unknown): unknown {
    if (!isRecord(v2Body) || !isRecord(v2Body.ordinary) || !Array.isArray(v2Body.sessions)) return undefined;
    const { sessionIds, sessions: differing, ...members } = v2Body.ordinary;
    if (!Array.isArray(sessionIds) || !Array.isArray(differing)) return undefined;
    const rowsById = new Map<unknown, unknown>();
    for (const row of [...differing, ...v2Body.sessions]) if (isRecord(row)) rowsById.set(row.id, row);
    const sessions = sessionIds.map(id => rowsById.get(id));
    return sessions.every(row => row !== undefined) ? { ...members, sessions } : undefined;
}

/** The query transport body for one page; also the identity a shared page-one read is matched by. */
export function buildSessionListQueryRequestBody(params: Readonly<{
    body: SessionListQueryV1;
    cursor?: string | null;
    attentionCursor?: string | null;
    limit: number;
}>): SessionListQueryV1 {
    const { cursor: _sourceCursor, attentionCursor: _sourceAttentionCursor, limit: _sourceLimit,
        ordinaryPage: _ordinaryPage, ...queryBase } = buildSessionListServerQueryV1(params.body);
    const cursor = params.cursor !== undefined ? params.cursor : _sourceCursor ?? null;
    const attentionCursor = params.attentionCursor !== undefined
        ? params.attentionCursor
        : _sourceAttentionCursor ?? null;
    if (cursor && attentionCursor) {
        throw new HappyError('Session query cannot carry both cursor families', false, {
            kind: 'config',
            code: 'invalid_query',
        });
    }
    return {
        ...queryBase,
        ...(cursor ? { cursor } : {}),
        ...(attentionCursor ? { attentionCursor } : {}),
        limit: params.limit,
    };
}

function cloneCachedSessionListPage(page: SessionListPageCompat): SessionListPageCompat {
    return { ...page, sessions: [...page.sessions] };
}

const REQUEST_ORIGIN = {
    owner: 'session-list', purpose: 'read-list-page',
    callSite: 'sync/engine/sessions/sessionHttpCompat.ts#fetchSessionListPageCompat',
} satisfies RequestOriginDeclaration;

export async function fetchSessionListPageCompat(params: Readonly<{
    request: SessionRequest;
    token: string;
    credentials?: AuthCredentials;
    serverId?: string | null;
    source?: SessionListPageSource;
    sessionListPath?: string;
    cursor?: string | null;
    attentionCursor?: string | null;
    limit: number;
    /** Query page one only: also read the ordinary first page in the same response. */
    ordinaryPage?: SessionListQueryV1['ordinaryPage'];
    allowLegacyV1Fallback?: boolean;
    telemetryFields?: SyncPerformanceTelemetryFields;
}>): Promise<SessionListPageCompat> {
    const source = params.source;
    const isQuery = source?.kind === 'query';
    const sessionListPath = resolveSessionListRequestPath(params);
    const requestPath = (() => {
        if (isQuery) return '/v2/sessions/query';
        const url = new URL(sessionListPath, 'http://placeholder.local');
        url.searchParams.set('limit', String(params.limit));
        if (params.cursor) {
            url.searchParams.set('cursor', params.cursor);
        }
        if (params.attentionCursor) {
            url.searchParams.set('attentionCursor', params.attentionCursor);
        }
        return url.pathname + url.search;
    })();
    const conditionalScope = !isQuery
        ? resolveHttpConditionalScope({
            namespace: 'session-list',
            token: params.token,
            credentials: params.credentials,
            serverId: params.serverId,
            request: params.request,
        })
        : null;
    const conditionalCacheKey = conditionalScope
        ? buildHttpConditionalCacheKey(conditionalScope, requestPath)
        : null;
    const cachedConditional = conditionalCacheKey
        ? readConditionalHttpCache<SessionListPageCompat>(conditionalCacheKey)
        : undefined;
    const requestInit = (() => {
        if (!isQuery) {
            const baseHeaders = buildSessionRequestHeaders(params.token, { includeSessionListTiming: true }) as Record<string, string>;
            return {
                headers: cachedConditional
                    ? { ...baseHeaders, 'If-None-Match': cachedConditional.etag }
                    : baseHeaders,
                // Each logical list acquisition owns its freshness/retirement fence.
                // Do not inherit an older in-flight response after that read is invalidated.
                // Equivalent Sync snapshots still share through their owning acquisition.
                cache: 'no-store',
            } satisfies RequestInit;
        }
        const body: SessionListQueryV1 = {
            ...buildSessionListQueryRequestBody({ body: source.body, cursor: params.cursor,
                attentionCursor: params.attentionCursor, limit: params.limit }),
            ...(params.ordinaryPage ? { ordinaryPage: params.ordinaryPage } : {}),
        };
        return {
            method: 'POST',
            headers: buildSessionRequestHeaders(params.token, { includeSessionListTiming: true }),
            body: JSON.stringify(body),
        } satisfies RequestInit;
    })();

    const v2Response = await syncPerformanceTelemetry.measureAsync(
        'sync.sessions.snapshot.fetchPage.request',
        params.telemetryFields,
        async () => params.request(requestPath, requestInit, { requestOrigin: REQUEST_ORIGIN }),
    );
    if (!isQuery && v2Response.status === 304 && cachedConditional) {
        return cloneCachedSessionListPage(cachedConditional.value);
    }
    const v2TelemetryFields = {
        ...(params.telemetryFields ?? {}),
        ...readV2SessionsServerTimingFields(v2Response),
    };
    let v2ResponseChars: number | undefined;
    const v2Body = await readJsonSafe(v2Response, {
        telemetryNamePrefix: 'sync.sessions.snapshot.fetchPage',
        fields: v2TelemetryFields,
        onResponseChars: (responseChars) => {
            v2ResponseChars = responseChars;
        },
    });
    const v2ParseFields = typeof v2ResponseChars === 'number'
        ? { ...v2TelemetryFields, responseChars: v2ResponseChars }
        : v2TelemetryFields;
    if (v2Response.ok) {
        if (isQuery) {
            const parsedQuery = syncPerformanceTelemetry.measure(
                'sync.sessions.snapshot.fetchPage.responseSchema',
                v2ParseFields,
                () => answerReader(SessionListQueryResponseV1Schema).safeParse(v2Body),
            );
            if (!parsedQuery.success) {
                throw new HappyError('Invalid /v2/sessions/query response', false, {
                    code: 'invalid_response',
                });
            }
            let ordinary: SessionListPageCompat | undefined;
            if (params.ordinaryPage) {
                const carried = readCarriedOrdinarySessionListBody(v2Body);
                if (carried === undefined) {
                    throw new HappyError('Invalid /v2/sessions/query ordinary page', false, { code: 'invalid_response' });
                }
                ordinary = readOrdinarySessionListPageBody(carried, v2ParseFields);
            }
            return {
                sessions: parsedQuery.data.sessions,
                nextCursor: parsedQuery.data.nextCursor,
                hasNext: parsedQuery.data.hasNext,
                attentionNextCursor: parsedQuery.data.attentionNextCursor,
                attentionHasNext: parsedQuery.data.attentionHasNext,
                metadataUpgradeRequiredCount: parsedQuery.data.metadataUpgradeRequiredCount ?? 0,
                membershipUnavailableReason: parsedQuery.data.membershipUnavailableReason,
                source: 'v2',
                ...(ordinary ? { ordinary } : {}),
            };
        }
        const parsedPage = readOrdinarySessionListPageBody(v2Body, v2ParseFields);
        if (conditionalScope && conditionalCacheKey) {
            const etag = v2Response.headers?.get?.('etag')?.trim();
            writeConditionalHttpCache(
                conditionalScope,
                conditionalCacheKey,
                etag ? { etag, value: parsedPage } : null,
            );
        }
        return parsedPage;
    }
    if (conditionalCacheKey && (v2Response.status === 401 || v2Response.status === 403 || v2Response.status === 404)) {
        deleteConditionalHttpCacheEntry(conditionalCacheKey);
    }
    throwSessionListHttpError(v2Response.status, requestPath, v2Body, v2Response.headers?.get?.('x-request-id'));
}
