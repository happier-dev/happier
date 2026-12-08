import { hostedVoiceProviderUsageSchema } from '@happier-dev/protocol/voice/hostedVoice';
import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';

import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storedDateTimestamp, storageSql } from '@/storage/storageSql';

import { dayBounds, rateCardEffectiveAt, type CostRateVersion } from './operatorCosts';

type VoiceDay = { accountId: string; dayKey: string; snapshotVoiceCents: number | null };
type VoiceDayCorrection = VoiceDay & { dollars: number | null; incomplete: boolean };
type VoicePayloadRow = { id: string; accountId: string; dayKey: string; providerUsage: string | null;
    createdAt: Date | bigint | number | string };

function voiceSql() {
    const { sql, identifier: id, mysql } = storageSql();
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const createdAt = sql.sql`v.${id('createdAt')}`;
    const timestamp = (at: Date) => sqlite ? sql.sql`${at.getTime()}`
        : mysql ? sql.sql`${at}` : sql.sql`CAST(${at.toISOString()} AS TIMESTAMP)`;
    const day = sqlite ? sql.sql`DATE(${createdAt} / 1000.0, 'unixepoch')`
        : mysql ? sql.sql`DATE_FORMAT(${createdAt}, '%Y-%m-%d')` : sql.sql`TO_CHAR(${createdAt}, 'YYYY-MM-DD')`;
    return { sql, id, createdAt, timestamp, day, textType: sql.raw(mysql ? 'CHAR' : 'TEXT') };
}

/** Compare immutable settlement coverage without projecting provider JSON. */
async function readUncoveredVoiceDays(tx: Tx, start: Date, end: Date, accountId?: string): Promise<VoiceDay[]> {
    const { sql, id, day, timestamp, createdAt } = voiceSql();
    const account = accountId ? sql.sql`AND v.${id('accountId')} = ${accountId}` : sql.empty;
    return await tx.$queryRaw<VoiceDay[]>(sql.sql`
        WITH settledDays AS (
            SELECT v.${id('accountId')}, ${day} AS ${id('dayKey')}, COUNT(*) AS ${id('settlements')}
            FROM ${id('VoiceConversation')} v
            WHERE ${createdAt} >= ${timestamp(start)} AND ${createdAt} < ${timestamp(end)} ${account}
            GROUP BY v.${id('accountId')}, ${day}
        )
        SELECT d.${id('accountId')}, d.${id('dayKey')}, r.${id('voiceCents')} AS ${id('snapshotVoiceCents')}
        FROM settledDays d
        LEFT JOIN ${id('AccountDailyCostRollup')} r
            ON r.${id('accountId')} = d.${id('accountId')} AND r.${id('dayKey')} = d.${id('dayKey')}
        WHERE r.${id('voiceConversationCount')} IS NULL OR r.${id('voiceConversationCount')} <> d.${id('settlements')}`);
}

function parseStoredUsage(payload: string | null): ReturnType<typeof hostedVoiceProviderUsageSchema.safeParse> {
    let decoded: unknown = null;
    if (payload !== null) {
        try { decoded = JSON.parse(payload); } catch { /* Invalid legacy usage remains incomplete. */ }
    }
    return hostedVoiceProviderUsageSchema.safeParse(decoded);
}

/** Reprice just missing or changed daily observations inside the caller's read snapshot. */
export async function readVoiceDayCorrections(
    tx: Tx, start: Date, end: Date, versions: readonly CostRateVersion[], accountId?: string,
): Promise<VoiceDayCorrection[]> {
    const days = await readUncoveredVoiceDays(tx, start, end, accountId);
    if (days.length === 0) return [];

    const { sql, id, createdAt, timestamp, textType } = voiceSql();
    const corrections: VoiceDayCorrection[] = [];
    const daysPerBatch = 200; // Four bound values per day leave room for paging within SQLite's 999 parameter limit.
    const pageSize = 900;
    for (let offset = 0; offset < days.length; offset += daysPerBatch) {
        const byDay = new Map<string, VoiceDayCorrection>();
        const dateRanges = days.slice(offset, offset + daysPerBatch).map(day => {
            byDay.set(`${day.accountId}\0${day.dayKey}`, { ...day, dollars: null, incomplete: false });
            const { start, end } = dayBounds(day.dayKey);
            return sql.sql`SELECT CAST(${day.accountId} AS ${textType}) AS ${id('accountId')},
                CAST(${day.dayKey} AS ${textType}) AS ${id('dayKey')},
                ${timestamp(start)} AS ${id('startAt')}, ${timestamp(end)} AS ${id('endAt')}`;
        });
        let cursor: { id: string; createdAt: Date } | undefined;
        for (;;) {
            const after = cursor ? sql.sql`WHERE (${createdAt}, v.${id('id')}) > (${timestamp(cursor.createdAt)}, ${cursor.id})`
                : sql.empty;
            // oxlint-disable-next-line perf-wall/no-prisma-await-in-loop -- Fetch bounded keyset pages for each batch of uncovered Account days.
            const rows = await tx.$queryRaw<VoicePayloadRow[]>(sql.sql`
                WITH uncoveredDays AS (${sql.join(dateRanges, ' UNION ALL ')})
                SELECT v.${id('id')}, v.${id('accountId')}, d.${id('dayKey')}, ${createdAt},
                    CAST(v.${id('providerUsage')} AS ${textType}) AS ${id('providerUsage')}
                FROM uncoveredDays d
                JOIN ${id('VoiceConversation')} v
                    ON v.${id('accountId')} = d.${id('accountId')}
                    AND ${createdAt} >= d.${id('startAt')} AND ${createdAt} < d.${id('endAt')}
                ${after}
                ORDER BY ${createdAt}, v.${id('id')}
                LIMIT ${pageSize}`);
            for (const row of rows) {
                const observedAt = new Date(storedDateTimestamp(row.createdAt));
                cursor = { id: row.id, createdAt: observedAt };
                const correction = byDay.get(`${row.accountId}\0${row.dayKey}`)!;
                const usage = parseStoredUsage(row.providerUsage);
                if (!usage.success || usage.data.llmUsageIncomplete) correction.incomplete = true;
                if (!usage.success) continue;
                const rates = rateCardEffectiveAt(versions, observedAt)!;
                correction.dollars = (correction.dollars ?? 0) + calculateHostedVoiceProviderCost(usage.data, rates.voice);
            }
            if (rows.length < pageSize) break;
        }
        corrections.push(...byDay.values());
    }
    return corrections;
}
