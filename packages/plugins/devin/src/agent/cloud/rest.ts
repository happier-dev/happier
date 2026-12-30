import { isRecord, redactBugReportSensitiveText } from '@happier-dev/plugin-sdk';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpService } from '@happier-dev/plugin-sdk/http';

export const DEVIN_REST_ORIGIN = 'https://api.devin.ai';

export const devinRestSessionsPath = (orgId: string): string =>
    `/v3/organizations/${encodeURIComponent(orgId)}/sessions`;

export const devinRestSessionPath = (orgId: string, sessionId: string): string =>
    `${devinRestSessionsPath(orgId)}/${encodeURIComponent(sessionId)}`;

export function readDevinRestSessionIdentity(value: unknown, orgId: string, sessionId?: string) {
    if (!isRecord(value) || typeof value.session_id !== 'string' || !value.session_id || value.org_id !== orgId
        || (sessionId !== undefined && value.session_id !== sessionId)) {
        return null;
    }
    return { row: value, sessionId: value.session_id };
}

function invalidResponse(): never {
    throw new PluginError({ code: 'devin_rest_invalid_response', message: 'Devin returned an invalid session response.' });
}

function readHttpsUrl(value: unknown): string {
    if (typeof value !== 'string' || !URL.canParse(value)) return invalidResponse();
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password) return invalidResponse();
    return url.href;
}

function readSession(value: unknown, orgId: string, sessionId?: string) {
    const identity = readDevinRestSessionIdentity(value, orgId, sessionId);
    if (!identity) return invalidResponse();
    const { row } = identity;
    if (typeof row.status !== 'string'
        || typeof row.acus_consumed !== 'number' || !Number.isFinite(row.acus_consumed)
        || !Array.isArray(row.pull_requests)) return invalidResponse();

    return {
        sessionId: identity.sessionId,
        url: readHttpsUrl(row.url),
        updatedAt: typeof row.updated_at === 'number' && Number.isFinite(row.updated_at) ? row.updated_at : null,
        status: row.status,
        statusDetail: typeof row.status_detail === 'string' ? row.status_detail : null,
        acusConsumed: row.acus_consumed,
        pullRequests: row.pull_requests.map((pullRequest: unknown) => {
            if (!isRecord(pullRequest)) return invalidResponse();
            return {
                url: readHttpsUrl(pullRequest.pr_url),
                state: typeof pullRequest.pr_state === 'string' ? pullRequest.pr_state : null,
            };
        }),
    };
}

export function readDevinRestMessagePage(value: unknown) {
    if (!isRecord(value) || !Array.isArray(value.items)
        || (value.has_next_page !== undefined && typeof value.has_next_page !== 'boolean')) return invalidResponse();
    const nextCursor = typeof value.end_cursor === 'string' && value.end_cursor ? value.end_cursor : null;
    if (value.has_next_page === true && !nextCursor) return invalidResponse();

    return {
        messages: value.items.map((row: unknown) => {
            if (!isRecord(row) || typeof row.event_id !== 'string' || !row.event_id
                || (row.source !== 'devin' && row.source !== 'user')
                || typeof row.message !== 'string' || typeof row.created_at !== 'number'
                || !Number.isFinite(row.created_at)) return invalidResponse();
            return { eventId: row.event_id, source: row.source, text: row.message, createdAt: row.created_at, throughApi: row.origin === 'api' };
        }),
        nextCursor,
        hasMore: value.has_next_page === true,
    };
}

/** The caller supplies the organization already selected by Connected Account admission. */
export function createDevinRestSessionClient({ orgId, http, headers }: Readonly<{
    orgId: string;
    http: Pick<HttpService, 'request'>;
    headers: Readonly<Record<string, string>>;
}>) {
    const sessions = devinRestSessionsPath(orgId);
    const retainedPath = (sessionId: string) => devinRestSessionPath(orgId, sessionId);

    async function request(path: string, operation: Readonly<
        { method: 'GET' } | { method: 'POST'; body?: Readonly<Record<string, string | readonly string[]>> }
    >, signal?: AbortSignal, stopFailureMessage?: string): Promise<unknown> {
        const response = await http.request({
            url: DEVIN_REST_ORIGIN + path,
            method: operation.method,
            redirect: 'error',
            headers: {
                ...headers,
                Accept: 'application/json',
                ...(operation.method === 'POST' && operation.body ? { 'Content-Type': 'application/json' } : {}),
            },
            ...(operation.method === 'POST' && operation.body
                ? { body: new TextEncoder().encode(JSON.stringify(operation.body)) }
                : {}),
        }, { signal });
        if (response.status < 200 || response.status >= 300) {
            let reason: string | undefined;
            if (stopFailureMessage && response.status >= 400 && response.status < 500) {
                try {
                    const refusal: unknown = JSON.parse(new TextDecoder().decode(response.body));
                    if (isRecord(refusal) && typeof refusal.detail === 'string') {
                        reason = redactBugReportSensitiveText(refusal.detail).trim();
                    }
                } catch { /* The vendor may return a response without JSON. */ }
            }
            throw new PluginError({
                code: response.status === 401 ? 'credential_unavailable'
                    : response.status === 403 ? 'permission_denied' : 'devin_rest_request_rejected',
                message: reason || (response.status === 401 ? 'Devin declined the selected key.'
                    : stopFailureMessage ?? 'Devin returned an error for the session request.'),
                details: { status: response.status, retryAfter: response.headers['retry-after'] ?? null },
            });
        }
        try {
            return JSON.parse(new TextDecoder().decode(response.body));
        } catch {
            return invalidResponse();
        }
    }

    async function readMessages(sessionId: string, after: string | null, signal?: AbortSignal) {
        const path = `${retainedPath(sessionId)}/messages`;
        const messages: ReturnType<typeof readDevinRestMessagePage>['messages'] = [];
        let cursor = after;
        for (;;) {
            const query = cursor ? '?' + new URLSearchParams({ after: cursor }) : '';
            const page = readDevinRestMessagePage(await request(path + query, { method: 'GET' }, signal));
            messages.push(...page.messages);
            const nextCursor = page.nextCursor ?? cursor;
            if (!page.hasMore) {
                // A missing final cursor can only mark the tail when this page added no messages.
                return { messages, nextCursor, tailCursor: page.nextCursor ?? (page.messages.length === 0 ? cursor : null) };
            }
            if (nextCursor === cursor) {
                throw new PluginError({ code: 'devin_cloud_cursor_stalled', message: 'Devin did not advance its transcript cursor.' });
            }
            cursor = nextCursor;
        }
    }

    return {
        async start(input: Readonly<{ text: string; repo: string }>, signal?: AbortSignal) {
            return readSession(await request(sessions, { method: 'POST', body: { prompt: input.text, repos: [input.repo] } }, signal), orgId);
        },
        async send(sessionId: string, text: string, signal?: AbortSignal) {
            const response = await request(`${retainedPath(sessionId)}/messages`, { method: 'POST', body: { message: text } }, signal);
            return readSession(response, orgId, sessionId);
        },
        /** Devin's own way to stop a Session; the next message wakes it again. */
        async sleep(sessionId: string, signal?: AbortSignal) {
            return readSession(await request(`${retainedPath(sessionId)}/sleep`, { method: 'POST' }, signal,
                'Devin did not confirm the Stop. Open Devin to check this turn.'), orgId, sessionId);
        },
        async read(sessionId: string, signal?: AbortSignal) {
            return readSession(await request(retainedPath(sessionId), { method: 'GET' }, signal), orgId, sessionId);
        },
        readMessages,
    };
}
