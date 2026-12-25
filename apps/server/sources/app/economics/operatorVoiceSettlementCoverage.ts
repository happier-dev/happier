import type { Tx } from '@/storage/inTx';
import { getDbProviderFromEnv } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';

export type VoiceDay = { accountId: string; dayKey: string; snapshotVoiceCents: number | null };

export function voiceSql() {
    const { sql, identifier: id, mysql } = storageSql();
    const sqlite = getDbProviderFromEnv(process.env, 'postgres') === 'sqlite';
    const createdAt = sql.sql`v.${id('createdAt')}`;
    const timestamp = (at: Date) => sqlite ? sql.sql`${at.getTime()}`
        : mysql ? sql.sql`${at}` : sql.sql`CAST(${at.toISOString()} AS TIMESTAMP)`;
    const day = sqlite ? sql.sql`DATE(${createdAt} / 1000.0, 'unixepoch')`
        : mysql ? sql.sql`DATE_FORMAT(${createdAt}, '%Y-%m-%d')` : sql.sql`TO_CHAR(${createdAt}, 'YYYY-MM-DD')`;
    return { sql, id, createdAt, timestamp, day, textType: sql.raw(mysql ? 'CHAR' : 'TEXT') };
}

/** A settled call's use grew after its day was figured: have that day figured again. */
export async function reopenVoiceDayInTx(tx: Tx, accountId: string, settledAt: Date): Promise<void> {
    await tx.accountDailyCostRollup.updateMany({
        where: { accountId, dayKey: settledAt.toISOString().slice(0, 10) }, data: { voiceConversationCount: null },
    });
}

/** Compare settlement coverage without projecting provider JSON. */
export async function readUncoveredVoiceDays(tx: Tx, start: Date, end: Date, accountId?: string): Promise<VoiceDay[]> {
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
