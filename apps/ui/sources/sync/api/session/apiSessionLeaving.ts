import { z } from 'zod/mini';

import { SessionRetentionNoticeRuleV1Schema } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';
import { V2SessionRecordSchema } from '@happier-dev/protocol/sessions/control/contract';
import { serverFetch, type ServerFetch } from '@/sync/http/client';

const SessionLeavingRowSchema = z.object({
    id: V2SessionRecordSchema.shape.id,
    leavesAt: z.int(),
});
const SessionLeavingPageSchema = z.object({
    rule: SessionRetentionNoticeRuleV1Schema,
    count: z.int(),
    newestLeavesAt: z.nullable(z.int()),
    sessions: z.array(SessionLeavingRowSchema),
    nextCursor: z.nullable(z.string()),
});

export type SessionLeavingRule = z.infer<typeof SessionRetentionNoticeRuleV1Schema>;
export type SessionLeavingRow = z.infer<typeof SessionLeavingRowSchema>;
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

/** Explicit Action reads may request the full list and resolve titles via the Session read owner. */
export async function listLeavingSessions(params: Readonly<{
    request: ServerFetch;
    signal?: AbortSignal;
    assertScope: () => void;
    readTitles: (ids: readonly string[]) => Promise<ReadonlyMap<string, string>>;
}>) {
    const sessions = new Map<string, { id: string; leavesAt: number; title: string | null }>();
    const seenCursors = new Set<string>();
    let cursor: string | undefined;
    let count = 0;
    do {
        params.assertScope();
        const result = await fetchSessionLeavingPage(params.signal, cursor, params.request);
        params.assertScope();
        if (result.kind === 'off') return { count: 0, sessions: [] };
        count = result.page.count;
        const rows = result.page.sessions.filter(row => !sessions.has(row.id));
        const titles = rows.length ? await params.readTitles(rows.map(row => row.id)) : undefined;
        params.assertScope();
        for (const row of rows) {
            sessions.set(row.id, { ...row, title: titles?.get(row.id) ?? null });
        }
        cursor = result.page.nextCursor ?? undefined;
        if (cursor) {
            if (seenCursors.has(cursor)) throw new Error('Leaving session paging did not advance');
            seenCursors.add(cursor);
        }
    } while (cursor);
    return { count, sessions: [...sessions.values()].sort(compareLeavingSessions) };
}
