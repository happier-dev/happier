import { SessionRetentionSummaryV1Schema, type SessionRetentionSummaryV1 } from '@happier-dev/protocol/retention/sessionRetentionSummaryV1';

import { serverFetch, type ServerFetch } from '@/sync/http/client';

export type SessionRetentionSummary = SessionRetentionSummaryV1;

export async function fetchSessionRetentionSummary(signal?: AbortSignal, request: ServerFetch = serverFetch): Promise<SessionRetentionSummary> {
    const response = await request('/v2/sessions/retention-summary', { method: 'GET', signal });
    if (!response.ok) throw new Error(`/v2/sessions/retention-summary answered ${response.status}`);
    return SessionRetentionSummaryV1Schema.parse(await response.json());
}
