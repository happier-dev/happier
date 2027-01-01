import { SessionMessagePresenceResponseSchema, type SessionMessageRole } from '@happier-dev/protocol';

import type { ApiSessionMessagesResponse } from '@/sync/api/types/apiTypes';
import { ApiSessionMessagesResponseSchema } from '@/sync/api/types/apiTypes';
import { isTerminalAuthError, throwAuthenticationResponseErrorIfNeeded } from '@/sync/runtime/connectivity/authErrors';

export type SessionMessagesPageScope = 'main' | 'sidechain' | 'all';

export type BuildSessionMessagesPathParams = Readonly<{
    sessionId: string;
    scope: SessionMessagesPageScope;
    sidechainId?: string | null;
    limit?: number;
    beforeSeq?: number;
    afterSeq?: number;
    /**
     * Single-role filter understood by every released server. Callers that also pass `roles`
     * send both so a server without multi-role support degrades to this narrower filter
     * instead of rejecting the request.
     */
    role?: SessionMessageRole;
    /** Multi-role filter; ignored by servers that predate it. */
    roles?: readonly SessionMessageRole[];
    /**
     * Turn projection: one row per prompt plus the last reply of that turn.
     *
     * Only send it when the server advertises `capabilities.session.messages.turns` — an older
     * server ignores the unknown parameter and would silently return the ordinary listing,
     * which is a different row set than the caller asked for. With the projection on, `limit`
     * counts TURNS rather than rows.
     */
    projection?: 'turns';
}>;

function appendFiniteInteger(params: URLSearchParams, key: string, value: number | undefined): void {
    if (typeof value !== 'number' || !Number.isFinite(value)) return;
    params.set(key, String(Math.trunc(value)));
}

export function buildSessionMessagesPath(params: BuildSessionMessagesPathParams): string {
    const query = new URLSearchParams({ scope: params.scope });
    if (params.role) {
        query.set('role', params.role);
    }
    if (params.roles && params.roles.length > 0) {
        query.set('roles', params.roles.join(','));
    }
    if (params.projection) {
        query.set('projection', params.projection);
    }
    appendFiniteInteger(query, 'limit', params.limit);
    appendFiniteInteger(query, 'beforeSeq', params.beforeSeq);
    appendFiniteInteger(query, 'afterSeq', params.afterSeq);

    const sidechainId = typeof params.sidechainId === 'string' && params.sidechainId.trim().length > 0
        ? params.sidechainId.trim()
        : null;
    if (params.scope === 'sidechain' && sidechainId) {
        query.set('sidechainId', sidechainId);
    }

    return `/v1/sessions/${encodeURIComponent(params.sessionId)}/messages?${query.toString()}`;
}

export function parseSessionMessagesResponseJson(json: unknown): ApiSessionMessagesResponse {
    const parsed = ApiSessionMessagesResponseSchema.safeParse(json);
    if (!parsed.success) {
        throw new Error(`Invalid /messages response: ${parsed.error.message}`);
    }
    return parsed.data;
}

export async function fetchSessionMessagesPage(params: Readonly<{
    request: (path: string) => Promise<Response>;
    path: string;
}>): Promise<ApiSessionMessagesResponse> {
    const response = await params.request(params.path);
    return parseSessionMessagesResponseJson(await response.json());
}

type SessionTranscriptLocalIdLookup = Readonly<{
    request: (path: string, init?: RequestInit) => Promise<Response>;
    sessionId: string;
    localIds: readonly string[];
}>;

/** A successful exact lookup lists misses; an unavailable lookup proves neither presence nor absence. */
async function fetchSessionTranscriptLocalIdMisses(params: SessionTranscriptLocalIdLookup): Promise<ReadonlySet<string> | null> {
    const path = `/v2/sessions/${encodeURIComponent(params.sessionId)}/messages/by-local-id`;
    let response: Response;
    try {
        response = await params.request(path, {
            method: 'POST',
            cache: 'no-store',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ localIds: params.localIds }),
        });
    } catch (error) {
        if (isTerminalAuthError(error)) throw error;
        return null;
    }
    throwAuthenticationResponseErrorIfNeeded(response.status);
    if (!response.ok) return null;
    const parsed = SessionMessagePresenceResponseSchema.safeParse(await response.json().catch(() => null));
    return parsed.success ? new Set(parsed.data.absentLocalIds) : null;
}

/** Only the server's explicit exact-message misses establish absence. */
export async function fetchAbsentSessionTranscriptLocalIds(params: SessionTranscriptLocalIdLookup): Promise<ReadonlySet<string>> {
    return await fetchSessionTranscriptLocalIdMisses(params) ?? new Set();
}

export async function fetchSessionTranscriptLocalIdPresence(
    { localId, ...owner }: Omit<SessionTranscriptLocalIdLookup, 'localIds'> & { localId: string },
): Promise<boolean> {
    const misses = await fetchSessionTranscriptLocalIdMisses({ ...owner, localIds: [localId] });
    return misses !== null && !misses.has(localId);
}

export { serializeTranscript, type TranscriptExportFormat } from './serializeTranscript';

export async function exportTranscript(params: import('./readTranscriptForExport').HostedTranscriptExport): Promise<string> {
    const { readTranscriptForExport } = await import('./readTranscriptForExport');
    return await readTranscriptForExport(params);
}
