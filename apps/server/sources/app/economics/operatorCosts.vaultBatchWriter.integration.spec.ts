import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { measuredArtifactBytes } from '@happier-dev/protocol/home/economics';

import { db, initDbPglite, shutdownDbPglite } from '@/storage/db';
import { openPgliteDatabase } from '@/storage/openPgliteDatabase';
import { applyEnvValues, restoreEnv, snapshotEnv } from '@/testkit/env';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observePrismaRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { applyPostgresMigrations } from '../../../scripts/prismaMigrations';
import {
    materializeDailyAccountCosts,
    measuredStorageCost,
    measuredVaultBytes,
    measuredVoice,
    seedOperatorCostRateV1,
} from './operatorCosts';

type ProviderKind = 'sqlite' | 'pglite';

const MARKER_PREFIX = 'backup-vault.b2-attached.v1:';
const GIB = 2 ** 30;
const EXTRA_MASK_BIT = 8;

const b2Env: NodeJS.ProcessEnv = {
    HAPPIER_PLANS__CONFIG: 'cloud',
    HAPPIER_COST_RATES__CONFIG: JSON.stringify({
        v: 1,
        voice: {
            inputPerMillionTokens: 2,
            cachedInputPerMillionTokens: 0.5,
            outputPerMillionTokens: 8,
            sttPerMinute: 0.2,
            ttsPerMillionCharacters: 10,
        },
        // 30 USD/GiB-month => 1 USD/GiB-day => 100 cents per GiB (exact integer math for GiB multiples).
        storageUsdPerGiBMonth: 30,
    }),
    HAPPIER_BACKUP_VAULT__B2: JSON.stringify({
        v: 1,
        endpoint: 'https://api.backblazeb2.com',
        region: 'us-west-004',
        bucket: 'fixture',
        bucketId: 'fixture-bucket',
        applicationKeyId: 'fixture-key-id',
        applicationKey: 'fixture-key',
    }),
};

function countTableVerb(
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>,
    verb: string,
    table: string,
): number {
    const normalizedVerb = verb.toUpperCase();
    return (summary.sqlFingerprints ?? [])
        .filter(fp => fp.verb.toUpperCase() === normalizedVerb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function accountIdFromVaultPrefix(prefix: string): string {
    const match = /^accounts\/([^/]+)\/vault\//.exec(prefix);
    if (!match) throw new Error(`Unexpected vault prefix: ${prefix}`);
    return match[1]!;
}

async function setupProvider(provider: ProviderKind): Promise<() => Promise<void>> {
    if (provider === 'sqlite') {
        const harness: LightSqliteHarness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w101-3-opcosts-sqlite-',
            initAuth: false,
            initEncrypt: false,
        });
        return async () => {
            await harness.close();
        };
    }

    const envBackup = snapshotEnv();
    const dataDir = await mkdtemp(join(tmpdir(), 'happier-w101-3-opcosts-pglite-'));
    try {
        const pgliteDir = join(dataDir, 'pglite');
        const migrator = await openPgliteDatabase(pgliteDir);
        try {
            await applyPostgresMigrations({
                db: migrator,
                migrationsDir: resolve(process.cwd(), 'prisma/migrations'),
            });
        } finally {
            await migrator.close();
        }
        applyEnvValues({
            HAPPIER_DB_PROVIDER: 'pglite',
            HAPPY_DB_PROVIDER: 'pglite',
            HAPPIER_SERVER_LIGHT_DATA_DIR: dataDir,
            HAPPY_SERVER_LIGHT_DATA_DIR: dataDir,
            HAPPIER_SERVER_LIGHT_DB_DIR: undefined,
            HAPPY_SERVER_LIGHT_DB_DIR: undefined,
            HAPPIER_SQL_TELEMETRY: '1',
            HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
        });
        await initDbPglite();
        await db.$connect();
    } catch (error) {
        await shutdownDbPglite().catch(() => {});
        restoreEnv(envBackup);
        await rm(dataDir, { recursive: true, force: true });
        throw error;
    }

    return async () => {
        try {
            await shutdownDbPglite();
        } finally {
            restoreEnv(envBackup);
            await rm(dataDir, { recursive: true, force: true });
        }
    };
}

async function observeRollupTx<T>(run: () => Promise<T>): Promise<{
    result: T;
    summary: NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;
    txMaxInFlight: number;
    txWriteOps: number;
    txUpsertOps: number;
    txVaultMarkerReads: number;
}> {
    const inFlightByTx = new Map<string, number>();
    let txMaxInFlight = 0;
    let txWriteOps = 0;
    let txUpsertOps = 0;
    let txVaultMarkerReads = 0;

    const stop = observePrismaRequests(db, {
        before: ({ model, action, args, rawSql, transactionId }) => {
            if (!transactionId) return;
            const next = (inFlightByTx.get(transactionId) ?? 0) + 1;
            inFlightByTx.set(transactionId, next);
            if (next > txMaxInFlight) txMaxInFlight = next;

            if (model === 'SimpleCache' && (action === 'findMany' || action === 'findUnique')
                && JSON.stringify(args).includes(MARKER_PREFIX)) {
                txVaultMarkerReads += 1;
            }
            const sqlText = typeof rawSql === 'string'
                ? rawSql
                : typeof args === 'object' && args !== null && 'query' in args && typeof (args as { query?: unknown }).query === 'string'
                    ? (args as { query: string }).query
                    : undefined;
            if (model === 'AccountDailyCostRollup'
                && (action === 'upsert' || action === 'upsertOne'
                    || action === 'create' || action === 'createOne' || action === 'createMany'
                    || action === 'update' || action === 'updateOne' || action === 'updateMany')) {
                txWriteOps += 1;
                if (action === 'upsert' || action === 'upsertOne') txUpsertOps += 1;
            } else if (action === 'executeRaw' && typeof sqlText === 'string' && sqlText.includes('AccountDailyCostRollup')) {
                txWriteOps += 1;
            }
        },
        after: ({ transactionId }) => {
            if (!transactionId) return;
            const remaining = (inFlightByTx.get(transactionId) ?? 1) - 1;
            if (remaining <= 0) inFlightByTx.delete(transactionId);
            else inFlightByTx.set(transactionId, remaining);
        },
    });

    try {
        const captured = await captureSqlTelemetry(run);
        if (!captured.summary) throw new Error('Expected SQL telemetry summary to be captured');
        return {
            result: captured.result,
            summary: captured.summary,
            txMaxInFlight,
            txWriteOps,
            txUpsertOps,
            txVaultMarkerReads,
        };
    } finally {
        stop();
    }
}

describe.each(['sqlite', 'pglite'] as const)('operatorCosts batched vault rollup writer (%s)', (provider) => {
    let teardown: (() => Promise<void>) | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        teardown = await setupProvider(provider);
    }, 180_000);

    afterEach(async () => {
        await db.voiceConversation.deleteMany();
        await db.artifact.deleteMany();
        await db.accountDailyCostRollup.deleteMany();
        await db.simpleCache.deleteMany({ where: { key: { startsWith: MARKER_PREFIX } } });
        await db.operatorCostRateVersion.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        try {
            await teardown?.();
        } finally {
            vi.unstubAllEnvs();
        }
    }, 60_000);

    it('batches vault rollup creates & updates inside Serializable tx (O(N) -> O(1) chunks), preserves txMaxInFlight=1 & serial B2 reads, and produces exact rows across create/update/noop passes', async () => {
        await seedOperatorCostRateV1(b2Env);

        const dayKey = '2026-03-10';
        const historyDay = '2026-03-09';

        // 65 fresh vault accounts (> 59 createMany chunk boundary -> 2 INSERTs)
        // + 70 existing vault accounts (> 63 CASE UPDATE chunk boundary -> 2 UPDATEs)
        // + 5 concurrently detached vault accounts (must be discarded)
        // + 1 unchanged vault account (must be skipped)
        const freshIds = Array.from({ length: 65 }, () => randomUUID());
        const existingIds = Array.from({ length: 70 }, () => randomUUID());
        const detachedIds = Array.from({ length: 5 }, () => randomUUID());
        const unchangedId = randomUUID();
        const allIds = [...freshIds, ...existingIds, ...detachedIds, unchangedId];

        await db.account.createMany({
            data: allIds.map(id => ({ id, publicKey: `pk-${id}` })),
        });
        await db.simpleCache.createMany({
            data: allIds.map(id => ({ key: `${MARKER_PREFIX}${id}`, value: '1' })),
        });

        // Pre-existing rollups on dayKey (with non-zero other cost columns and extra measuredMask bit 8 to verify preservation)
        const otherCostTotal = 17 + 3 + 5 + 2 + 1 + 4; // 32 cents
        await db.accountDailyCostRollup.createMany({
            data: [
                ...existingIds.map(accountId => ({
                    accountId,
                    dayKey,
                    voiceCents: 10,
                    voiceConversationCount: 0,
                    analyticsCents: 17,
                    growthCents: 3,
                    alwaysOnCents: 5,
                    sandboxCents: 2,
                    relayCents: 1,
                    resetsEstimatedCents: 4,
                    storageCents: 50,
                    totalCents: 10 + 50 + otherCostTotal,
                    measuredMask: EXTRA_MASK_BIT | measuredArtifactBytes,
                    artifactBytes: 100n,
                    vaultBytes: BigInt(Math.floor(GIB / 2)),
                })),
                // Unchanged account: already matches 2 GiB vault, 0 artifacts, 0 voice, full storage mask
                {
                    accountId: unchangedId,
                    dayKey,
                    voiceCents: 0,
                    voiceConversationCount: 0,
                    storageCents: 200,
                    totalCents: 200,
                    measuredMask: measuredArtifactBytes | measuredVaultBytes | measuredStorageCost,
                    artifactBytes: 0n,
                    vaultBytes: BigInt(2 * GIB),
                },
                // Historical day rows that must remain untouched
                {
                    accountId: existingIds[0]!,
                    dayKey: historyDay,
                    voiceCents: 77,
                    storageCents: 88,
                    totalCents: 165,
                    measuredMask: measuredVoice | measuredArtifactBytes | measuredVaultBytes | measuredStorageCost,
                    artifactBytes: 123n,
                    vaultBytes: 456n,
                },
            ],
        });

        // Add voice conversations (20 cents each) + artifacts (40 bytes each) to 5 fresh + 5 existing accounts
        const voiceAndArtifactIds = new Set([...freshIds.slice(0, 5), ...existingIds.slice(0, 5)]);
        await db.voiceConversation.createMany({
            data: [...voiceAndArtifactIds].map(accountId => ({
                accountId,
                providerId: 'fixture',
                providerConversationId: `vc-${accountId}`,
                durationSeconds: 60,
                createdAt: new Date(`${dayKey}T12:00:00.000Z`),
                providerUsage: {
                    inputTokens: 0,
                    cachedInputTokens: 0,
                    outputTokens: 0,
                    sttAudioBytes: 48_000 * 60,
                    ttsCharacters: 0,
                    llmUsageIncomplete: false,
                },
            })),
        });
        await db.artifact.createMany({
            data: [...voiceAndArtifactIds].map(accountId => ({
                id: randomUUID(),
                accountId,
                header: new Uint8Array(16),
                body: new Uint8Array(24),
                headerVersion: 1,
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array(),
            })),
        });

        const detachedSet = new Set<string>(detachedIds);
        const vaultBytesByAccount = new Map<string, number>();
        freshIds.forEach((id, idx) => vaultBytesByAccount.set(id, ((idx % 4) + 1) * GIB));
        existingIds.forEach((id, idx) => vaultBytesByAccount.set(id, ((idx % 5) + 1) * GIB + Math.floor(GIB / 3)));
        detachedIds.forEach(id => vaultBytesByAccount.set(id, 3 * GIB));
        vaultBytesByAccount.set(unchangedId, 2 * GIB);

        let b2InFlight = 0;
        let b2MaxInFlight = 0;
        const makeFetch = (detachOnRead: boolean): typeof fetch => async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) {
                return Response.json({
                    accountId: 'fixture-account',
                    authorizationToken: 'fixture-token',
                    apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
                });
            }
            if (!url.pathname.endsWith('/b2_list_file_versions')) {
                throw new Error(`Unexpected B2 operation: ${url.pathname}`);
            }
            b2InFlight += 1;
            if (b2InFlight > b2MaxInFlight) b2MaxInFlight = b2InFlight;
            try {
                const { prefix } = JSON.parse(String(init?.body)) as { prefix: string };
                const accountId = accountIdFromVaultPrefix(prefix);
                if (detachOnRead && detachedSet.has(accountId)) {
                    await db.simpleCache.deleteMany({ where: { key: `${MARKER_PREFIX}${accountId}` } });
                }
                const bytes = vaultBytesByAccount.get(accountId) ?? 0;
                return Response.json({
                    files: [{ fileName: `${prefix}snap`, fileId: 'fixture-file', action: 'upload', contentLength: bytes }],
                    nextFileName: null,
                    nextFileId: null,
                });
            } finally {
                b2InFlight -= 1;
            }
        };

        // Pass 1: 65 creates + 70 updates = 135 written vault rows (5 detached discarded, 1 unchanged skipped)
        const pass1 = await observeRollupTx(() => materializeDailyAccountCosts(b2Env, dayKey, makeFetch(true)));
        const pass1Inserts = countTableVerb(pass1.summary, 'INSERT', 'AccountDailyCostRollup');
        const pass1Updates = countTableVerb(pass1.summary, 'UPDATE', 'AccountDailyCostRollup');
        const pass1Writes = pass1Inserts + pass1Updates;

        // Functional parity checks (always checked even on RED)
        expect(pass1.result, `[${provider}] pass1 written count`).toBe(135);
        expect(b2MaxInFlight, `[${provider}] B2 readStorage must stay strictly serial`).toBe(1);
        expect(pass1.txMaxInFlight, `[${provider}] txMaxInFlight must stay 1`).toBe(1);
        expect(pass1.txVaultMarkerReads, `[${provider}] one writer-side vault marker read`).toBe(1);

        // Cost contract: 135 rows across 2 createMany chunks (59+6) + 2 CASE UPDATE chunks (63+7) = 4 write statements
        expect.soft(pass1Writes, `[${provider}] pass1 AccountDailyCostRollup SQL writes (65 creates + 70 updates)`).toBe(4);
        expect.soft(pass1Inserts, `[${provider}] pass1 INSERT statements (65 rows / 59 chunk)`).toBe(2);
        expect.soft(pass1Updates, `[${provider}] pass1 UPDATE statements (70 rows / 63 chunk)`).toBe(2);
        expect.soft(pass1.txWriteOps, `[${provider}] pass1 Prisma write ops inside Serializable tx`).toBe(4);
        expect.soft(pass1.txUpsertOps, `[${provider}] pass1 individual upsert ops inside Serializable tx`).toBe(0);

        // Verify EVERY row in DB matches exact expected values
        const pass1Rows = await db.accountDailyCostRollup.findMany({ where: { dayKey } });
        const pass1ByAccount = new Map(pass1Rows.map(r => [r.accountId, r]));
        expect(pass1Rows.length).toBe(136); // 65 fresh + 70 existing + 1 unchanged (0 detached)

        for (const id of detachedIds) {
            expect(pass1ByAccount.has(id), `[${provider}] detached account ${id} must not be written`).toBe(false);
        }
        const expectedStorageMask = measuredArtifactBytes | measuredVaultBytes | measuredStorageCost;
        for (const id of freshIds) {
            const row = pass1ByAccount.get(id)!;
            expect(row).toBeDefined();
            const hasVoice = voiceAndArtifactIds.has(id);
            const artifactBytes = hasVoice ? 40 : 0;
            const vaultBytes = vaultBytesByAccount.get(id)!;
            const expectedStorageCents = Math.round(((artifactBytes + vaultBytes) / GIB) * 100);
            const expectedVoiceCents = hasVoice ? 20 : 0;
            expect(row).toMatchObject({
                accountId: id,
                dayKey,
                voiceCents: expectedVoiceCents,
                voiceConversationCount: hasVoice ? 1 : 0,
                storageCents: expectedStorageCents,
                totalCents: expectedVoiceCents + expectedStorageCents,
                measuredMask: expectedStorageMask | (hasVoice ? measuredVoice : 0),
                artifactBytes: BigInt(artifactBytes),
                vaultBytes: BigInt(vaultBytes),
            });
            expect(row.updatedAt).toBeInstanceOf(Date);
            expect(Number.isFinite(row.updatedAt.getTime())).toBe(true);
        }
        for (const id of existingIds) {
            const row = pass1ByAccount.get(id)!;
            expect(row).toBeDefined();
            const hasVoice = voiceAndArtifactIds.has(id);
            const artifactBytes = hasVoice ? 40 : 0;
            const vaultBytes = vaultBytesByAccount.get(id)!;
            // The first Account has 579 byte-days and 88 cents booked earlier in the month.
            const earlier = id === existingIds[0] ? { bytes: 579, cents: 88 } : { bytes: 0, cents: 0 };
            const expectedStorageCents = Math.round(((earlier.bytes + artifactBytes + vaultBytes) / GIB) * 100) - earlier.cents;
            const expectedVoiceCents = hasVoice ? 20 : 0;
            expect(row).toMatchObject({
                accountId: id,
                dayKey,
                voiceCents: expectedVoiceCents,
                voiceConversationCount: hasVoice ? 1 : 0,
                analyticsCents: 17,
                growthCents: 3,
                alwaysOnCents: 5,
                sandboxCents: 2,
                relayCents: 1,
                resetsEstimatedCents: 4,
                storageCents: expectedStorageCents,
                totalCents: expectedVoiceCents + expectedStorageCents + otherCostTotal,
                measuredMask: EXTRA_MASK_BIT | expectedStorageMask | (hasVoice ? measuredVoice : 0),
                artifactBytes: BigInt(artifactBytes),
                vaultBytes: BigInt(vaultBytes),
            });
            expect(row.updatedAt).toBeInstanceOf(Date);
            expect(Number.isFinite(row.updatedAt.getTime())).toBe(true);
        }
        expect(await db.accountDailyCostRollup.findUniqueOrThrow({
            where: { accountId_dayKey: { accountId: existingIds[0]!, dayKey: historyDay } },
        })).toMatchObject({
            voiceCents: 77, storageCents: 88, totalCents: 165, artifactBytes: 123n, vaultBytes: 456n,
        });

        // Pass 2: Bump every surviving vault size by +1 GiB -> 135 pure updates (ceil(135/63) = 3 CASE UPDATEs, 0 INSERTs)
        for (const id of [...freshIds, ...existingIds]) {
            vaultBytesByAccount.set(id, (vaultBytesByAccount.get(id) ?? 0) + GIB);
        }
        b2MaxInFlight = 0;
        const pass2 = await observeRollupTx(() => materializeDailyAccountCosts(b2Env, dayKey, makeFetch(false)));
        const pass2Inserts = countTableVerb(pass2.summary, 'INSERT', 'AccountDailyCostRollup');
        const pass2Updates = countTableVerb(pass2.summary, 'UPDATE', 'AccountDailyCostRollup');

        expect(pass2.result, `[${provider}] pass2 written count`).toBe(135);
        expect(b2MaxInFlight, `[${provider}] pass2 B2 readStorage serial`).toBe(1);
        expect(pass2.txMaxInFlight, `[${provider}] pass2 txMaxInFlight`).toBe(1);
        expect.soft(pass2Inserts, `[${provider}] pass2 INSERT statements`).toBe(0);
        expect.soft(pass2Updates, `[${provider}] pass2 UPDATE statements (135 rows across 3 chunks)`).toBe(3);
        expect.soft(pass2.txWriteOps, `[${provider}] pass2 Prisma write ops inside Serializable tx`).toBe(3);
        expect.soft(pass2.txUpsertOps, `[${provider}] pass2 individual upsert ops inside Serializable tx`).toBe(0);

        const pass2Rows = await db.accountDailyCostRollup.findMany({ where: { dayKey } });
        const pass2ByAccount = new Map(pass2Rows.map(r => [r.accountId, r]));
        for (const id of [...freshIds, ...existingIds]) {
            const beforeRow = pass1ByAccount.get(id)!;
            const afterRow = pass2ByAccount.get(id)!;
            expect(afterRow.vaultBytes).toBe(beforeRow.vaultBytes + BigInt(GIB));
            expect(afterRow.storageCents).toBe(beforeRow.storageCents + 100);
            expect(afterRow.totalCents).toBe(beforeRow.totalCents + 100);
            expect(afterRow.measuredMask).toBe(beforeRow.measuredMask);
            expect(afterRow.analyticsCents).toBe(beforeRow.analyticsCents);
            expect(afterRow.updatedAt.getTime()).toBeGreaterThanOrEqual(beforeRow.updatedAt.getTime());
        }

        // Pass 3: Idempotent no-op pass when nothing changed
        const pass3 = await observeRollupTx(() => materializeDailyAccountCosts(b2Env, dayKey, makeFetch(false)));
        expect(pass3.result).toBe(0);
        expect(countTableVerb(pass3.summary, 'INSERT', 'AccountDailyCostRollup')).toBe(0);
        expect(countTableVerb(pass3.summary, 'UPDATE', 'AccountDailyCostRollup')).toBe(0);
        expect(pass3.summary.txCount).toBe(0);
    }, 120_000);

    it('preserves exact partial-B2-failure semantics: flushes completed vault measurements in batched Serializable tx, discards detached prefixes, skips unmeasured & non-vault rows, and rethrows', async () => {
        await seedOperatorCostRateV1(b2Env);
        const dayKey = '2026-03-11';

        const freshVaultIds = Array.from({ length: 12 }, () => randomUUID());
        const existingVaultIds = Array.from({ length: 12 }, () => randomUUID());
        const nonVaultIds = Array.from({ length: 2 }, () => randomUUID());

        await db.account.createMany({
            data: [...freshVaultIds, ...existingVaultIds, ...nonVaultIds].map(id => ({ id, publicKey: `pk-${id}` })),
        });
        await db.simpleCache.createMany({
            data: [...freshVaultIds, ...existingVaultIds].map(id => ({ key: `${MARKER_PREFIX}${id}`, value: '1' })),
        });
        await db.accountDailyCostRollup.createMany({
            data: existingVaultIds.map(accountId => ({
                accountId,
                dayKey,
                voiceCents: 15,
                analyticsCents: 9,
                storageCents: 50,
                totalCents: 74,
                measuredMask: EXTRA_MASK_BIT | measuredArtifactBytes,
                artifactBytes: 0n,
                vaultBytes: 0n,
            })),
        });
        await db.artifact.createMany({
            data: nonVaultIds.map(accountId => ({
                id: randomUUID(),
                accountId,
                header: new Uint8Array(16),
                body: new Uint8Array(16),
                headerVersion: 1,
                bodyVersion: 1,
                dataEncryptionKey: new Uint8Array(),
            })),
        });

        const freshSet = new Set<string>(freshVaultIds);
        const existingSet = new Set<string>(existingVaultIds);
        const succeededFresh: string[] = [];
        const succeededExisting: string[] = [];
        let detachedAccountId: string | null = null;
        let failedAccountId: string | null = null;
        let b2InFlight = 0;
        let b2MaxInFlight = 0;

        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) {
                return Response.json({
                    accountId: 'fixture-account',
                    authorizationToken: 'fixture-token',
                    apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
                });
            }
            if (!url.pathname.endsWith('/b2_list_file_versions')) {
                throw new Error(`Unexpected B2 operation: ${url.pathname}`);
            }
            b2InFlight += 1;
            if (b2InFlight > b2MaxInFlight) b2MaxInFlight = b2InFlight;
            try {
                const { prefix } = JSON.parse(String(init?.body)) as { prefix: string };
                const accountId = accountIdFromVaultPrefix(prefix);
                // Fail once we have >= 6 fresh + >= 6 existing + 1 detached completed measurements
                if (succeededFresh.length >= 6 && succeededExisting.length >= 6 && detachedAccountId !== null) {
                    failedAccountId = accountId;
                    throw new Error('simulated_b2_read_failure');
                }
                if (detachedAccountId === null && succeededFresh.length >= 2 && freshSet.has(accountId)) {
                    detachedAccountId = accountId;
                    await db.simpleCache.deleteMany({ where: { key: `${MARKER_PREFIX}${accountId}` } });
                } else if (freshSet.has(accountId)) {
                    succeededFresh.push(accountId);
                } else if (existingSet.has(accountId)) {
                    succeededExisting.push(accountId);
                }
                return Response.json({
                    files: [{ fileName: `${prefix}snap`, fileId: 'f1', action: 'upload', contentLength: 2 * GIB }],
                    nextFileName: null,
                    nextFileId: null,
                });
            } finally {
                b2InFlight -= 1;
            }
        };

        let caught: unknown;
        const observed = await observeRollupTx(async () => {
            try {
                await materializeDailyAccountCosts(b2Env, dayKey, fetchImpl);
            } catch (error) {
                caught = error;
            }
        });

        expect(caught).toBeInstanceOf(Error);
        expect((caught as Error).message).toContain('simulated_b2_read_failure');
        expect(failedAccountId).not.toBeNull();
        expect(detachedAccountId).not.toBeNull();
        expect(b2MaxInFlight, `[${provider}] partial-failure B2 reads serial`).toBe(1);
        expect(observed.txMaxInFlight, `[${provider}] partial-failure txMaxInFlight`).toBe(1);

        const flushInserts = countTableVerb(observed.summary, 'INSERT', 'AccountDailyCostRollup');
        const flushUpdates = countTableVerb(observed.summary, 'UPDATE', 'AccountDailyCostRollup');
        const flushWrites = flushInserts + flushUpdates;
        expect.soft(flushWrites, `[${provider}] partial-failure flush SQL writes (${succeededFresh.length} creates + ${succeededExisting.length} updates)`).toBe(2);
        expect.soft(flushInserts, `[${provider}] partial-failure flush INSERT statements`).toBe(1);
        expect.soft(flushUpdates, `[${provider}] partial-failure flush UPDATE statements`).toBe(1);
        expect.soft(observed.txWriteOps, `[${provider}] partial-failure flush Prisma write ops`).toBe(2);
        expect.soft(observed.txUpsertOps, `[${provider}] partial-failure flush individual upsert ops`).toBe(0);

        const rows = await db.accountDailyCostRollup.findMany({ where: { dayKey } });
        const byAccount = new Map(rows.map(r => [r.accountId, r]));

        // Completed fresh vault rows flushed
        for (const id of succeededFresh) {
            expect(byAccount.get(id)).toMatchObject({
                accountId: id,
                storageCents: 200,
                totalCents: 200,
                vaultBytes: BigInt(2 * GIB),
                measuredMask: measuredArtifactBytes | measuredVaultBytes | measuredStorageCost,
            });
        }
        // Completed existing vault rows flushed (preserving analyticsCents=9 and EXTRA_MASK_BIT)
        for (const id of succeededExisting) {
            expect(byAccount.get(id)).toMatchObject({
                accountId: id,
                voiceCents: 0,
                analyticsCents: 9,
                storageCents: 200,
                totalCents: 209,
                vaultBytes: BigInt(2 * GIB),
                measuredMask: EXTRA_MASK_BIT | measuredArtifactBytes | measuredVaultBytes | measuredStorageCost,
            });
        }
        // Concurrently detached account discarded
        expect(byAccount.has(detachedAccountId!)).toBe(false);
        // Unmeasured fresh vault accounts untouched
        const completedFreshSet = new Set([...succeededFresh, detachedAccountId!]);
        for (const id of freshVaultIds) {
            if (!completedFreshSet.has(id)) expect(byAccount.has(id)).toBe(false);
        }
        // Unmeasured existing vault accounts still have original values
        const completedExistingSet = new Set(succeededExisting);
        for (const id of existingVaultIds) {
            if (!completedExistingSet.has(id)) {
                expect(byAccount.get(id)).toMatchObject({
                    voiceCents: 15, storageCents: 50, totalCents: 74, vaultBytes: 0n,
                });
            }
        }
        // Non-vault accounts were NOT flushed (matching HEAD semantics on B2 failure)
        for (const id of nonVaultIds) {
            expect(byAccount.has(id)).toBe(false);
        }
    }, 120_000);

    it('handles concurrent AccountDailyCostRollup insertion during B2 readStorage without P2002 abort (exact upsertRow parity)', async () => {
        await seedOperatorCostRateV1(b2Env);
        const dayKey = '2026-03-12';

        const ids = Array.from({ length: 6 }, () => randomUUID());
        await db.account.createMany({ data: ids.map(id => ({ id, publicKey: `pk-${id}` })) });
        await db.simpleCache.createMany({ data: ids.map(id => ({ key: `${MARKER_PREFIX}${id}`, value: '1' })) });

        let firstVisited: string | null = null;
        let insertedConcurrent = false;
        const fetchImpl: typeof fetch = async (input, init) => {
            const url = new URL(String(input));
            if (url.pathname.endsWith('/b2_authorize_account')) {
                return Response.json({
                    accountId: 'fixture-account',
                    authorizationToken: 'fixture-token',
                    apiInfo: { storageApi: { apiUrl: 'https://api001.backblazeb2.com' } },
                });
            }
            const { prefix } = JSON.parse(String(init?.body)) as { prefix: string };
            const accountId = accountIdFromVaultPrefix(prefix);
            if (firstVisited === null) {
                firstVisited = accountId;
            } else if (!insertedConcurrent) {
                insertedConcurrent = true;
                // Simulate another process inserting a rollup row for firstVisited while B2 reads are in progress.
                await db.accountDailyCostRollup.create({
                    data: {
                        accountId: firstVisited,
                        dayKey,
                        analyticsCents: 42,
                        totalCents: 42,
                        measuredMask: EXTRA_MASK_BIT,
                    },
                });
            }
            return Response.json({
                files: [{ fileName: `${prefix}snap`, fileId: 'f1', action: 'upload', contentLength: GIB }],
                nextFileName: null,
                nextFileId: null,
            });
        };

        const observed = await observeRollupTx(() => materializeDailyAccountCosts(b2Env, dayKey, fetchImpl));
        expect(observed.result).toBe(6);
        expect(insertedConcurrent).toBe(true);
        expect(observed.txMaxInFlight).toBe(1);

        // Exclude the 1 concurrent INSERT injected by fetchImpl outside tx when checking rollup writes
        const writes = countTableVerb(observed.summary, 'INSERT', 'AccountDailyCostRollup')
            + countTableVerb(observed.summary, 'UPDATE', 'AccountDailyCostRollup');
        const rollupWrites = writes - 1;
        expect.soft(rollupWrites, `[${provider}] concurrent-insert batch SQL writes`).toBe(2);
        expect.soft(observed.txWriteOps, `[${provider}] concurrent-insert Prisma write ops inside tx`).toBe(2);

        const rows = await db.accountDailyCostRollup.findMany({ where: { dayKey } });
        expect(rows).toHaveLength(6);
        const racedRow = rows.find(r => r.accountId === firstVisited)!;
        expect(racedRow).toMatchObject({
            accountId: firstVisited,
            analyticsCents: 42,
            storageCents: 100,
            totalCents: 100,
            vaultBytes: BigInt(GIB),
            measuredMask: measuredArtifactBytes | measuredVaultBytes | measuredStorageCost,
        });
    }, 120_000);
});
