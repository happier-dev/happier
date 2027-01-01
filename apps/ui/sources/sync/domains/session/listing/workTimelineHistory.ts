import { SESSION_LIST_PAGE_MAX_LIMIT } from '@happier-dev/protocol/sessions/listing/query';
import { sessionWorkTimelinePathV1, SessionWorkTimelinePageV1Schema,
    type SessionWorkTimelinePageV1 } from '@happier-dev/protocol/sessions/read/sessionReadBatchV1';

import type { CapturedServerReadTransport } from '@/sync/runtime/orchestration/serverScopedRpc/capturedServerReadTransport';

export type SessionWorkTimelineHistory =
    | Readonly<{ kind: 'older_home' }>
    | Readonly<{ kind: 'ready'; pages: readonly SessionWorkTimelinePageV1[] }>
    | Readonly<{ kind: 'unavailable'; status: number; cause: unknown }>;

/** Each opening has its own demand and credentials. A closed view never acquires the transport. */
export async function readSessionWorkTimelineHistory(input: Readonly<{
    active: boolean;
    sessionId: string;
    readTransport: Pick<CapturedServerReadTransport, 'read'>;
    signal?: AbortSignal;
}>): Promise<SessionWorkTimelineHistory | null> {
    if (!input.active) return null;
    const path = sessionWorkTimelinePathV1(input.sessionId);
    const pages: SessionWorkTimelinePageV1[] = [];
    let after: string | null = null;
    do {
        const query = new URLSearchParams({ limit: String(SESSION_LIST_PAGE_MAX_LIMIT) });
        if (after !== null) query.set('after', after);
        const result = await input.readTransport.read(`${path}?${query}`, { method: 'GET', signal: input.signal }, {
            retry: 'none', recoveryRead: 'paged',
        }, async response => {
            const body: unknown = await response.json();
            if (response.ok) return { kind: 'page' as const, page: SessionWorkTimelinePageV1Schema.parse(body) };
            const routeMissing = response.status === 404 && body !== null && typeof body === 'object'
                && 'error' in body && body.error === 'Not found' && 'method' in body && body.method === 'GET'
                && 'path' in body && typeof body.path === 'string' && body.path.split('?')[0] === path;
            if (routeMissing && pages.length === 0) return { kind: 'older_home' as const };
            return { kind: 'unavailable' as const, status: response.status, cause: body };
        });
        if (result.kind !== 'page') return result;
        if (result.page.nextCursor !== null && after !== null && result.page.nextCursor <= after) {
            throw new Error('Work Timeline page did not advance');
        }
        pages.push(result.page);
        after = result.page.nextCursor;
    } while (after !== null);
    return { kind: 'ready', pages };
}
