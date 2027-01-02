import { parseRetryAfterHeader } from '@happier-dev/plugin-sdk/connected-accounts';
import { answerReader } from '@happier-dev/protocol/json/storedReadSchema';
import type { RequestOriginDeclaration } from '@happier-dev/protocol/telemetryRequestOrigin';
import type { AuthCredentials } from '@/auth/storage/tokenStorage';
import { serverFetch, type ServerFetch } from '@/sync/http/client';
import { getCachedServerFeaturesSnapshot } from '@/sync/api/capabilities/serverFeaturesClient';
import { getActiveServerSnapshot } from '@/sync/domains/server/serverRuntime';
import { readServerUnreachableFetchCode } from '@/sync/runtime/connectivity/transientConnectivityErrors';
import {
    buildChangesReadRequest,
    CHANGES_AFTER_CURSOR_HTTP_HEADER,
    ChangesResponseSchema,
    CurrentCursorResponseSchema,
    CursorGoneErrorSchema,
    type ChangeEntry,
    type ChangeKind,
} from '@happier-dev/protocol/changes';

const currentCursorAnswer = answerReader(CurrentCursorResponseSchema);

const cursorGoneErrorAnswer = answerReader(CursorGoneErrorSchema);
const changesResponseReader = answerReader(ChangesResponseSchema);

const REQUEST_ORIGIN = {
    owner: 'account-changes', purpose: 'read-catchup-page',
    callSite: 'sync/api/session/apiChanges.ts#fetchChanges',
} satisfies RequestOriginDeclaration;

export type ChangesReadError = {
    status: 'error';
    failure?:
        | { kind: 'rate-limited'; retryAfterMs: number | null }
        | { kind: 'invalid-page'; reason: 'cursor-mismatch' | 'body' }
        | { kind: 'transport' };
};

function readRateLimit(response: Response): ChangesReadError {
    const { retryAfterMs } = parseRetryAfterHeader(response.headers.get('Retry-After'), { nowMs: Date.now() });
    return { status: 'error', failure: { kind: 'rate-limited', retryAfterMs } };
}

function readRequestFailure(error: unknown): ChangesReadError {
    return readServerUnreachableFetchCode(error)
        ? { status: 'error', failure: { kind: 'transport' } }
        : { status: 'error' };
}

export async function fetchChanges(params: {
    credentials: AuthCredentials;
    afterCursor: string | null;
    limit: number;
    request?: ServerFetch;
    signal?: AbortSignal;
    /** Required for an injected transport to consume that Home's negotiated support. */
    serverId?: string;
    sessionId?: string;
    kinds?: readonly ChangeKind[];
}): Promise<
    | { status: 'ok'; changes: ChangeEntry[]; nextCursor: string; full?: boolean }
    | { status: 'cursor-gone'; currentCursor: string }
    | ChangesReadError
> {
    const after = (() => {
        if (!params.afterCursor) return 0;
        const n = Number(params.afterCursor);
        if (!Number.isFinite(n) || n < 0) return 0;
        return Math.floor(n);
    })();

    const limit = Number.isFinite(params.limit) ? Math.min(Math.max(Math.floor(params.limit), 1), 500) : 200;
    // An opaque request may target another Home. Never borrow the focused Home's support for it.
    const serverId = params.serverId ?? (params.request ? undefined : getActiveServerSnapshot().serverId);
    const features = serverId ? getCachedServerFeaturesSnapshot({ serverId }) : null;
    const cursorHeader = features?.status === 'ready' && features.features.capabilities.changes?.cursorHeaderVersion === 1;
    const kinds = params.kinds && params.kinds.length > 0 ? params.kinds : undefined;
    const read = buildChangesReadRequest({ after, limit, sessionId: params.sessionId, kinds, cursorHeader });
    let response: Response;
    try {
        response = await (params.request ?? serverFetch)(
            read.path,
            {
                signal: params.signal,
                headers: {
                    Authorization: `Bearer ${params.credentials.token}`,
                    ...read.headers,
                },
            },
            // /v2/changes enforces limit <= 500; this is a bounded native recovery page.
            { includeAuth: false, requestOrigin: REQUEST_ORIGIN, recoveryRead: 'paged' },
        );
    } catch (error) {
        return readRequestFailure(error);
    }

    if (response.status === 429) return readRateLimit(response);

    // A stale capability observation must not turn an ignored header into a successful read from zero.
    if (cursorHeader && (response.ok || response.status === 410)
        && response.headers.get(CHANGES_AFTER_CURSOR_HTTP_HEADER) !== String(after)) {
        return { status: 'error', failure: { kind: 'invalid-page', reason: 'cursor-mismatch' } };
    }

    if (response.status === 410) {
        try {
            const raw = await response.json();
            const parsed = cursorGoneErrorAnswer.safeParse(raw);
            if (parsed.success) {
                return { status: 'cursor-gone', currentCursor: String(parsed.data.currentCursor) };
            }
        } catch {
            // ignore
        }
        return { status: 'cursor-gone', currentCursor: '0' };
    }

    if (!response.ok) {
        return { status: 'error' };
    }

    try {
        const raw = await response.json();
        const parsed = changesResponseReader.safeParse(raw);
        if (!parsed.success) {
            return { status: 'error', failure: { kind: 'invalid-page', reason: 'body' } };
        }
        const { changes, nextCursor, full } = parsed.data;
        return { status: 'ok', changes, nextCursor: String(nextCursor), ...(full === undefined ? {} : { full }) };
    } catch {
        return { status: 'error', failure: { kind: 'invalid-page', reason: 'body' } };
    }
}

export async function fetchCurrentChangesCursor(params: {
    credentials: AuthCredentials;
    request?: ServerFetch;
    signal?: AbortSignal;
}): Promise<{ status: 'ok'; cursor: string; changesFloor: number } | ChangesReadError> {
    let response: Response;
    try {
        response = await (params.request ?? serverFetch)(
            '/v2/cursor',
            {
                signal: params.signal,
                headers: {
                    Authorization: `Bearer ${params.credentials.token}`,
                },
            },
            // The cursor route returns only the cursor and prune floor.
            { includeAuth: false, recoveryRead: 'paged' },
        );
    } catch (error) {
        return readRequestFailure(error);
    }

    if (response.status === 429) return readRateLimit(response);

    if (!response.ok) {
        return { status: 'error' };
    }

    try {
        const raw = await response.json();
        const parsed = currentCursorAnswer.safeParse(raw);
        if (!parsed.success) {
            return { status: 'error' };
        }
        return { status: 'ok', cursor: String(parsed.data.cursor), changesFloor: parsed.data.changesFloor };
    } catch {
        return { status: 'error' };
    }
}
