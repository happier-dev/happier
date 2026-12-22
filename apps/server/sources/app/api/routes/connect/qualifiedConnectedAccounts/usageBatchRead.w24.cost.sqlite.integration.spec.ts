import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    buildProviderAccountUsageDaySummaryV1,
    packProviderAccountUsageDaySummaryV1,
    PROVIDER_ACCOUNT_USAGE_DAY_MS,
    PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING,
} from '@happier-dev/protocol/connect/providerAccountUsageDaySummary';
import {
    buildProviderAccountUsagePageProjectionV1,
    PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING,
} from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { sealProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjectionCrypto';

import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';
import { createProviderAccountUsageRecordKey, createUsageSnapshot } from '../providerAccountUsageTestkit';
import { mutateQualifiedConnectedServiceCredential } from './credentialRepository';
import { createQualifiedConnectedAccountGroup } from './groupRepository';
import { createQualifiedConnectedAccountIdentityDigest } from './identity';
import {
    readExactQualifiedConnectedServiceUsageSource,
    readQualifiedProviderAccountUsageBatchQueries,
    readQualifiedProviderAccountUsageDaySummaries,
    readQualifiedProviderAccountUsageRecord,
    unlinkQualifiedConnectedAccountQuota,
    writeQualifiedProviderAccountUsageDaySummary,
    writeQualifiedProviderAccountUsagePageProjection,
    writeQualifiedProviderAccountUsageRecord,
} from './usageRepository';

const SERVICE = Object.freeze({
    pluginId: 'example.connected-accounts.w24-usage-batch',
    localId: 'provider/main',
});

const DAY_1 = Date.UTC(2026, 6, 1);
const DAY_2 = DAY_1 + PROVIDER_ACCOUNT_USAGE_DAY_MS;
const DAY_3 = DAY_2 + PROVIDER_ACCOUNT_USAGE_DAY_MS;

async function measureTxExecution<T>(run: () => Promise<T>) {
    const inFlightByTx = new Map<string, number>();
    let maxConcurrentTxRequests = 0;
    const stop = observeSqliteRequests({
        before: (req) => {
            if (req.transactionId !== undefined) {
                const next = (inFlightByTx.get(req.transactionId) ?? 0) + 1;
                inFlightByTx.set(req.transactionId, next);
                if (next > maxConcurrentTxRequests) maxConcurrentTxRequests = next;
            }
        },
        after: (req) => {
            if (req.transactionId !== undefined) {
                inFlightByTx.set(
                    req.transactionId,
                    Math.max(0, (inFlightByTx.get(req.transactionId) ?? 1) - 1),
                );
            }
        },
    });
    try {
        const { result, summary } = await captureSqlTelemetry(run);
        return {
            result,
            sqlCount: summary!.sqlCount,
            summary: summary!,
            maxConcurrentTxRequests,
        };
    } finally {
        stop();
    }
}

describe('Wave-24 qualified Connected Account usage batch read & unlink cost contract (SQLite integration)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w24-usage-batch-',
            initAuth: false,
            initEncrypt: true,
            initFiles: false,
        });
    }, 600_000);

    afterEach(async () => {
        await db.qualifiedConnectedAccountUsageRefusal.deleteMany();
        await db.connectedServiceUsageSource.deleteMany();
        await db.providerAccountUsageDaySummary.deleteMany();
        await db.providerAccountUsageHistory.deleteMany();
        await db.providerAccountUsageRecord.deleteMany();
        await db.connectedServiceAuthGroupMember.deleteMany();
        await db.connectedServiceAuthGroup.deleteMany();
        await db.serviceAccountToken.deleteMany();
        await db.accountChange.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    async function seedUsageAccount(params: Readonly<{
        accountId: string;
        index: number;
        withDaySummary?: boolean;
        legacyDaySummary?: boolean;
        withPendingDay2?: boolean;
        withPageProjection?: boolean;
    }>) {
        const ref = { service: SERVICE, accountId: `acct-${String(params.index).padStart(2, '0')}` };
        const providerSubjectId = `provider-subject-${String(params.index).padStart(2, '0')}`;
        const cred = await mutateQualifiedConnectedServiceCredential({
            accountId: params.accountId,
            ref,
            expectedCredentialRevision: null,
            authenticationModeId: 'api-key',
            content: { t: 'plain', v: { token: `secret-token-${params.index}` } },
            metadata: {
                displayName: `Account ${params.index}`,
                scopes: ['account.read'],
                providerIdentity: { accountId: providerSubjectId },
            },
        });
        expect(cred.status).toBe('written');
        if (cred.status !== 'written') throw new Error(`expected written credential, got ${JSON.stringify(cred)}`);

        const recordKey = createProviderAccountUsageRecordKey({
            providerId: 'openai-codex',
            accountSubjectId: providerSubjectId,
            subjectKind: 'account',
            quotaScope: 'account',
        });
        const snap1 = createUsageSnapshot({
            fetchedAt: DAY_1 + 1_000 + params.index * 10,
            recordKey,
            planLabel: `plan-${params.index}`,
        });
        const write1 = await writeQualifiedProviderAccountUsageRecord({
            accountId: params.accountId,
            recordId: snap1.recordId,
            recordKey: snap1.recordKey,
            source: { bindingKind: 'account', ref },
            expectedCredentialRevision: cred.credentialRevision,
            expectedConfigurationRevision: cred.configurationRevision ?? null,
            payloadMode: 'plain_json_v1',
            status: 'ok',
            fetchedAt: snap1.fetchedAtMs,
            staleAfterMs: snap1.staleAfterMs,
            snapshot: snap1,
        });
        expect(write1.sourceOutcome.status).toBe('linked');

        let snap2: typeof snap1 | undefined;
        if (params.withPendingDay2) {
            snap2 = {
                ...createUsageSnapshot({
                    fetchedAt: DAY_2 + 2_000 + params.index * 10,
                    recordKey,
                    planLabel: `plan-${params.index}`,
                }),
                meters: snap1.meters.map((meter) => ({ ...meter, used: 70 + params.index, remaining: 30 - params.index })),
            };
            const write2 = await writeQualifiedProviderAccountUsageRecord({
                accountId: params.accountId,
                recordId: snap2.recordId,
                recordKey: snap2.recordKey,
                source: { bindingKind: 'account', ref },
                expectedCredentialRevision: cred.credentialRevision,
                expectedConfigurationRevision: cred.configurationRevision ?? null,
                payloadMode: 'plain_json_v1',
                status: 'ok',
                fetchedAt: snap2.fetchedAtMs,
                staleAfterMs: snap2.staleAfterMs,
                snapshot: snap2,
            });
            expect(write2.sourceOutcome.status).toBe('linked');
        }

        const historyRows = await db.providerAccountUsageHistory.findMany({
            where: { accountId: params.accountId, recordId: snap1.recordId },
            orderBy: [{ observedAt: 'asc' }, { id: 'asc' }],
            select: { id: true, observedAt: true },
        });
        expect(historyRows.length).toBeGreaterThanOrEqual(1);

        if (params.withDaySummary) {
            const rawSummary = buildProviderAccountUsageDaySummaryV1({
                recordId: snap1.recordId,
                dayStartAtMs: DAY_1,
                snapshots: [snap1],
            });
            const day1History = historyRows[0]!;
            const writtenSummary = await writeQualifiedProviderAccountUsageDaySummary({
                accountId: params.accountId,
                recordId: snap1.recordId,
                dayStartAtMs: DAY_1,
                payload: params.legacyDaySummary
                    ? {
                        v: 1 as const,
                        coverage: {
                            observationCount: 1,
                            frontier: { id: day1History.id, observedAtMs: day1History.observedAt.getTime() },
                        },
                        content: { t: 'plain' as const, v: rawSummary },
                    }
                    : {
                        v: 1 as const,
                        coverage: {
                            observationCount: 1,
                            frontier: { id: day1History.id, observedAtMs: day1History.observedAt.getTime() },
                        },
                        content: { t: 'plain' as const, v: packProviderAccountUsageDaySummaryV1(rawSummary) },
                        clockBoundsVersion: 1 as const,
                        encoding: PROVIDER_ACCOUNT_USAGE_DAY_SUMMARY_ENCODING,
                    },
            });
            expect(writtenSummary).toBe('written');
        }

        if (params.withPageProjection) {
            const entries = historyRows.map((row, idx) => ({
                id: row.id,
                observedAtMs: row.observedAt.getTime(),
                snapshot: idx === 0 ? snap1 : snap2!,
            }));
            const last = entries.at(-1)!;
            const projection = buildProviderAccountUsagePageProjectionV1({
                recordId: snap1.recordId,
                range: { startAtMs: DAY_1, endAtMs: DAY_3 },
                history: { entries, nextCursor: null },
            });
            const writtenProj = await writeQualifiedProviderAccountUsagePageProjection({
                accountId: params.accountId,
                recordId: snap1.recordId,
                encoding: PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING,
                demand: { range: { startAtMs: DAY_1, endAtMs: DAY_3 }, resolution: 'accepted_observations' },
                observationCount: entries.length,
                frontier: { id: last.id, observedAtMs: last.observedAtMs },
                content: sealProviderAccountUsagePageProjectionV1({ projection, accountMode: 'plain' }),
            });
            expect(typeof writtenProj === 'object' && writtenProj.status === 'written').toBe(true);
        }

        return {
            ref,
            credentialRevision: cred.credentialRevision,
            configurationRevision: cred.configurationRevision ?? null,
            providerSubjectId,
            recordId: snap1.recordId,
            recordKey,
            snap1,
            snap2,
        };
    }

    it('batches source, record, day-summary, and projection reads in O(1) SQL with maxConcurrentTxRequests === 1 and scalar parity', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const seeded: Array<Awaited<ReturnType<typeof seedUsageAccount>>> = [];
        for (let i = 0; i < 6; i += 1) {
            seeded.push(await seedUsageAccount({
                accountId: account.id,
                index: i,
                withDaySummary: true,
                withPendingDay2: true,
                withPageProjection: true,
            }));
        }

        const fullRange = { startAtMs: DAY_1, endAtMs: DAY_3 };
        const projectionDemand = { range: fullRange, resolution: 'accepted_observations' as const };
        const sourceQueries = seeded.map((item) => ({
            source: { ref: item.ref, bindingKind: 'account' as const },
            includeCurrent: true as const,
            includeCoverage: true as const,
            range: fullRange,
            projection: projectionDemand,
        }));

        const q1Source = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: sourceQueries.slice(0, 1),
            }),
        );
        const q6Source = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: sourceQueries,
            }),
        );

        const sourceDiag = `source Q=1 sql=${q1Source.sqlCount} Q=6 sql=${q6Source.sqlCount} delta=${q6Source.sqlCount - q1Source.sqlCount} maxConcurrent=${q6Source.maxConcurrentTxRequests}`;
        expect(q6Source.maxConcurrentTxRequests, sourceDiag).toBe(1);
        expect(q6Source.sqlCount - q1Source.sqlCount, sourceDiag).toBeLessThanOrEqual(0);
        expect(q6Source.result).toHaveLength(6);

        // Verify exact parity against scalar single-query and canonical scalar readers.
        for (let i = 0; i < seeded.length; i += 1) {
            const batchEntry = q6Source.result[i]!;
            expect(batchEntry.status).toBe('fulfilled');
            if (batchEntry.status !== 'fulfilled') throw new Error('expected fulfilled');
            const [singleEntry] = await readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: [sourceQueries[i]!],
            });
            expect(batchEntry).toEqual(singleEntry);

            const scalarSource = await readExactQualifiedConnectedServiceUsageSource({
                accountId: account.id,
                source: sourceQueries[i]!.source,
            });
            const scalarRecord = await readQualifiedProviderAccountUsageRecord({
                accountId: account.id,
                recordId: seeded[i]!.recordId,
            });
            const scalarSummary = await readQualifiedProviderAccountUsageDaySummaries({
                accountId: account.id,
                recordId: seeded[i]!.recordId,
                range: fullRange,
                includeCoverage: true,
            });
            expect(batchEntry.value.source).toEqual(scalarSource);
            expect(batchEntry.value.current?.status).toBe('resolved');
            expect(scalarRecord.status).toBe('resolved');
            if (batchEntry.value.current?.status === 'resolved' && scalarRecord.status === 'resolved') {
                expect(batchEntry.value.current.record.recordId).toBe(scalarRecord.record.recordId);
                expect(batchEntry.value.current.record.snapshot).toEqual(scalarRecord.record.snapshot);
            }
            expect(batchEntry.value.summary).toEqual(scalarSummary);
            expect(batchEntry.value.projection?.status).toBe('resolved');
            if (batchEntry.value.projection?.status === 'resolved') {
                expect(batchEntry.value.projection.complete).toBe(true);
                expect(batchEntry.value.projection.projection?.recordId).toBe(seeded[i]!.recordId);
            }
        }

        // Verify recordId-addressed queries also scale O(1) SQL (homogeneous and heterogeneous ranges).
        const homogeneousRecordQueries = seeded.map((item) => ({
            recordId: item.recordId,
            includeCoverage: true as const,
            range: fullRange,
        }));
        const q1Rec = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: homogeneousRecordQueries.slice(0, 1),
            }),
        );
        const q6Rec = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: homogeneousRecordQueries,
            }),
        );
        const recDiag = `recordId homogeneous Q=1 sql=${q1Rec.sqlCount} Q=6 sql=${q6Rec.sqlCount} delta=${q6Rec.sqlCount - q1Rec.sqlCount} maxConcurrent=${q6Rec.maxConcurrentTxRequests}`;
        expect(q6Rec.maxConcurrentTxRequests, recDiag).toBe(1);
        expect(q6Rec.sqlCount - q1Rec.sqlCount, recDiag).toBeLessThanOrEqual(0);

        const heterogeneousRecordQueries = seeded.map((item, idx) => ({
            recordId: item.recordId,
            includeCoverage: true as const,
            ...(idx % 3 === 0
                ? { range: { startAtMs: DAY_1, endAtMs: DAY_2 } }
                : idx % 3 === 1
                    ? { range: { startAtMs: DAY_1, endAtMs: DAY_3 } }
                    : {}),
        }));
        const q2Het = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: heterogeneousRecordQueries.slice(0, 2),
            }),
        );
        const q6Het = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: heterogeneousRecordQueries,
            }),
        );
        const hetDiag = `recordId heterogeneous Q=2 sql=${q2Het.sqlCount} Q=6 sql=${q6Het.sqlCount} delta=${q6Het.sqlCount - q2Het.sqlCount} maxConcurrent=${q6Het.maxConcurrentTxRequests}`;
        expect(q6Het.maxConcurrentTxRequests, hetDiag).toBe(1);
        expect(q6Het.sqlCount - q2Het.sqlCount, hetDiag).toBeLessThanOrEqual(0);
        for (let i = 0; i < heterogeneousRecordQueries.length; i += 1) {
            const [scalar] = await readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: [heterogeneousRecordQueries[i]!],
            });
            expect(q6Het.result[i]).toEqual(scalar);
        }
    });

    it('preserves per-query settled isolation, refusals, group bindings, maintenance reads, and overlapping ranges in one mixed batch', async () => {
        const account = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const item0 = await seedUsageAccount({
            accountId: account.id,
            index: 0,
            withDaySummary: true,
            legacyDaySummary: true,
            withPendingDay2: true,
        });
        const item1 = await seedUsageAccount({
            accountId: account.id,
            index: 1,
            withDaySummary: true,
            withPendingDay2: false,
        });
        const groupCreated = await createQualifiedConnectedAccountGroup({
            accountId: account.id,
            service: SERVICE,
            group: { groupId: 'pool-main', displayName: 'Main Pool' },
            initialMembers: [{ connectedAccountId: item1.ref.accountId, priority: 0, enabled: true }],
            activeConnectedAccountId: item1.ref.accountId,
        });
        expect(groupCreated.status).toBe('written');
        if (groupCreated.status !== 'written') throw new Error('expected group created');
        const groupWrite = await writeQualifiedProviderAccountUsageRecord({
            accountId: account.id,
            recordId: item1.recordId,
            recordKey: item1.recordKey,
            source: { bindingKind: 'group_member', ref: item1.ref, groupId: 'pool-main' },
            expectedCredentialRevision: item1.credentialRevision,
            expectedConfigurationRevision: item1.configurationRevision,
            payloadMode: 'plain_json_v1',
            status: 'ok',
            fetchedAt: item1.snap1.fetchedAtMs + 500,
            staleAfterMs: item1.snap1.staleAfterMs,
            snapshot: { ...item1.snap1, fetchedAtMs: item1.snap1.fetchedAtMs + 500, observedAtMs: item1.snap1.observedAtMs + 500 },
        });
        expect(groupWrite.sourceOutcome.status).toBe('linked');

        // Refused credential with remembered ownership refusal and no linked source.
        const refusedRef = { service: SERVICE, accountId: 'acct-refused' };
        const refusedCred = await mutateQualifiedConnectedServiceCredential({
            accountId: account.id,
            ref: refusedRef,
            expectedCredentialRevision: null,
            authenticationModeId: 'api-key',
            content: { t: 'plain', v: { token: 'secret-refused' } },
            metadata: { displayName: 'Refused', scopes: ['account.read'] },
        });
        expect(refusedCred.status).toBe('written');
        const refusedToken = await db.serviceAccountToken.findUniqueOrThrow({
            where: {
                accountId_qualifiedIdentityDigest: {
                    accountId: account.id,
                    qualifiedIdentityDigest: createQualifiedConnectedAccountIdentityDigest(refusedRef),
                },
            },
            select: { id: true, qualifiedIdentityDigest: true },
        });
        await db.qualifiedConnectedAccountUsageRefusal.create({
            data: {
                accountId: account.id,
                qualifiedIdentityDigest: refusedToken.qualifiedIdentityDigest,
                credentialId: refusedToken.id,
                reason: 'ownership_unproven',
            },
        });

        // Storage-mode mismatched record linked to a valid credential.
        const mismatchItem = await seedUsageAccount({
            accountId: account.id,
            index: 3,
            withDaySummary: false,
            withPendingDay2: false,
        });
        await db.providerAccountUsageRecord.update({
            where: { accountId_recordId: { accountId: account.id, recordId: mismatchItem.recordId } },
            data: {
                payloadMode: 'sealed_account_scoped_v1',
                snapshot: null,
                sealedPayload: { format: 'account_scoped_v1', ciphertext: 'YWJj' },
            },
        });

        const mixedQueries: Parameters<typeof readQualifiedProviderAccountUsageBatchQueries>[0]['queries'] = [
            {
                source: { ref: item0.ref, bindingKind: 'account' as const },
                includeCurrent: true as const,
                includeCoverage: true as const,
                range: { startAtMs: DAY_1, endAtMs: DAY_2 },
            },
            {
                source: { ref: item0.ref, bindingKind: 'account' as const },
                includeCoverage: true as const,
                range: { startAtMs: DAY_1, endAtMs: DAY_3 },
            },
            {
                source: { ref: item1.ref, bindingKind: 'group_member' as const, groupId: 'pool-main' },
                includeCoverage: true as const,
            },
            {
                source: { ref: item1.ref, bindingKind: 'group_member' as const, groupId: 'pool-main', groupGeneration: 999 },
                includeCoverage: true as const,
            },
            {
                source: { ref: { service: SERVICE, accountId: 'missing-acct' }, bindingKind: 'account' as const },
                includeCoverage: true as const,
            },
            {
                source: { ref: refusedRef, bindingKind: 'account' as const },
                includeCoverage: true as const,
            },
            {
                source: { ref: mismatchItem.ref, bindingKind: 'account' as const },
                includeCoverage: true as const,
            },
            {
                recordId: item0.recordId,
                range: { startAtMs: DAY_1, endAtMs: DAY_3 },
                includeCoverage: true as const,
                maintenance: true as const,
            },
            {
                recordId: 'paug_v1_nonexistent-record-w24',
                includeCoverage: true as const,
            },
            {
                source: { ref: { service: SERVICE, accountId: '' }, bindingKind: 'account' as const },
                includeCurrent: true as const,
            } as unknown as Parameters<typeof readQualifiedProviderAccountUsageBatchQueries>[0]['queries'][number],
        ];

        const mixed = await measureTxExecution(() =>
            readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: mixedQueries,
            }),
        );

        expect(mixed.maxConcurrentTxRequests).toBe(1);
        expect(mixed.result).toHaveLength(mixedQueries.length);

        // Sibling valid queries succeeded despite malformed query at index 9.
        expect(mixed.result[0]!.status).toBe('fulfilled');
        expect(mixed.result[1]!.status).toBe('fulfilled');
        expect(mixed.result[2]!.status).toBe('fulfilled');
        expect(mixed.result[3]).toEqual({ status: 'fulfilled', value: { source: null } });
        expect(mixed.result[4]).toEqual({ status: 'fulfilled', value: { source: null } });
        expect(mixed.result[5]).toEqual({ status: 'fulfilled', value: { source: { status: 'ownership_unproven' } } });
        expect(mixed.result[6]!.status).toBe('fulfilled');
        if (mixed.result[6]!.status === 'fulfilled') {
            expect(mixed.result[6]!.value.current).toEqual({ status: 'storage_mode_mismatch' });
            expect(mixed.result[6]!.value.summary).toEqual({ status: 'storage_mode_mismatch' });
        }
        expect(mixed.result[7]!.status).toBe('fulfilled');
        if (mixed.result[7]!.status === 'fulfilled' && mixed.result[7]!.value.summary?.status === 'resolved') {
            expect(mixed.result[7]!.value.summary.missingDays).toMatchObject([
                { dayStartAtMs: DAY_1, rewriteOnly: true },
                { dayStartAtMs: DAY_2, precedingSummary: { dayStartAtMs: DAY_1 } },
            ]);
        }
        expect(mixed.result[8]).toEqual({
            status: 'fulfilled',
            value: { source: undefined, current: { status: 'not_found' }, summary: { status: 'not_found' } },
        });
        expect(mixed.result[9]!.status).toBe('rejected');

        // Exact per-index parity against executing each query alone.
        for (let i = 0; i < mixedQueries.length; i += 1) {
            const [solo] = await readQualifiedProviderAccountUsageBatchQueries({
                accountId: account.id,
                queries: [mixedQueries[i]!],
            });
            const entry = mixed.result[i]!;
            expect(entry.status).toBe(solo!.status);
            if (entry.status === 'fulfilled' && solo!.status === 'fulfilled') {
                expect(entry.value).toEqual(solo!.value);
            }
        }
    });

    it('batches admittedRecordIds admission in unlinkQualifiedConnectedAccountQuota (R=1 vs R=6) and preserves refusals', async () => {
        async function seedUnlinkFixture(recordCount: number) {
            const account = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain' },
                select: { id: true },
            });
            const ref = { service: SERVICE, accountId: `unlink-acct-${recordCount}` };
            const providerSubjectId = `unlink-subject-${recordCount}`;
            const cred = await mutateQualifiedConnectedServiceCredential({
                accountId: account.id,
                ref,
                expectedCredentialRevision: null,
                authenticationModeId: 'api-key',
                content: { t: 'plain', v: { token: `unlink-secret-${recordCount}` } },
                metadata: {
                    displayName: `Unlink ${recordCount}`,
                    scopes: ['account.read'],
                    providerIdentity: { accountId: providerSubjectId },
                },
            });
            expect(cred.status).toBe('written');
            if (cred.status !== 'written') throw new Error('expected written credential');

            const recordIds: string[] = [];
            for (let i = 0; i < recordCount; i += 1) {
                const recordKey = createProviderAccountUsageRecordKey({
                    providerId: `openai-codex-${i}`,
                    accountSubjectId: providerSubjectId,
                    subjectKind: 'account',
                    quotaScope: 'account',
                });
                const snap = createUsageSnapshot({
                    fetchedAt: DAY_1 + 10_000 + i * 1_000,
                    recordKey,
                });
                let source:
                    | { bindingKind: 'account'; ref: typeof ref }
                    | { bindingKind: 'group_member'; ref: typeof ref; groupId: string };
                if (i === 0) {
                    source = { bindingKind: 'account', ref };
                } else {
                    const groupId = `unlink-group-${i}`;
                    const group = await createQualifiedConnectedAccountGroup({
                        accountId: account.id,
                        service: SERVICE,
                        group: { groupId, displayName: `Unlink Group ${i}` },
                        initialMembers: [{ connectedAccountId: ref.accountId, priority: 0, enabled: true }],
                        activeConnectedAccountId: ref.accountId,
                    });
                    expect(group.status).toBe('written');
                    source = { bindingKind: 'group_member', ref, groupId };
                }
                const written = await writeQualifiedProviderAccountUsageRecord({
                    accountId: account.id,
                    recordId: snap.recordId,
                    recordKey: snap.recordKey,
                    source,
                    expectedCredentialRevision: cred.credentialRevision,
                    expectedConfigurationRevision: cred.configurationRevision ?? null,
                    payloadMode: 'plain_json_v1',
                    status: 'ok',
                    fetchedAt: snap.fetchedAtMs,
                    staleAfterMs: snap.staleAfterMs,
                    snapshot: snap,
                });
                expect(written.sourceOutcome.status).toBe('linked');
                recordIds.push(snap.recordId);
            }
            return { accountId: account.id, ref, recordIds };
        }

        const r1Fixture = await seedUnlinkFixture(1);
        const r6Fixture = await seedUnlinkFixture(6);

        const r1Unlink = await measureTxExecution(() =>
            unlinkQualifiedConnectedAccountQuota({ accountId: r1Fixture.accountId, ref: r1Fixture.ref }),
        );
        const r6Unlink = await measureTxExecution(() =>
            unlinkQualifiedConnectedAccountQuota({ accountId: r6Fixture.accountId, ref: r6Fixture.ref }),
        );

        const unlinkDiag = `unlink R=1 sql=${r1Unlink.sqlCount} R=6 sql=${r6Unlink.sqlCount} delta=${r6Unlink.sqlCount - r1Unlink.sqlCount} maxConcurrent=${r6Unlink.maxConcurrentTxRequests}`;
        expect(r1Unlink.result).toBe('removed');
        expect(r6Unlink.result).toBe('removed');
        expect(r6Unlink.maxConcurrentTxRequests, unlinkDiag).toBe(1);
        expect(r6Unlink.sqlCount - r1Unlink.sqlCount, unlinkDiag).toBeLessThanOrEqual(0);
        expect(await db.connectedServiceUsageSource.count({ where: { accountId: r6Fixture.accountId } })).toBe(0);

        // Refusal preservation: one storage_mode_mismatch record blocks unlink and leaves all sources intact.
        const refusalFixture = await seedUnlinkFixture(4);
        await db.providerAccountUsageRecord.update({
            where: { accountId_recordId: { accountId: refusalFixture.accountId, recordId: refusalFixture.recordIds[2]! } },
            data: {
                payloadMode: 'sealed_account_scoped_v1',
                snapshot: null,
                sealedPayload: { format: 'account_scoped_v1', ciphertext: 'YWJj' },
            },
        });
        const refusedUnlink = await unlinkQualifiedConnectedAccountQuota({
            accountId: refusalFixture.accountId,
            ref: refusalFixture.ref,
        });
        expect(refusedUnlink).toBe('storage_mode_mismatch');
        expect(await db.connectedServiceUsageSource.count({ where: { accountId: refusalFixture.accountId } })).toBe(4);
    });
});
