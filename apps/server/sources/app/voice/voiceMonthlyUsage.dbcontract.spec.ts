import { randomUUID } from 'node:crypto';

import { afterAll, beforeAll, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { getActivePrismaRuntime } from '@/storage/prisma';
import { storageSql } from '@/storage/storageSql';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { hostedRealtimeBridgeProviderId } from '@/voice/providers/hostedRealtimeBridge';
import { splitHostedVoiceCharge, unmeteredVoiceGrant } from './hostedVoiceBillingSeconds';
import { readVoiceUnsettledRowsInTx, voiceMonthlyUsedSql } from './voiceMonthlyUsageSql';

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'voice-monthly-sql-', initAuth: false, env: {} });
}, 120_000);
afterAll(async () => { await harness?.close(); });

it('projects identical monthly and pack charge on SQLite, PostgreSQL, and MySQL', async () => {
    const now = new Date('2026-12-06T12:00:00.000Z');
    const account = await db.account.create({ data: { publicKey: `pk-${randomUUID()}` } });
    await db.voiceConversation.createMany({ data: [
        { accountId: account.id, providerId: hostedRealtimeBridgeProviderId,
            providerConversationId: `hosted-${randomUUID()}`, durationSeconds: 30, billedUnits: 11,
            grantedBy: 'subscription', grantPeriodKey: '2026-12' },
        { accountId: account.id, providerId: 'legacy_voice',
            providerConversationId: `legacy-${randomUUID()}`, durationSeconds: 7,
            grantedBy: 'subscription', grantPeriodKey: '2026-12' },
    ] });
    const active = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: '2026-12',
        grantedBy: 'subscription', purpose: 'dictation', reservedSeconds: 9, packReservedSeconds: 2,
        expiresAt: new Date('2026-12-06T12:01:00.000Z') } });
    const expired = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: '2026-12',
        grantedBy: 'subscription', purpose: 'dictation', reservedSeconds: 10, packReservedSeconds: 1,
        attestedDurationSeconds: 5, expiresAt: new Date('2026-12-06T11:59:00.000Z') } });
    const priorMonth = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: '2026-11',
        grantedBy: 'subscription', purpose: 'conversation', reservedSeconds: 5, packReservedSeconds: 5,
        expiresAt: new Date('2026-12-06T12:01:00.000Z') } });
    const renewable = await db.voiceSessionLease.create({ data: { accountId: account.id, periodKey: '2026-12',
        grantedBy: unmeteredVoiceGrant, purpose: 'conversation', reservedSeconds: 1200,
        expiresAt: new Date('2026-12-06T12:01:00.000Z') } });

    const sql = getActivePrismaRuntime();
    const { identifier: id } = storageSql();
    const [projection, rows] = await inTx(async tx => {
        const [used] = await tx.$queryRaw<Array<{ used: number | bigint }>>(sql.sql`
            SELECT ${voiceMonthlyUsedSql(sql.sql`${account.id}`, '2026-12', now)} AS ${id('used')}
        `);
        return [used, await readVoiceUnsettledRowsInTx(tx, account.id, '2026-12', now)] as const;
    });
    expect(Number(projection?.used)).toBe(24);
    for (const [lease, raw] of [[active, 9], [expired, 5], [priorMonth, 5]] as const) {
        expect(rows.find(row => row.id === lease.id)).toMatchObject(splitHostedVoiceCharge(lease, raw));
    }
    expect(rows.find(row => row.id === renewable.id)).toMatchObject({ monthlySeconds: 0, packSeconds: 0 });
});
