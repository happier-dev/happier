import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import type { Prisma } from '@prisma/client';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX } from '@/app/kv/accountScopedKv';
import type { PolarOrder } from '@/app/billing/polarClient';
import { recordVerifiedPolarOrdersInTx, recordVerifiedPolarTeamOrders } from '@/app/billing/revenueLedger';
import { db } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { storedPlainPrivateLabel } from '@/testkit/privateLabelFixture';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

import { inspectPluginAccountDataForEncryptionTransitionInTx } from '../accountEncryptionTransitionCensus';
import { pagePluginCollectionCandidatePreparationSource } from './candidatePreparation';
import {
    materializePluginCollectionContractsFromManifestTx,
    readMaterializedPluginCollectionContract,
} from './contracts';
import { listSharedCollectionResources } from './sharingResourceService';
import {
    applyPluginCollectionUsageDeltaInTx,
    createPluginCollectionUsageDelta,
    readPluginCollectionMutationUsageInTx,
    resetPluginCollectionIndexUsageInTx,
    resolvePluginCollectionDeclaredQuotaPrefixes,
} from './usageTotals';

type TelemetrySummary = NonNullable<Awaited<ReturnType<typeof captureSqlTelemetry>>['summary']>;

function countTableVerb(summary: TelemetrySummary, verb: string, table: string): number {
    return (summary.sqlFingerprints ?? [])
        .filter((fp) => fp.verb === verb && fp.table === table)
        .reduce((total, fp) => total + fp.count, 0);
}

function toPrismaJson(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

type MeasuredRun<T> = Readonly<{
    result: T;
    summary: TelemetrySummary;
    maxConcurrentTxOps: number;
    totalTxOps: number;
    overlaps: readonly string[];
}>;

/**
 * Combines `captureSqlTelemetry` and `observeSqliteRequests` to verify both
 * SQL statement counts per table/verb and strict per-transaction serialization
 * (`maxConcurrentTxOps === 1`).
 */
async function measureTxAndSqlTelemetry<T>(label: string, fn: () => Promise<T>): Promise<MeasuredRun<T>> {
    const inFlightByTx = new Map<string, string[]>();
    let maxConcurrentTxOps = 0;
    let totalTxOps = 0;
    const overlaps: string[] = [];

    const stop = observeSqliteRequests({
        before: (req) => {
            if (!req.transactionId) return;
            totalTxOps += 1;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const active = inFlightByTx.get(req.transactionId) ?? [];
            active.push(opName);
            inFlightByTx.set(req.transactionId, active);
            if (active.length > maxConcurrentTxOps) {
                maxConcurrentTxOps = active.length;
            }
            if (active.length > 1) {
                overlaps.push(`${label} tx=${req.transactionId} concurrent=${active.length} [${active.join(', ')}]`);
            }
        },
        after: (req) => {
            if (!req.transactionId) return;
            const active = inFlightByTx.get(req.transactionId);
            if (!active || active.length === 0) return;
            const opName = `${req.model ?? 'raw'}.${req.action}`;
            const idx = active.lastIndexOf(opName);
            if (idx >= 0) active.splice(idx, 1);
            else active.pop();
        },
    });

    try {
        const captured = await captureSqlTelemetry(fn);
        if (!captured.summary) {
            throw new Error(`Expected SQL telemetry summary for ${label}`);
        }
        return {
            result: captured.result,
            summary: captured.summary,
            maxConcurrentTxOps,
            totalTxOps,
            overlaps,
        };
    } finally {
        stop();
    }
}

describe('W22-3 collections & revenue ledger batched UPDATEs and serialized interactive tx ops (SQLite)', () => {
    let harness: LightSqliteHarness | undefined;

    beforeAll(async () => {
        vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
        vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
        vi.stubEnv('HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY', 'optional');
        harness = await createLightSqliteHarness({
            tempDirPrefix: 'happier-w22-3-coll-ledger-',
            initAuth: false,
            initEncrypt: false,
            initFiles: false,
            env: {
                HAPPIER_SQL_TELEMETRY: '1',
                HAPPIER_SQL_TELEMETRY_FINGERPRINTS: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional',
                HAPPIER_FEATURE_TEAMS__ENABLED: '1',
                HAPPIER_PLANS__CONFIG: 'cloud',
            },
        });
    }, 180_000);

    afterEach(async () => {
        await db.billingRevenueEntry.deleteMany();
        await db.pluginCollectionCandidatePreparationStage.deleteMany();
        await db.pluginCollectionKeyEnvelope.deleteMany();
        await db.pluginCollectionGrant.deleteMany();
        await db.pluginCollectionIndexEntry.deleteMany();
        await db.pluginCollectionIndexState.deleteMany();
        await db.pluginCollectionProjection.deleteMany();
        await db.pluginCollectionRelation.deleteMany();
        await db.pluginCollectionRow.deleteMany();
        await db.pluginCollectionUsage.deleteMany();
        await db.pluginCollectionContractUsage.deleteMany();
        await db.pluginCollectionAbsenceEpoch.deleteMany();
        await db.pluginCollectionContract.deleteMany();
        await db.accountPluginRelease.deleteMany();
        await db.accountPluginIntent.deleteMany();
        await db.userKVStore.deleteMany();
        await db.accountChange.deleteMany();
        await db.teamGroupMembership.deleteMany();
        await db.teamGroup.deleteMany();
        await db.teamMembership.deleteMany();
        await db.team.deleteMany();
        await db.account.deleteMany();
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        await harness?.close();
    });

    it('batches PluginCollectionIndexState quotaPrefixCounts updates in O(1) SQL (N=2 vs N=8) and serializes readPluginCollectionMutationUsageInTx', async () => {
        const runForStateCount = async (count: number) => {
            const account = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 },
                select: { id: true },
            });
            const pluginId = `example.usage.batch.${count}.${randomUUID().slice(0, 8)}`;
            const collectionIds = Array.from({ length: count }, (_, idx) => `col-${idx}`);
            const manifest = {
                schemaVersion: 2,
                id: pluginId,
                version: '1.0.0',
                displayName: 'Usage totals batch test',
                engines: { happier: '^1.0.0' },
                runtime: { apiVersion: 1 },
                contributes: {
                    accountCollections: collectionIds.map((collectionId) => ({
                        id: collectionId,
                        schemaVersion: 1,
                        rowIdField: 'id',
                        schema: {
                            type: 'object',
                            properties: {
                                id: { type: 'string', maxLength: 64 },
                                status: { type: 'string', enum: ['open', 'closed'] },
                            },
                            required: ['id', 'status'],
                            additionalProperties: false,
                        },
                        serverReadable: ['id', 'status'],
                        indexes: [{ id: 'by-status', fields: [{ field: 'status', direction: 'asc' }] }],
                        quota: {
                            maxRowsByIndexPrefix: [{ indexId: 'by-status', prefix: ['open'], maxRows: 100 }],
                        },
                    })),
                },
            };

            await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest }));
            const contracts = await db.pluginCollectionContract.findMany({
                where: { pluginId },
                orderBy: { collectionId: 'asc' },
            });
            expect(contracts).toHaveLength(count);

            const expectedPrefixByStateId = new Map<string, Readonly<{ key: string; expectedCount: number }>>();
            const afterRows: Array<{
                pluginId: string;
                collectionId: string;
                rowId: string;
                contractId: string;
                encodedBytes: number;
            }> = [];
            const afterIndexEntries: Array<{ indexStateId: string; encodedSortKey: Uint8Array }> = [];
            const stateIds: string[] = [];

            for (let idx = 0; idx < contracts.length; idx += 1) {
                const persisted = contracts[idx]!;
                const contract = readMaterializedPluginCollectionContract(persisted);
                const [prefix] = resolvePluginCollectionDeclaredQuotaPrefixes({ contract });
                if (!prefix) throw new Error('Expected declared quota prefix');
                const state = await db.pluginCollectionIndexState.create({
                    data: {
                        accountId: account.id,
                        pluginId,
                        collectionId: persisted.collectionId,
                        indexId: 'by-status',
                        contractId: persisted.id,
                        contractDigest: persisted.contractDigest,
                        buildState: 'ready',
                        indexedThroughRevision: 1,
                        quotaPrefixCounts: {},
                    },
                    select: { id: true },
                });
                stateIds.push(state.id);
                const expectedCount = idx + 1;
                expectedPrefixByStateId.set(state.id, { key: prefix.key, expectedCount });
                afterRows.push({
                    pluginId,
                    collectionId: persisted.collectionId,
                    rowId: `row-${idx}`,
                    contractId: persisted.id,
                    encodedBytes: 128 + idx,
                });
                for (let entryIndex = 0; entryIndex < expectedCount; entryIndex += 1) {
                    afterIndexEntries.push({
                        indexStateId: state.id,
                        encodedSortKey: new Uint8Array([...prefix.encodedPrefix, entryIndex + 1]),
                    });
                }
            }

            const delta = createPluginCollectionUsageDelta({
                before: { rows: [], indexEntries: [] },
                after: { rows: afterRows, indexEntries: afterIndexEntries },
            });

            const applyMeasured = await measureTxAndSqlTelemetry(`usageTotals.apply(N=${count})`, () =>
                inTx((tx) => applyPluginCollectionUsageDeltaInTx({ tx, accountId: account.id, delta })),
            );
            expect(applyMeasured.maxConcurrentTxOps, JSON.stringify(applyMeasured.overlaps)).toBe(1);

            const updatedStates = await db.pluginCollectionIndexState.findMany({
                where: { id: { in: stateIds } },
                select: { id: true, quotaPrefixCounts: true },
            });
            expect(updatedStates).toHaveLength(count);
            for (const state of updatedStates) {
                const expected = expectedPrefixByStateId.get(state.id)!;
                expect(state.quotaPrefixCounts).toEqual({ [expected.key]: expected.expectedCount });
            }

            const readUsageMeasured = await measureTxAndSqlTelemetry(`usageTotals.readMutation(N=${count})`, () =>
                inTx((tx) =>
                    readPluginCollectionMutationUsageInTx({
                        tx,
                        accountId: account.id,
                        changedRows: { rows: [], indexEntries: [] },
                    }),
                ),
            );
            expect(readUsageMeasured.maxConcurrentTxOps, JSON.stringify(readUsageMeasured.overlaps)).toBe(1);
            expect(readUsageMeasured.result.rows).toBe(count);
            expect(readUsageMeasured.result.collections.size).toBe(count);
            expect(readUsageMeasured.result.contracts.size).toBe(count);

            const resetMeasured = await measureTxAndSqlTelemetry(`usageTotals.reset(N=${count})`, () =>
                inTx((tx) => resetPluginCollectionIndexUsageInTx({ tx, accountId: account.id, indexStateIds: stateIds })),
            );
            expect(resetMeasured.maxConcurrentTxOps, JSON.stringify(resetMeasured.overlaps)).toBe(1);

            const resetStates = await db.pluginCollectionIndexState.findMany({
                where: { id: { in: stateIds } },
                select: { id: true, quotaPrefixCounts: true },
            });
            for (const state of resetStates) {
                const expected = expectedPrefixByStateId.get(state.id)!;
                expect(state.quotaPrefixCounts).toEqual({ [expected.key]: 0 });
            }

            // The repair command has no running server in its process.
            if (count === 2) {
                const staleCounts = resetStates.map(state => ({ id: state.id, counts: { [expectedPrefixByStateId.get(state.id)!.key]: 7 } }));
                for (const { id, counts } of staleCounts) {
                    await db.pluginCollectionIndexState.update({ where: { id }, data: { quotaPrefixCounts: counts } });
                }
                const command = await promisify(execFile)(process.execPath, ['./scripts/runTsx.mjs', '--tsconfig', './tsconfig.json',
                    './scripts/pluginCollectionUsageBackfill.ts'], { env: process.env });
                expect(JSON.parse(command.stdout)).toMatchObject({ provider: 'sqlite' });
                expect(await db.pluginCollectionIndexState.findMany({
                    where: { id: { in: stateIds } }, select: { id: true, quotaPrefixCounts: true }, orderBy: { id: 'asc' },
                })).toEqual([...resetStates].sort((left, right) => left.id < right.id ? -1 : 1));
            }

            return {
                applyIndexStateUpdates: countTableVerb(applyMeasured.summary, 'UPDATE', 'PluginCollectionIndexState'),
                resetIndexStateUpdates: countTableVerb(resetMeasured.summary, 'UPDATE', 'PluginCollectionIndexState'),
            };
        };

        const small = await runForStateCount(2);
        const large = await runForStateCount(8);

        expect(small.applyIndexStateUpdates).toBe(1);
        expect(large.applyIndexStateUpdates).toBe(1);
        expect(large.applyIndexStateUpdates - small.applyIndexStateUpdates).toBeLessThanOrEqual(0);

        expect(small.resetIndexStateUpdates).toBe(1);
        expect(large.resetIndexStateUpdates).toBe(1);
        expect(large.resetIndexStateUpdates - small.resetIndexStateUpdates).toBeLessThanOrEqual(0);
    }, 180_000);

    it('batches BillingRevenueEntry measured-fee, annual-period, and multi-payer updates in O(1) SQL (N=2 vs N=8) with exact guard & idempotency parity', async () => {
        const env = { HAPPIER_PLANS__CONFIG: 'cloud' };

        const makeAnnualOrder = (
            orderId: string,
            accountId: string,
            index: number,
            options: Readonly<{
                measuredFee?: number;
                withAnnualPeriod?: boolean;
                grossCents?: number;
                currency?: string;
            }> = {},
        ): PolarOrder => {
            const grossCents = options.grossCents ?? 1200 + index * 100;
            const currency = options.currency ?? 'usd';
            const startIso = new Date(Date.UTC(2026, 0, 1 + index)).toISOString();
            const endIso = new Date(Date.UTC(2027, 0, 1 + index)).toISOString();
            return {
                id: orderId,
                status: 'paid',
                paid: true,
                product_id: `prod-plus-year-${index}`,
                net_amount: grossCents,
                currency,
                created_at: '2026-01-05T12:00:00.000Z',
                subscription_id: `sub-${orderId}`,
                billing_reason: 'subscription_cycle',
                metadata: { reference_id: accountId },
                customer: { external_id: accountId },
                product: { metadata: { happier_kind: 'plus', happier_interval: 'year' } },
                ...(options.measuredFee !== undefined
                    ? { platform_fee_amount: options.measuredFee, platform_fee_currency: currency }
                    : {}),
                ...(options.withAnnualPeriod
                    ? { items: [{ amount: grossCents, start_timestamp: startIso, end_timestamp: endIso }] }
                    : {}),
            };
        };

        const runFeeAndPeriodBatch = async (count: number) => {
            const account = await db.account.create({
                data: { publicKey: randomUUID(), encryptionMode: 'plain' },
                select: { id: true },
            });
            const orderIds = Array.from({ length: count }, (_, idx) => `ord-${count}-${idx}-${randomUUID().slice(0, 8)}`);
            const initialOrders = orderIds.map((id, idx) => makeAnnualOrder(id, account.id, idx));
            await inTx((tx) => recordVerifiedPolarOrdersInTx(tx, initialOrders, account.id, env));

            const enrichedOrders = orderIds.map((id, idx) =>
                makeAnnualOrder(id, account.id, idx, {
                    measuredFee: 45 + idx * 10,
                    withAnnualPeriod: true,
                }),
            );
            const updateMeasured = await measureTxAndSqlTelemetry(`revenueLedger.feeAndPeriod(N=${count})`, () =>
                inTx((tx) => recordVerifiedPolarOrdersInTx(tx, enrichedOrders, account.id, env)),
            );
            expect(updateMeasured.maxConcurrentTxOps, JSON.stringify(updateMeasured.overlaps)).toBe(1);

            const stored = await db.billingRevenueEntry.findMany({
                where: { id: { in: orderIds.map((id) => `polar:order:${id}`) } },
            });
            const byId = new Map(stored.map((row) => [row.id, row]));
            expect(stored).toHaveLength(count);
            for (let idx = 0; idx < count; idx += 1) {
                const row = byId.get(`polar:order:${orderIds[idx]!}`)!;
                const grossCents = 1200 + idx * 100;
                const feeCents = 45 + idx * 10;
                expect(row.feeEstimated).toBe(false);
                expect(row.feeCents).toBe(feeCents);
                expect(row.netCents).toBe(grossCents - feeCents);
                expect(row.recognitionStartsAt?.toISOString()).toBe(new Date(Date.UTC(2026, 0, 1 + idx)).toISOString());
                expect(row.recognitionEndsAt?.toISOString()).toBe(new Date(Date.UTC(2027, 0, 1 + idx)).toISOString());
            }

            // Idempotent replay performs 0 UPDATE statements.
            const replayMeasured = await measureTxAndSqlTelemetry(`revenueLedger.replay(N=${count})`, () =>
                inTx((tx) => recordVerifiedPolarOrdersInTx(tx, enrichedOrders, account.id, env)),
            );
            expect(countTableVerb(replayMeasured.summary, 'UPDATE', 'BillingRevenueEntry')).toBe(0);

            return {
                updateCount: countTableVerb(updateMeasured.summary, 'UPDATE', 'BillingRevenueEntry'),
            };
        };

        const small = await runFeeAndPeriodBatch(2);
        const large = await runFeeAndPeriodBatch(8);
        expect(small.updateCount).toBe(2);
        expect(large.updateCount).toBe(2);
        expect(large.updateCount - small.updateCount).toBeLessThanOrEqual(0);

        // Guard parity: mismatched grossCents or currency must NOT overwrite fee or recognition period.
        const guardAccount = await db.account.create({
            data: { publicKey: randomUUID(), encryptionMode: 'plain' },
            select: { id: true },
        });
        const mismatchedAmountId = `ord-guard-amt-${randomUUID().slice(0, 8)}`;
        const mismatchedCurrencyId = `ord-guard-cur-${randomUUID().slice(0, 8)}`;
        await inTx((tx) =>
            recordVerifiedPolarOrdersInTx(
                tx,
                [
                    makeAnnualOrder(mismatchedAmountId, guardAccount.id, 0),
                    makeAnnualOrder(mismatchedCurrencyId, guardAccount.id, 1),
                ],
                guardAccount.id,
                env,
            ),
        );
        await inTx((tx) =>
            recordVerifiedPolarOrdersInTx(
                tx,
                [
                    makeAnnualOrder(mismatchedAmountId, guardAccount.id, 0, {
                        grossCents: 9999,
                        measuredFee: 77,
                        withAnnualPeriod: true,
                    }),
                    makeAnnualOrder(mismatchedCurrencyId, guardAccount.id, 1, {
                        currency: 'eur',
                        measuredFee: 88,
                        withAnnualPeriod: true,
                    }),
                ],
                guardAccount.id,
                env,
            ),
        );
        const guardRows = await db.billingRevenueEntry.findMany({
            where: { id: { in: [`polar:order:${mismatchedAmountId}`, `polar:order:${mismatchedCurrencyId}`] } },
        });
        expect(guardRows).toHaveLength(2);
        for (const row of guardRows) {
            expect(row.feeEstimated).toBe(true);
            expect(row.feeCents).toBe(0);
            expect(row.recognitionStartsAt).toBeNull();
            expect(row.recognitionEndsAt).toBeNull();
        }

        // Multi-payer team orders: N=2 vs N=8 distinct payer accounts batch into 1 UPDATE.
        const runMultiPayerBatch = async (count: number) => {
            const teamId = randomUUID();
            const payers: string[] = [];
            for (let idx = 0; idx < count; idx += 1) {
                const payer = await db.account.create({
                    data: { publicKey: randomUUID(), encryptionMode: 'plain' },
                    select: { id: true },
                });
                payers.push(payer.id);
            }
            const teamOrders: PolarOrder[] = payers.map((payerId, idx) => ({
                id: `team-ord-${count}-${idx}-${randomUUID().slice(0, 8)}`,
                status: 'paid',
                paid: true,
                product_id: `prod-team-${idx}`,
                net_amount: 2400,
                currency: 'usd',
                created_at: '2026-03-05T12:00:00.000Z',
                subscription_id: `sub-team-${idx}`,
                billing_reason: 'subscription_cycle',
                metadata: { team_id: teamId, billing_account_id: payerId },
                customer_id: 'reused-polar-customer',
                customer: { external_id: `team:${randomUUID()}` },
                product: { metadata: { happier_kind: 'team' } },
            }));
            await recordVerifiedPolarTeamOrders(teamId, teamOrders, env);
            const proof = { externalCustomerId: `team:${teamId}`, customerIds: new Set(['reused-polar-customer']) };
            const payerMeasured = await measureTxAndSqlTelemetry(`revenueLedger.multiPayer(N=${count})`, () =>
                recordVerifiedPolarTeamOrders(teamId, teamOrders, env, undefined, proof),
            );
            expect(payerMeasured.maxConcurrentTxOps, JSON.stringify(payerMeasured.overlaps)).toBe(1);
            const rows = await db.billingRevenueEntry.findMany({
                where: { id: { in: teamOrders.map((o) => `polar:order:${o.id}`) } },
                select: { id: true, accountId: true },
            });
            const rowById = new Map(rows.map((row) => [row.id, row.accountId]));
            for (let idx = 0; idx < count; idx += 1) {
                expect(rowById.get(`polar:order:${teamOrders[idx]!.id}`)).toBe(payers[idx]);
            }
            return countTableVerb(payerMeasured.summary, 'UPDATE', 'BillingRevenueEntry');
        };

        const smallPayers = await runMultiPayerBatch(2);
        const largePayers = await runMultiPayerBatch(8);
        expect(smallPayers).toBe(1);
        expect(largePayers).toBe(1);
        expect(largePayers - smallPayers).toBeLessThanOrEqual(0);
    });

    it('serializes interactive-tx ops (maxConcurrentTxOps === 1) across sharingResourceService, candidatePreparation, and accountEncryptionTransitionCensus with exact parity', async () => {
        // 1. sharingResourceService.listSharedCollectionResources (multi-arm account + team + group merge)
        const sharePluginId = `example.share.serial.${randomUUID().slice(0, 8)}`;
        const shareCollectionId = 'notes';
        const shareManifest = {
            schemaVersion: 2,
            id: sharePluginId,
            version: '1.0.0',
            displayName: 'Share tx serial test',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [{
                    id: shareCollectionId,
                    schemaVersion: 1,
                    rowIdField: 'id',
                    schema: {
                        type: 'object',
                        properties: {
                            id: { type: 'string', maxLength: 64 },
                            title: { type: 'string', maxLength: 128 },
                        },
                        required: ['id', 'title'],
                        additionalProperties: false,
                    },
                    serverReadable: ['id'],
                    indexes: [],
                }],
            },
        };
        const [shareRef] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest: shareManifest }));
        if (!shareRef) throw new Error('Expected materialized share contract');
        const shareContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: { pluginId: sharePluginId, collectionId: shareCollectionId },
        });
        const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 } });
        const viewer = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 } });
        await db.accountPluginIntent.create({
            data: {
                accountId: owner.id,
                pluginId: sharePluginId,
                desiredVersion: '1.0.0',
                enabled: true,
                offlineUiHosting: 'disabled',
                writableCollections: toPrismaJson([shareRef]),
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: owner.id,
                pluginId: sharePluginId,
                version: '1.0.0',
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: toPrismaJson(shareManifest),
                collectionContracts: toPrismaJson([shareRef]),
                uiSlots: [],
            },
        });
        const team = await db.team.create({ data: { name: 'W22 Share Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const viewerMembership = await db.teamMembership.create({ data: { teamId: team.id, accountId: viewer.id, role: 'member' } });
        const group = await db.teamGroup.create({ data: { teamId: team.id, name: storedPlainPrivateLabel('W22 Group') } });
        await db.teamGroupMembership.create({
            data: { teamId: team.id, teamGroupId: group.id, teamMembershipId: viewerMembership.id, nativeContribution: true },
        });

        const createSharedRow = async (rowId: string) => {
            const row = await db.pluginCollectionRow.create({
                data: {
                    accountId: owner.id,
                    pluginId: sharePluginId,
                    collectionId: shareCollectionId,
                    rowId,
                    revision: 1,
                    schemaVersion: shareRef.schemaVersion,
                    contractId: shareContract.id,
                    contractDigest: shareRef.contractDigest,
                    contentEnvelope: { t: 'plain', v: { title: `Title ${rowId}` } },
                },
                select: { id: true },
            });
            await db.pluginCollectionProjection.create({
                data: {
                    rowDbId: row.id,
                    accountId: owner.id,
                    pluginId: sharePluginId,
                    collectionId: shareCollectionId,
                    rowId,
                    fieldId: 'id',
                    typedEncodedValue: JSON.stringify(rowId),
                    rowRevision: 1,
                },
            });
            return row.id;
        };
        const directRowDbId = await createSharedRow('row-direct');
        const teamRowDbId = await createSharedRow('row-team');
        const groupRowDbId = await createSharedRow('row-group');
        await db.pluginCollectionGrant.createMany({
            data: [
                { rowDbId: directRowDbId, principalKind: 'account', accountId: viewer.id, accessLevel: 'view', createdByAccountId: owner.id },
                { rowDbId: teamRowDbId, principalKind: 'team', teamId: team.id, accessLevel: 'edit', createdByAccountId: owner.id },
                { rowDbId: groupRowDbId, principalKind: 'group', teamGroupId: group.id, accessLevel: 'view', createdByAccountId: owner.id },
            ],
        });

        const shareMeasured = await measureTxAndSqlTelemetry('sharingResourceService.list', () =>
            listSharedCollectionResources(viewer.id, {
                pluginId: sharePluginId,
                collectionId: shareCollectionId,
                readerContext: shareRef,
                limit: 20,
            }),
        );
        expect(shareMeasured.maxConcurrentTxOps, JSON.stringify(shareMeasured.overlaps)).toBe(1);
        expect(shareMeasured.result.resources.map((r) => [r.rowId, r.access]).sort()).toEqual([
            ['row-direct', 'view'],
            ['row-group', 'view'],
            ['row-team', 'edit'],
        ]);

        // 2. candidatePreparation.pagePluginCollectionCandidatePreparationSource (source/target release + contract reads)
        const candPluginId = `example.cand.serial.${randomUUID().slice(0, 8)}`;
        const candCollectionId = 'tasks';
        const baseCandidateCollection = {
            id: candCollectionId,
            schemaVersion: 1,
            rowIdField: 'id',
            schema: {
                type: 'object',
                properties: {
                    id: { type: 'string', maxLength: 64 },
                    status: { type: 'string', enum: ['open', 'closed'] },
                },
                required: ['id', 'status'],
                additionalProperties: false,
            },
            serverReadable: ['id', 'status'],
            indexes: [],
            relations: [],
        };
        const sourceManifest = {
            schemaVersion: 2,
            id: candPluginId,
            version: '1.0.0',
            displayName: 'Candidate serial test',
            engines: { happier: '^1.0.0' },
            runtime: { apiVersion: 1 },
            contributes: {
                accountCollections: [baseCandidateCollection],
            },
        };
        const targetManifest = {
            ...sourceManifest,
            version: '2.0.0',
            contributes: {
                accountCollections: [{
                    ...baseCandidateCollection,
                    schemaVersion: 2,
                    readableSchemaVersions: [1],
                    migrations: [{ id: 'upgrade-v1-to-v2', fromSchemaVersion: 1, toSchemaVersion: 2 }],
                }],
            },
        };
        const [sourceRef] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest: sourceManifest }));
        const [targetRef] = await inTx((tx) => materializePluginCollectionContractsFromManifestTx({ tx, manifest: targetManifest }));
        if (!sourceRef || !targetRef) throw new Error('Expected candidate source/target contracts');
        const sourceContract = await db.pluginCollectionContract.findFirstOrThrow({
            where: {
                pluginId: sourceRef.pluginId,
                collectionId: sourceRef.collectionId,
                schemaVersion: sourceRef.schemaVersion,
                contractDigest: sourceRef.contractDigest,
            },
            select: { id: true },
        });
        const candAccount = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 } });
        await db.accountPluginIntent.create({
            data: {
                accountId: candAccount.id,
                pluginId: candPluginId,
                desiredVersion: '1.0.0',
                enabled: true,
                offlineUiHosting: 'disabled',
                writableCollections: toPrismaJson([sourceRef]),
                revision: BigInt(0),
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: candAccount.id,
                pluginId: candPluginId,
                version: '1.0.0',
                archiveDigestSha256: `sha256:${'a'.repeat(64)}`,
                normalizedManifest: toPrismaJson(sourceManifest),
                collectionContracts: toPrismaJson([sourceRef]),
                uiSlots: [],
            },
        });
        await db.accountPluginRelease.create({
            data: {
                accountId: candAccount.id,
                pluginId: candPluginId,
                version: '2.0.0',
                archiveDigestSha256: `sha256:${'b'.repeat(64)}`,
                normalizedManifest: toPrismaJson(targetManifest),
                collectionContracts: toPrismaJson([targetRef]),
                uiSlots: [],
            },
        });
        const candRow = await db.pluginCollectionRow.create({
            data: {
                accountId: candAccount.id,
                pluginId: candPluginId,
                collectionId: candCollectionId,
                rowId: 'task-1',
                schemaVersion: sourceRef.schemaVersion,
                revision: 1,
                contractId: sourceContract.id,
                contractDigest: sourceRef.contractDigest,
                contentEnvelope: { t: 'plain', v: {} },
            },
            select: { id: true },
        });
        await db.pluginCollectionProjection.createMany({
            data: [
                {
                    rowDbId: candRow.id,
                    accountId: candAccount.id,
                    pluginId: candPluginId,
                    collectionId: candCollectionId,
                    rowId: 'task-1',
                    fieldId: 'id',
                    typedEncodedValue: JSON.stringify('task-1'),
                    rowRevision: 1,
                },
                {
                    rowDbId: candRow.id,
                    accountId: candAccount.id,
                    pluginId: candPluginId,
                    collectionId: candCollectionId,
                    rowId: 'task-1',
                    fieldId: 'status',
                    typedEncodedValue: JSON.stringify('open'),
                    rowRevision: 1,
                },
            ],
        });

        const candMeasured = await measureTxAndSqlTelemetry('candidatePreparation.pageSource', () =>
            pagePluginCollectionCandidatePreparationSource({
                accountId: candAccount.id,
                request: {
                    binding: {
                        source: sourceRef,
                        target: targetRef,
                        candidate: {
                            releaseVersion: '2.0.0',
                            artifactDigest: `sha256:${'b'.repeat(64)}`,
                        },
                    },
                    limit: 10,
                },
            }),
        );
        expect(candMeasured.maxConcurrentTxOps, JSON.stringify(candMeasured.overlaps)).toBe(1);
        expect(candMeasured.result.rows).toHaveLength(1);
        expect(candMeasured.result.rows[0]).toMatchObject({
            rowId: 'task-1',
            revision: 1,
            alreadyStaged: false,
            projection: { id: 'task-1', status: 'open' },
        });

        // 3. accountEncryptionTransitionCensus.inspectPluginAccountDataForEncryptionTransitionInTx
        const emptyAccount = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', seq: 0 } });
        const emptyCensus = await measureTxAndSqlTelemetry('accountEncryptionTransitionCensus.empty', () =>
            inTx((tx) => inspectPluginAccountDataForEncryptionTransitionInTx(tx, emptyAccount.id)),
        );
        expect(emptyCensus.maxConcurrentTxOps, JSON.stringify(emptyCensus.overlaps)).toBe(1);
        expect(emptyCensus.result).toEqual({ status: 'empty' });

        await db.userKVStore.create({
            data: {
                accountId: candAccount.id,
                key: `${PLUGIN_ACCOUNT_STORAGE_KEY_PREFIX}${candPluginId}:k1`,
                value: new Uint8Array([1, 2, 3]),
            },
        });
        const nonemptyCensus = await measureTxAndSqlTelemetry('accountEncryptionTransitionCensus.nonempty', () =>
            inTx((tx) => inspectPluginAccountDataForEncryptionTransitionInTx(tx, candAccount.id)),
        );
        expect(nonemptyCensus.maxConcurrentTxOps, JSON.stringify(nonemptyCensus.overlaps)).toBe(1);
        expect(nonemptyCensus.result).toEqual({
            status: 'nonempty',
            accountStorage: true,
            collections: 'live',
            hasLiveCollection: true,
        });
    });
});
