import { z } from 'zod/mini';

import { SessionRetentionNoticeRuleV1Schema } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import { SessionLeavingCompactRowV1Schema } from '@happier-dev/protocol/retention/sessionLeavingV1';
import { serverFetch, type ServerFetch } from '@/sync/http/client';

const SessionLeavingPageSchema = z.object({
    rule: SessionRetentionNoticeRuleV1Schema,
    count: z.int(),
    newestLeavesAt: z.nullable(z.int()),
    batchId: z.optional(z.nullable(z.string())),
    sessions: z.array(SessionLeavingCompactRowV1Schema),
    nextCursor: z.nullable(z.string()),
});

export type SessionLeavingRule = z.infer<typeof SessionRetentionNoticeRuleV1Schema>;
export type SessionLeavingRow = z.infer<typeof SessionLeavingCompactRowV1Schema>;
export type SessionLeavingPage = z.infer<typeof SessionLeavingPageSchema>;
export type SessionLeavingReadResult = { kind: 'off' } | { kind: 'page'; page: SessionLeavingPage };

/** The route permits at most 200 rows per page. */
export const SESSION_LEAVING_PAGE_LIMIT = 200;

export async function fetchSessionLeavingPage(
    signal?: AbortSignal,
    cursor?: string,
    request: ServerFetch = serverFetch,
): Promise<SessionLeavingReadResult> {
    const query = new URLSearchParams({ limit: String(SESSION_LEAVING_PAGE_LIMIT), projection: 'ids' });
    if (cursor) query.set('cursor', cursor);
    const response = await request(`/v2/sessions/leaving?${query}`, { method: 'GET', signal }, { recoveryRead: 'paged' });
    if (response.status === 404) return { kind: 'off' };
    if (!response.ok) throw new Error(`/v2/sessions/leaving answered ${response.status}`);
    return { kind: 'page', page: SessionLeavingPageSchema.parse(await response.json()) };
}

export function compareLeavingSessions(left: { id: string; leavesAt: number }, right: { id: string; leavesAt: number }): number {
    return left.leavesAt - right.leavesAt || left.id.localeCompare(right.id);
}

/** Reviews and explicit Actions consume the entire cursor chain. Passive reads use one page. */
export async function fetchAllSessionLeavingPages(params: Readonly<{
    request?: ServerFetch;
    signal?: AbortSignal;
    assertScope: () => void;
    onRows?: (rows: readonly SessionLeavingRow[]) => Promise<void>;
}>): Promise<SessionLeavingReadResult> {
    const sessions = new Map<string, SessionLeavingRow>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let page: SessionLeavingPage;
    let reviewedBatchId: SessionLeavingPage['batchId'];
    do {
        params.assertScope();
        const result = await fetchSessionLeavingPage(params.signal, cursor, params.request);
        params.assertScope();
        if (result.kind === 'off') {
            if (cursor) throw new Error('Leaving session continuation became unavailable');
            return result;
        }
        page = result.page;
        // Done may dismiss the reviewed cohort only if every page carried the same identity.
        reviewedBatchId = cursor ? (reviewedBatchId === page.batchId ? reviewedBatchId : undefined) : page.batchId;
        const rows = page.sessions.filter(row => !sessions.has(row.id));
        if (rows.length && params.onRows) {
            await params.onRows(rows);
            params.assertScope();
        }
        for (const row of rows) sessions.set(row.id, row);
        cursor = page.nextCursor ?? undefined;
        if (cursor) {
            if (seenCursors.has(cursor)) throw new Error('Leaving session paging did not advance');
            seenCursors.add(cursor);
        }
    } while (cursor);
    return { kind: 'page', page: { ...page, batchId: reviewedBatchId, sessions: [...sessions.values()] } };
}

/** The Action resolves titles for each page via the Session read owner. */
export async function listLeavingSessions(params: Readonly<{
    request: ServerFetch;
    signal?: AbortSignal;
    assertScope: () => void;
    readTitles: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}>) {
    const titles = new Map<string, string>();
    const result = await fetchAllSessionLeavingPages({
        ...params,
        onRows: async rows => {
            const pageTitles = await params.readTitles(rows.map(row => row.id));
            for (const [id, title] of pageTitles) titles.set(id, title);
        },
    });
    if (result.kind === 'off') return { count: 0, sessions: [] };
    const { batchId, newestLeavesAt } = result.page;
    return {
        count: result.page.count,
        ...(batchId && newestLeavesAt !== null ? { dismissal: { through: newestLeavesAt, batchId } } : {}),
        sessions: result.page.sessions.sort(compareLeavingSessions).map(({ id, leavesAt }) => ({ id, leavesAt, title: titles.get(id) ?? null })),
    };
}
