import type { DaemonDatabase } from '@happier-dev/plugin-sdk/storage';
import { botTrafficDayMs, botTrafficPageSize, projectBotTrafficPage, type BotTrafficQuery, type BotTrafficRow } from '../analytics/botTraffic.js';

export async function readCapturedBotTraffic(db: DaemonDatabase, input: BotTrafficQuery) {
    const limit = input.limit ?? botTrafficPageSize;
    // Find classified spans within the window before probing parents. A retained parent can predate the window.
    // A proxy's own client span is a parent too: one request passed on is still one visit.
    const rows = await db.query<BotTrafficRow>(`
        WITH classified AS MATERIALIZED (
            SELECT s.worktree, s.traceId, s.parentSpanId, s.at AS recordedAt,
                json_extract(d.body, '$.span.botFamily') AS family,
                json_extract(d.body, '$.span.botPurpose') AS purpose
            FROM captureSummaries s JOIN captureDetails d ON d.worktree = s.worktree AND d.id = s.id
            WHERE s.worktree = ? AND s.at >= ? AND s.at < ? AND s.source = 'otlp' AND s.spanKind = 2
                AND json_extract(d.body, '$.span.clientType') = 'bot'
        )
        SELECT c.recordedAt - c.recordedAt % ? AS at, c.family, c.purpose, COUNT(*) AS count
        FROM classified c
        WHERE c.family IS NOT NULL AND c.purpose IS NOT NULL AND NOT EXISTS (
            SELECT 1 FROM captureSummaries p
            WHERE p.worktree = c.worktree AND p.traceId = c.traceId AND p.spanId = c.parentSpanId
        )
        GROUP BY at, c.family, c.purpose ORDER BY at, c.family, c.purpose LIMIT ? OFFSET ?`,
    [input.partition, input.since, input.until, botTrafficDayMs, limit + 1, input.offset ?? 0], { signal: input.signal });
    return { source: 'traces' as const, ...projectBotTrafficPage(rows, limit) };
}
