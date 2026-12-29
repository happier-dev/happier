import { hostedVoiceProviderUsageSchema } from '@happier-dev/protocol/voice/hostedVoice';
import { calculateHostedVoiceProviderCost } from '@happier-dev/protocol/voice/hostedVoiceCost';

import type { Tx } from '@/storage/inTx';
import { storedDateTimestamp } from '@/storage/storageSql';
import { hostedRealtimeBridgeProviderId } from '@/voice/providers/hostedRealtimeBridge';

import { dayBounds, isOperatorVoiceCostMeasured, rateCardEffectiveAt, type CostRateVersion } from './operatorCosts';
import { readUncoveredVoiceDays, voiceSql, type VoiceDay } from './operatorVoiceSettlementCoverage';

type VoiceDayCorrection = VoiceDay & { dollars: number | null; incomplete: boolean };
type VoicePayloadRow = { id: string; accountId: string; dayKey: string; providerUsage: string | null;
    createdAt: Date | bigint | number | string };

function parseStoredUsage(payload: string | null): ReturnType<typeof hostedVoiceProviderUsageSchema.safeParse> {
    let decoded: unknown = null;
    if (payload !== null) {
        try { decoded = JSON.parse(payload); } catch { /* Invalid legacy usage remains incomplete. */ }
    }
    return hostedVoiceProviderUsageSchema.safeParse(decoded);
}

/** Read one settled Hosted call within the authorized period and Account selection. */
export async function readHostedVoiceConversationUsage(
    tx: Tx, id: string, fromDay: string, toDay: string, accountId?: string,
): Promise<{ modelRequestCount: number | null } | null> {
    const call = await tx.voiceConversation.findUnique({
        where: {
            id, ...(accountId === undefined ? {} : { accountId }), providerId: hostedRealtimeBridgeProviderId,
            createdAt: { gte: dayBounds(fromDay).start, lt: dayBounds(toDay).start },
        },
        select: { providerUsage: true },
    });
    if (!call) return null;
    const usage = hostedVoiceProviderUsageSchema.safeParse(call.providerUsage);
    return { modelRequestCount: usage.data?.modelRequestCount ?? null };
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
                if (!usage.success || !isOperatorVoiceCostMeasured(usage.data)) correction.incomplete = true;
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
