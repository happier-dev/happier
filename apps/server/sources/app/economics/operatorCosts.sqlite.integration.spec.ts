import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createDeferred } from '@/testkit/createDeferred';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { inTx } from '@/storage/inTx';
import { anonymizeAccountDailyCostsInTx, materializeDailyAccountCosts, measuredVoice, refreshPriorDayVoiceCosts, seedOperatorCostRateV1 } from './operatorCosts';
import { readOperatorEconomicsOverview, readOperatorEconomicsPeriod } from './operatorEconomicsRead';
import { buildOperatorEconomicsCsv } from './operatorEconomicsCsv';
import { startRetentionWorker } from '@/app/retention/runtime/startRetentionWorker';
import { recordVerifiedPolarOrdersInTx } from '@/app/billing/revenueLedger';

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

    it('recognizes a verified yearly Plus charge during its service months', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const orderId = randomUUID();
        const order = {
            id: orderId, status: 'paid', paid: true, net_amount: 6900, currency: 'usd',
            created_at: '2026-03-01T00:00:00Z', billing_reason: 'subscription_create',
            subscription_id: 'yearly-plus-subscription', product_id: 'yearly-plus-product',
            product: { metadata: { happier_kind: 'plus', happier_interval: 'year' } },
            customer: { external_id: account.id }, metadata: { reference_id: account.id },
        };
        const env = { ...cloudEnv, HAPPIER_FEATURE_PLANS__ENABLED: 'true' };
        await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [order], account.id, env));
        const verified = { ...order, items: [
            { amount: 6900, start_timestamp: '2026-03-01T00:00:00Z', end_timestamp: '2027-03-01T00:00:00Z' },
        ] };
        await inTx(tx => recordVerifiedPolarOrdersInTx(tx, [verified, verified], account.id, env));
        const ranges = [['2026-03-01', '2026-04-01', 575], ['2026-04-01', '2026-05-01', 575],
            ['2026-03-01', '2027-03-01', 6900]] as const;
        for (const [from, to, grossCents] of ranges) {
            const period = await readOperatorEconomicsPeriod(from, to, account.id);
            expect(period.revenue).toMatchObject([{ accountId: account.id, currency: 'usd', grossCents }]);
        }
        expect((await readOperatorEconomicsPeriod('2027-03-01', '2027-04-01', account.id)).revenue).toEqual([]);
        const charge = await db.billingRevenueEntry.findUniqueOrThrow({ where: { id: `polar:order:${orderId}` } });
        expect(charge.grossCents).toBe(6900);
    });

    it('seeds version one only once and materializes estimated Voice cost off the request path', async () => {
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
        expect((await readOperatorEconomicsPeriod(dayKey, '2026-02-06', account.id)).costs)
            .toMatchObject([{ accountId: account.id, voiceCents: 315, totalCents: 315 }]);
        // A cold day remains visible in global Economics before the retention pass materializes it.
        expect((await readOperatorEconomicsPeriod(dayKey, '2026-02-06')).costs)
            .toMatchObject([{ accountId: account.id, voiceCents: 315, totalCents: 315 }]);
        expect(await seedOperatorCostRateV1({ ...cloudEnv, HAPPIER_COST_RATES__CONFIG: JSON.stringify({
            v: 1, voice: { inputPerMillionTokens: 99, cachedInputPerMillionTokens: 99,
                outputPerMillionTokens: 99, sttPerMinute: 99, ttsPerMillionCharacters: 99 },
            storageUsdPerGiBMonth: 99,
        }) })).toBe(false);
        expect(await materializeDailyAccountCosts(cloudEnv, dayKey)).toBe(1);
        const rollup = await db.accountDailyCostRollup.findUniqueOrThrow({ where: { accountId_dayKey: { accountId: account.id, dayKey } } });
        expect(rollup).toMatchObject({ voiceCents: 315, totalCents: 315 });
        expect(rollup.measuredMask & measuredVoice).toBe(0);
        expect(await db.operatorCostRateVersion.count()).toBe(1);
        const late = await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date(`${dayKey}T13:00:00.000Z`), providerUsage: {
                inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false,
            },
        } });
        expect((await readOperatorEconomicsPeriod(dayKey, '2026-02-06', account.id)).costs)
            .toMatchObject([{ accountId: account.id, voiceCents: 515, totalCents: 515 }]);
        expect((await readOperatorEconomicsPeriod(dayKey, '2026-02-06')).costs)
            .toMatchObject([{ accountId: account.id, voiceCents: 515, totalCents: 515 }]);
        expect((await readOperatorEconomicsOverview(dayKey, '2026-02-06')).costs)
            .toMatchObject({ voiceCents: 515, totalCents: 515 });
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey } },
        })).toMatchObject({ voiceCents: 315, totalCents: 315 });
        await db.voiceConversation.delete({ where: { id: late.id } });
        await inTx(tx => anonymizeAccountDailyCostsInTx(tx, account.id));
        await db.account.delete({ where: { id: account.id } });
        expect((await readOperatorEconomicsPeriod(dayKey, '2026-02-06')).costs)
            .toMatchObject([{ accountId: null, voiceCents: 315, totalCents: 315 }]);
        expect((await readOperatorEconomicsPeriod(dayKey, '2026-02-06', account.id)).costs).toEqual([]);
    });

    it('does not re-read settled prior-day Voice payloads or re-seed persisted rates at idle', async () => {
        const priorDay = '2026-03-04';
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const settleVoice = (interruptedOutputTokens = 0) => db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date(`${priorDay}T12:00:00.000Z`), providerUsage: {
                inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0, interruptedOutputTokens,
                sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false,
            },
        } });
        await settleVoice();
        expect(await refreshPriorDayVoiceCosts(cloudEnv, priorDay)).toBe(1);
        expect((await readOperatorEconomicsPeriod(priorDay, '2026-03-05', account.id)).costs)
            .toMatchObject([{ voiceCents: 200, measuredMask: measuredVoice }]);
        const requests: string[] = [];
        const stop = observeSqliteRequests({ before: ({ model, action, rawSql }) => {
            if (model === 'VoiceConversation' || rawSql?.includes('"providerUsage"')) requests.push('voicePayload');
            if (model === 'OperatorCostRateVersion' && action === 'findUnique') requests.push('seedRate');
        } });
        try {
            expect(await refreshPriorDayVoiceCosts(cloudEnv, priorDay)).toBe(0);
        } finally { stop(); }
        await settleVoice(250_000);
        expect((await readOperatorEconomicsPeriod(priorDay, '2026-03-05', account.id)).costs)
            .toMatchObject([{ voiceCents: 600, measuredMask: 0 }]);
        expect(await refreshPriorDayVoiceCosts(cloudEnv, priorDay)).toBe(1);
        const rollup = await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey: priorDay } },
        });
        expect(rollup).toMatchObject({ voiceCents: 600, voiceConversationCount: 2, measuredMask: 0 });
        expect(requests).toEqual([]);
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
        let bytes = 2 ** 30;
        const fetchImpl = vi.fn<typeof fetch>(async input => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) return Response.json({
                accountId: 'fixture-account', authorizationToken: 'fixture-token',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
            });
            if (url.pathname.endsWith('/b2_list_file_versions')) return Response.json({
                files: [{ fileName: `accounts/${account.id}/vault/one`, fileId: 'fixture-file',
                    action: 'upload', contentLength: bytes }], nextFileName: null, nextFileId: null,
            });
            throw new Error(`unexpected B2 operation: ${url.pathname}`);
        });
        expect(await materializeDailyAccountCosts(env, dayKey, fetchImpl)).toBe(1);
        const row = await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey } },
        });
        expect(row.artifactBytes).toBe(24n);
        expect(row.vaultBytes).toBe(BigInt(2 ** 30));
        expect(row.storageCents).toBe(3);
        expect(row.measuredMask & 6).toBe(6);

        // The next hourly pass on the same UTC day prices the bytes currently in this Vault.
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        fetchImpl.mockClear();
        bytes *= 2;
        const rateReads: string[] = [];
        const stop = observeSqliteRequests({ before: ({ model, action }) => {
            if (model === 'OperatorCostRateVersion' && (action === 'findUnique' || action === 'findMany')) {
                rateReads.push(action);
            }
        } });
        await materializeDailyAccountCosts(env, dayKey, fetchImpl).finally(stop);
        expect(fetchImpl).toHaveBeenCalledTimes(2);
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey } },
        })).toMatchObject({ vaultBytes: BigInt(bytes), storageCents: 7 });
        expect(rateReads).toEqual(['findMany']);

        const historyDay = '2026-02-04';
        const erasedId = `erased:${randomUUID()}`;
        await db.accountDailyCostRollup.createMany({ data: [
            { ...row, dayKey: historyDay },
            { ...row, accountId: erasedId },
        ] });
        await db.artifact.deleteMany({ where: { accountId: account.id } });
        await db.simpleCache.delete({ where: { key: `backup-vault.b2-attached.v1:${account.id}` } });
        await materializeDailyAccountCosts(env, dayKey, () => { throw new Error('Detached Vault must not be listed'); });
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey } },
        })).toMatchObject({ artifactBytes: 0n, vaultBytes: 0n, storageCents: 0, totalCents: 0 });
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey: historyDay } },
        })).toMatchObject({ artifactBytes: 24n, vaultBytes: BigInt(2 ** 30), storageCents: 3 });
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: erasedId, dayKey } },
        })).toMatchObject({ artifactBytes: 24n, vaultBytes: BigInt(2 ** 30), storageCents: 3 });
        await db.accountDailyCostRollup.deleteMany({ where: { accountId: { in: [account.id, erasedId] } } });
    });

    it('leaves storage and total zero blank until an attached Vault is measured', async () => {
        const [attached, noVault] = await Promise.all([db.account.create({ data: { publicKey: randomUUID() } }),
            db.account.create({ data: { publicKey: randomUUID() } })]);
        await db.artifact.createMany({ data: [attached, noVault].map(account => ({
            id: randomUUID(), accountId: account.id, header: new Uint8Array(1), body: new Uint8Array(1),
            headerVersion: 1, bodyVersion: 1, dataEncryptionKey: new Uint8Array(),
        })) });
        await db.simpleCache.create({ data: { key: `backup-vault.b2-attached.v1:${attached.id}`, value: '1' } });
        const exportDay = '2026-03-05';
        const voice = await db.voiceConversation.create({ data: {
            accountId: attached.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 0,
            createdAt: new Date(`${exportDay}T12:00:00.000Z`), providerUsage: {
                inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, sttAudioBytes: 0, ttsCharacters: 0,
                llmUsageIncomplete: false,
            },
        } });
        async function readCostCells(accountId: string, fromDay = exportDay) {
            const period = await readOperatorEconomicsPeriod(fromDay, '2026-03-06', accountId);
            const cells = buildOperatorEconomicsCsv(period).split('\n')
                .find(line => line.startsWith(`${accountId},`))?.split(',');
            return { voice: cells?.[6], storage: cells?.[11], total: cells?.[14] };
        }
        try {
            await materializeDailyAccountCosts(cloudEnv, exportDay);
            expect(await readCostCells(noVault.id)).toEqual({ voice: '', storage: '0', total: '' });
            await db.accountDailyCostRollup.create({ data: {
                accountId: noVault.id, dayKey: '2026-03-04', measuredMask: 6,
            } });
            expect((await readCostCells(noVault.id, '2026-03-04')).storage).toBe('0');
            expect(await readCostCells(attached.id)).toEqual({ voice: '0', storage: '', total: '' });

            const env = { ...cloudEnv, HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
                v: 1, endpoint: 'https://api.backblazeb2.com', region: 'us-west-004', bucket: 'fixture',
                bucketId: 'fixture-bucket', applicationKeyId: 'fixture-key-id', applicationKey: 'fixture-key',
            }) };
            await materializeDailyAccountCosts(env, exportDay, async input => {
                const url = new URL(String(input));
                if (url.pathname.endsWith('/b2_authorize_account')) return Response.json({
                    accountId: 'fixture-account', authorizationToken: 'fixture-token',
                    apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
                });
                if (url.pathname.endsWith('/b2_list_file_versions')) {
                    return Response.json({ files: [], nextFileName: null, nextFileId: null });
                }
                throw new Error(`unexpected B2 operation: ${url.pathname}`);
            });
            expect(await readCostCells(attached.id)).toEqual({ voice: '0', storage: '0', total: '0' });
        } finally {
            await db.voiceConversation.delete({ where: { id: voice.id } });
            await db.artifact.deleteMany({ where: { accountId: { in: [attached.id, noVault.id] } } });
            await db.simpleCache.delete({ where: { key: `backup-vault.b2-attached.v1:${attached.id}` } });
        }
    });

    it('checks the measured Vault prefixes in one writer-side read and discards a detached prefix', async () => {
        const [retained, detached] = await Promise.all([
            db.account.create({ data: { publicKey: randomUUID() } }),
            db.account.create({ data: { publicKey: randomUUID() } }),
        ]);
        const markerPrefix = 'backup-vault.b2-attached.v1:';
        const markerKeys = [retained, detached].map(({ id }) => markerPrefix + id);
        await db.simpleCache.createMany({ data: markerKeys.map(key => ({ key, value: '1' })) });
        const measuredDay = '2026-03-08';
        const env = { ...cloudEnv, HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
            v: 1, endpoint: 'https://api.backblazeb2.com', region: 'us-west-004', bucket: 'fixture',
            bucketId: 'fixture-bucket', applicationKeyId: 'fixture-key-id', applicationKey: 'fixture-key',
        }) };
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) return Response.json({
                accountId: 'fixture-account', authorizationToken: 'fixture-token',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
            });
            if (!url.pathname.endsWith('/b2_list_file_versions')) throw new Error(`Unexpected B2 operation: ${url.pathname}`);
            const { prefix } = JSON.parse(String(init?.body)) as { prefix: string };
            if (prefix.startsWith(`accounts/${detached.id}/`)) {
                await db.simpleCache.delete({ where: { key: markerPrefix + detached.id } });
            }
            return Response.json({
                files: [{ fileName: `${prefix}one`, fileId: 'fixture-file', action: 'upload', contentLength: 2 ** 30 }],
                nextFileName: null, nextFileId: null,
            });
        };
        let writerReads = 0;
        const stop = observeSqliteRequests({ before: ({ model, action, args, transactionId }) => {
            if (transactionId && model === 'SimpleCache' && (action === 'findMany' || action === 'findUnique')
                && JSON.stringify(args).includes(markerPrefix)) writerReads++;
        } });
        try {
            await materializeDailyAccountCosts(env, measuredDay, fetchImpl).finally(stop);
            expect(await db.accountDailyCostRollup.findMany({
                where: { dayKey: measuredDay, accountId: { in: [retained.id, detached.id] } },
                select: { accountId: true, vaultBytes: true },
            })).toEqual([{ accountId: retained.id, vaultBytes: BigInt(2 ** 30) }]);
            expect(writerReads).toBe(1);
        } finally {
            await db.simpleCache.deleteMany({ where: { key: { in: markerKeys } } });
            await db.accountDailyCostRollup.deleteMany({ where: { dayKey: measuredDay } });
        }
    });

    it.each(['Artifact', 'Vault'] as const)('keeps %s attribution anonymous when erasure finishes during a cost pass', async source => {
        const erased = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const retained = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const measuredDay = source === 'Artifact' ? '2026-02-21' : '2026-02-22';
        const markerKeys = (source === 'Vault' ? [erased.id, retained.id] : [retained.id])
            .map(id => `backup-vault.b2-attached.v1:${id}`);
        const artifact = await db.artifact.create({ data: {
            id: randomUUID(), accountId: erased.id, header: new Uint8Array(8), body: new Uint8Array(16),
            headerVersion: 1, bodyVersion: 1, dataEncryptionKey: new Uint8Array(),
        } });
        await db.voiceConversation.create({ data: {
            accountId: erased.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date(`${measuredDay}T12:00:00Z`), providerUsage: {
                inputTokens: 1_000_000, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 0, ttsCharacters: 0, llmUsageIncomplete: false,
            },
        } });
        await db.simpleCache.createMany({ data: markerKeys.map(key => ({ key, value: '1' })) });
        const env = { ...cloudEnv, HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
            v: 1, endpoint: 'https://api.backblazeb2.com', region: 'us-west-004', bucket: 'fixture',
            bucketId: 'fixture-bucket', applicationKeyId: 'fixture-key-id', applicationKey: 'fixture-key',
        }) };
        const listingStarted = createDeferred<void>();
        const releaseListing = createDeferred<void>();
        let pause = false;
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) return Response.json({
                accountId: 'fixture-account', authorizationToken: 'fixture-token',
                apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
            });
            if (!url.pathname.endsWith('/b2_list_file_versions')) throw new Error(`Unexpected B2 operation: ${url.pathname}`);
            const { prefix } = JSON.parse(String(init?.body)) as { prefix: string };
            if (pause && prefix.startsWith(`accounts/${retained.id}/`)) {
                listingStarted.resolve();
                await releaseListing.promise;
            }
            return Response.json({
                files: [{ fileName: `${prefix}one`, fileId: 'fixture-file', action: 'upload', contentLength: 2 ** 30 }],
                nextFileName: null, nextFileId: null,
            });
        };
        try {
            await materializeDailyAccountCosts(env, measuredDay, fetchImpl);
            const booked = await db.accountDailyCostRollup.findUniqueOrThrow({
                where: { accountId_dayKey: { accountId: erased.id, dayKey: measuredDay } },
                select: { voiceCents: true, storageCents: true, totalCents: true, artifactBytes: true, vaultBytes: true },
            });
            expect(booked).toEqual({ voiceCents: 200, storageCents: source === 'Vault' ? 3 : 0,
                totalCents: source === 'Vault' ? 203 : 200, artifactBytes: 24n,
                vaultBytes: source === 'Vault' ? BigInt(2 ** 30) : 0n });
            await db.artifact.update({ where: { id: artifact.id }, data: { body: new Uint8Array(17) } });
            pause = true;
            const sweep = materializeDailyAccountCosts(env, measuredDay, fetchImpl);
            try {
                await Promise.race([listingStarted.promise, sweep.then(() => {
                    throw new Error('The cost pass completed before listing the retained Vault');
                })]);
                await expect(deleteAccountForErasure({ accountId: erased.id })).resolves.toMatchObject({ status: 'deleted' });
            } finally {
                releaseListing.resolve();
                await sweep;
            }
            expect(await db.account.findUnique({ where: { id: erased.id } })).toBeNull();
            expect(await db.artifact.findUnique({ where: { id: artifact.id } })).toBeNull();
            expect(await db.voiceConversation.count({ where: { accountId: erased.id } })).toBe(0);
            const nextDay = new Date(Date.parse(measuredDay) + 86_400_000).toISOString().slice(0, 10);
            for (let pass = 0; pass < 2; pass++) {
                expect(await db.accountDailyCostRollup.findMany({
                    where: { dayKey: measuredDay, OR: [{ accountId: erased.id }, { accountId: { startsWith: 'erased:' } }] },
                    select: { accountId: true, voiceCents: true, storageCents: true, totalCents: true, artifactBytes: true, vaultBytes: true },
                })).toEqual([{ accountId: expect.stringMatching(/^erased:/), ...booked }]);
                const overview = await readOperatorEconomicsOverview(measuredDay, nextDay);
                expect(overview.costs).toMatchObject({ voiceCents: booked.voiceCents, storageCents: booked.storageCents + 3,
                    totalCents: booked.totalCents + 3 });
                if (pass === 0) await materializeDailyAccountCosts(env, measuredDay, fetchImpl);
            }
        } finally {
            await db.simpleCache.deleteMany({ where: { key: { in: markerKeys } } });
            await db.accountDailyCostRollup.deleteMany({ where: { dayKey: measuredDay } });
            await db.account.deleteMany({ where: { id: { in: [erased.id, retained.id] } } });
        }
    });

    it('materializes a Voice-only day with valid zero-cost usage', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const zeroDay = '2026-02-02';
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 0,
            createdAt: new Date(`${zeroDay}T13:00:00.000Z`), providerUsage: {
                inputTokens: 0, cachedInputTokens: 0, outputTokens: 0, sttAudioBytes: 0, ttsCharacters: 0,
                llmUsageIncomplete: false,
            },
        } });
        await seedOperatorCostRateV1(cloudEnv);
        await materializeDailyAccountCosts(cloudEnv, zeroDay);
        const where = { accountId_dayKey: { accountId: account.id, dayKey: zeroDay } };
        const snapshot = await db.accountDailyCostRollup.findUniqueOrThrow({ where });
        expect(snapshot).toMatchObject({ voiceCents: 0, totalCents: 0 });
        expect(snapshot.measuredMask & measuredVoice).toBe(measuredVoice);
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
        const period = await readOperatorEconomicsPeriod('2026-02-05', '2026-02-07', account.id);
        expect(period.costs).toMatchObject([{ storageCents: 5, measuredMask: 0 }]);
    });

    it('marks a period estimated when a day has no Account snapshot', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.accountDailyCostRollup.create({ data: {
            accountId: account.id, dayKey: '2026-02-05', storageCents: 3, totalCents: 3, measuredMask: 6,
        } });
        const period = await readOperatorEconomicsPeriod('2026-02-05', '2026-02-07', account.id);
        expect(period.costs).toMatchObject([{ storageCents: 3, measuredMask: 0 }]);
    });

    it('keeps materialized v1 Voice cost and prices cold days with their effective rate version', async () => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const v1 = JSON.parse(cloudEnv.HAPPIER_COST_RATES__CONFIG);
        await db.operatorCostRateVersion.upsert({ where: { version: 1 }, create: {
            version: 1, rates: v1, createdAt: new Date('2026-02-01T00:00:00.000Z'),
        }, update: { rates: v1, createdAt: new Date('2026-02-01T00:00:00.000Z') } });
        await db.operatorCostRateVersion.create({ data: {
            version: 2, rates: { ...v1, voice: { ...v1.voice, sttPerMinute: 0.5 } },
            createdAt: new Date('2026-02-06T00:00:00.000Z'),
        } });
        for (const day of ['2026-02-04', '2026-02-05', '2026-02-07']) {
            await db.voiceConversation.create({ data: {
                accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
                createdAt: new Date(`${day}T12:00:00.000Z`), providerUsage: {
                    inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
                    sttAudioBytes: 48_000 * 60, ttsCharacters: 0, llmUsageIncomplete: false,
                },
            } });
        }
        await db.accountDailyCostRollup.create({ data: {
            accountId: account.id, dayKey: '2026-02-05', voiceCents: 20, totalCents: 20, measuredMask: 1,
        } });
        const period = await readOperatorEconomicsPeriod('2026-02-04', '2026-02-08', account.id);
        expect(period.costs).toMatchObject([{ voiceCents: 90, totalCents: 90 }]);
        await materializeDailyAccountCosts(cloudEnv, '2026-02-05');
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: account.id, dayKey: '2026-02-05' } },
        })).toMatchObject({ voiceCents: 20 });

        const erased = await db.account.create({ data: { publicKey: randomUUID() } });
        await db.voiceConversation.create({ data: {
            accountId: erased.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date('2026-01-15T12:00:00.000Z'), providerUsage: {
                inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 48_000 * 60, ttsCharacters: 0, llmUsageIncomplete: false,
            },
        } });
        await db.accountDailyCostRollup.create({ data: {
            accountId: erased.id, dayKey: '2026-01-15', voiceCents: 20, totalCents: 20, measuredMask: 1,
        } });
        await inTx(tx => anonymizeAccountDailyCostsInTx(tx, erased.id));
        await db.account.delete({ where: { id: erased.id } });
        expect((await readOperatorEconomicsPeriod('2026-01-15', '2026-01-16')).costs)
            .toMatchObject([{ accountId: null, voiceCents: 20, totalCents: 20 }]);
    });

    it.each(['successful sweep', 'failed sweep'] as const)('materializes current storage and late Voice costs after a %s', async (outcome) => {
        const account = await db.account.create({ data: { publicKey: randomUUID() } });
        const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
        const today = new Date().toISOString().slice(0, 10);
        await db.accountDailyCostRollup.create({ data: {
            accountId: account.id, dayKey: yesterday, artifactBytes: 123n, vaultBytes: 456n,
            storageCents: 7, totalCents: 7, measuredMask: 6,
        } });
        await db.artifact.create({ data: {
            id: randomUUID(), accountId: account.id, header: new Uint8Array(8), body: new Uint8Array(16),
            headerVersion: 1, bodyVersion: 1, dataEncryptionKey: new Uint8Array(),
        } });
        await db.voiceConversation.create({ data: {
            accountId: account.id, providerId: 'fixture', providerConversationId: randomUUID(), durationSeconds: 60,
            createdAt: new Date(`${yesterday}T12:00:00.000Z`), providerUsage: {
                inputTokens: 0, cachedInputTokens: 0, outputTokens: 0,
                sttAudioBytes: 48_000 * 60, ttsCharacters: 0, llmUsageIncomplete: false,
            },
        } });
        const reclaimStorage = vi.fn(async () => {
            if (outcome === 'failed sweep') throw new Error('SQLite storage reclamation failed');
        });
        const worker = startRetentionWorker({ readEnv: async () => cloudEnv, reclaimStorage });
        try {
            await vi.waitFor(async () => {
                expect(reclaimStorage).toHaveBeenCalledTimes(1);
                const lock = await db.globalLock.findUnique({ where: { key: 'server.retention.sweep' } });
                expect(lock).toBeNull();
            }, { timeout: 30_000 });
            const row = await db.accountDailyCostRollup.findUnique({
                where: { accountId_dayKey: { accountId: account.id, dayKey: today } },
            });
            expect(row?.artifactBytes).toBe(24n);
            const prior = await db.accountDailyCostRollup.findUniqueOrThrow({
                where: { accountId_dayKey: { accountId: account.id, dayKey: yesterday } },
            });
            expect(prior).toMatchObject({ artifactBytes: 123n, vaultBytes: 456n, storageCents: 7 });
            const period = await readOperatorEconomicsPeriod(yesterday, today, account.id);
            expect(period.costs[0]?.voiceCents).toBeGreaterThan(0);
            expect(period.costs[0]?.storageCents).toBe(7);
        } finally { worker.stop(); }
    });
});
