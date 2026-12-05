import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { inTx } from '@/storage/inTx';
import { anonymizeAccountDailyCostsInTx, materializeDailyAccountCosts, seedOperatorCostRateV1 } from './operatorCosts';
import { readOperatorEconomicsPeriod } from './operatorEconomicsRead';

const dayKey = '2026-02-05';
const cloudEnv = {
    HAPPIER_PLANS__CONFIG: 'cloud',
    HAPPIER_COST_RATES__CONFIG: JSON.stringify({ v: 1, voice: {
        inputPerMillionTokens: 2, cachedInputPerMillionTokens: 0.5,
        outputPerMillionTokens: 8, sttPerMinute: 0.2, ttsPerMillionCharacters: 10,
    }, storageUsdPerGiBMonth: 1 }),
};

describe('operator cost sources on SQLite', () => {
    let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
    beforeAll(async () => {
        harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-operator-cost-', initAuth: false, initEncrypt: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('seeds version one only once and materializes measured Voice cost off the request path', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date(`${dayKey}T12:00:00.000Z`), providerUsage: {
                inputTokens: 1_000_000, cachedInputTokens: 250_000, outputTokens: 100_000,
                interruptedInputTokens: 20_000, interruptedOutputTokens: 10_000,
                sttAudioBytes: 48_000 * 60, ttsCharacters: 40_000, llmUsageIncomplete: false,
            },
        } });
        expect(await db.accountDailyCostRollup.count({ where: { accountId: account.id } })).toBe(0);
        expect(await seedOperatorCostRateV1(cloudEnv)).toBe(true);
        expect((await readOperatorEconomicsPeriod(cloudEnv, dayKey, '2026-02-06', account.id)).costs)
            .toMatchObject([{ accountId: account.id, voiceCents: 315, totalCents: 315 }]);
        expect(await seedOperatorCostRateV1({ ...cloudEnv, HAPPIER_COST_RATES__CONFIG: JSON.stringify({
            v: 1, voice: { inputPerMillionTokens: 99, cachedInputPerMillionTokens: 99,
                outputPerMillionTokens: 99, sttPerMinute: 99, ttsPerMillionCharacters: 99 },
            storageUsdPerGiBMonth: 99,
        }) })).toBe(false);
        expect(await materializeDailyAccountCosts(cloudEnv, dayKey)).toBe(1);
        const rollup = await db.accountDailyCostRollup.findUniqueOrThrow({ where: { accountId_dayKey: { accountId: account.id, dayKey } } });
        expect(rollup).toMatchObject({ voiceCents: 315, totalCents: 315 });
        expect(rollup.measuredMask & 1).toBe(1);
        expect(await db.operatorCostRateVersion.count()).toBe(1);
        await inTx(tx => anonymizeAccountDailyCostsInTx(tx, account.id));
        await db.account.delete({ where: { id: account.id } });
        expect((await readOperatorEconomicsPeriod(cloudEnv, dayKey, '2026-02-06')).costs)
            .toMatchObject([{ accountId: null, voiceCents: 315, totalCents: 315 }]);
        expect((await readOperatorEconomicsPeriod(cloudEnv, dayKey, '2026-02-06', account.id)).costs).toEqual([]);
    });

    it('does no rate or rollup work without the plans feature', async () => {
        expect(await seedOperatorCostRateV1({ HAPPIER_COST_RATES__CONFIG: cloudEnv.HAPPIER_COST_RATES__CONFIG })).toBe(false);
        expect(await materializeDailyAccountCosts({}, dayKey)).toBe(0);
    });

    it('snapshots Artifact bytes and Account-prefix Vault bytes from their storage owners', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.artifact.create({ data: {
            id: randomUUID(), accountId: account.id, header: new Uint8Array(8), body: new Uint8Array(16),
            headerVersion: 1, bodyVersion: 1, dataEncryptionKey: new Uint8Array(),
        } });
        await db.simpleCache.create({ data: { key: `backup-vault.b2-attached.v1:${account.id}`, value: '1' } });
        const env = { ...cloudEnv, HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
            v: 1, endpoint: 'https://api.backblazeb2.com', region: 'us-west-004', bucket: 'fixture',
            bucketId: 'fixture-bucket', applicationKeyId: 'fixture-key-id', applicationKey: 'fixture-key',
        }) };
        const fetchImpl: typeof fetch = async input => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) return Response.json({
                accountId: 'fixture-account', authorizationToken: 'fixture-token',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
            });
            if (url.pathname.endsWith('/b2_list_file_versions')) return Response.json({
                files: [{ fileName: `accounts/${account.id}/vault/one`, fileId: 'fixture-file',
                    action: 'upload', contentLength: 2 ** 30 }], nextFileName: null, nextFileId: null,
            });
            throw new Error(`unexpected B2 operation: ${url.pathname}`);
        };
        expect(await materializeDailyAccountCosts(env, dayKey, fetchImpl)).toBe(1);
        const row = await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey } },
        });
        expect(row.artifactBytes).toBe(24n);
        expect(row.vaultBytes).toBe(BigInt(2 ** 30));
        expect(row.storageCents).toBe(3);
        expect(row.measuredMask & 6).toBe(6);
    });

    it('does not label incomplete provider usage as measured Voice cost', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 30,
            createdAt: new Date(`${dayKey}T13:00:00.000Z`), providerUsage: {
                inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 48_000 * 30, ttsCharacters: 0, llmUsageIncomplete: true,
            },
        } });
        await materializeDailyAccountCosts(cloudEnv, dayKey);
        const row = await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey } },
        });
        expect(row.voiceCents).toBe(10);
        expect(row.measuredMask & 1).toBe(0);
    });

    it('does not label a period measured when one day lacks a storage snapshot', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.accountDailyCostRollup.createMany({ data: [
            { accountId: account.id, dayKey: '2026-02-05', storageCents: 2, totalCents: 2, measuredMask: 2 },
            { accountId: account.id, dayKey: '2026-02-06', storageCents: 3, totalCents: 3, measuredMask: 0 },
        ] });
        const period = await readOperatorEconomicsPeriod(cloudEnv, '2026-02-05', '2026-02-07', account.id);
        expect(period.costs).toMatchObject([{ storageCents: 5, measuredMask: 0 }]);
    });
});
