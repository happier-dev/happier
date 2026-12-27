import {
    afterAll,
    afterEach,
    beforeAll,
    describe,
    expect,
    it,
    vi,
} from "vitest";

import { buildProviderAccountUsageRecordId, ProviderAccountUsageSnapshotV1Schema } from "@happier-dev/protocol/connect/account-usage-primitives";
import { buildProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { sealProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjectionCrypto';
import { PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { serializeProviderAccountUsageHistoryMaterialV1 } from '@happier-dev/protocol/connect/providerAccountUsageHistory';
import { createHash } from 'node:crypto';
import { readProviderAccountUsagePageProjection, writeProviderAccountUsagePageProjection } from './pageProjectionStorage';
import { buildProviderAccountUsageMaterialChangesV1, readProviderAccountUsageDayChangeV1 } from '@happier-dev/protocol/changes/providerAccountUsage';

import { db } from "@/storage/db";
import { inTx } from "@/storage/inTx";
import {
    createLightSqliteHarness,
    type LightSqliteHarness,
} from "@/testkit/lightSqliteHarness";
import { createSignedAccountContentBinding } from "@/testkit/accountEncryption";
import { observeSqliteRequests, selectsField } from '@/testkit/observeSqliteRequests';
import {
    createProviderAccountUsageRecordKey,
    createUsageSnapshot,
} from "../providerAccountUsageTestkit";
import {
    readProviderAccountUsageRecord,
    readProviderAccountUsageRecordWithCurrentGuard,
    readProviderAccountUsageHistory,
    readProviderAccountUsageHistoryWitness,
    hasProviderAccountUsageHistory,
    projectProviderAccountUsageRecordV4,
    requestProviderAccountUsageRefresh,
    persistProviderAccountUsageObservation,
    upsertProviderAccountUsageRecord,
    writeProviderAccountUsageRecord,
} from "./recordStorage";
import {
    writeProviderAccountUsageRecordWithPolicy,
} from "./routeWritePolicy";
import { publishUsageRecordChange } from './publishUsageRecordChange';
import { UpsertProviderAccountUsageRecordSchema } from './schemas';
import { normalizeAcquiredProviderAccountUsageSnapshot } from '../../../../../../../cli/src/daemon/connectedServices/accountUsage/acquiredSnapshot';
import {
    ProviderAccountUsagePayloadInvariantError,
} from "./types";

describe("provider account usage record storage (integration)", () => {
    let harness: LightSqliteHarness;

    beforeAll(async () => {
        harness = await createLightSqliteHarness({
            tempDirPrefix: "happier-provider-account-usage-records-",
            initAuth: true,
            initEncrypt: true,
        });
    }, 120_000);

    afterAll(async () => {
        await harness.close();
    });

    afterEach(async () => {
        harness.resetEnv();
        await db.providerAccountUsageRecord.deleteMany().catch(() => {});
        await db.account.deleteMany().catch(() => {});
    });

    it('publishes the named record when an accepted observation or its subscription changes', async () => {
        const { eventRouter } = await import('@/app/events/connectionEventRouter');
        const emitted = vi.spyOn(eventRouter, 'emitUpdate');
        try {
            const account = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
            const start = Date.now() - 10_000;
            const subscription = { status: 'subscribed' as const, renewal: 'on' as const, observedAtMs: start,
                staleAfterMs: 5_000, lastRefreshError: { code: 'network' as const, observedAtMs: start } };
            const first = { ...createUsageSnapshot({ fetchedAt: start }), subscription };
            const write = (snapshot: typeof first) => writeProviderAccountUsageRecordWithPolicy({
                accountId: account.id, recordId: first.recordId, recordKey: first.recordKey,
                payloadMode: 'plain_json_v1', status: 'ok', snapshot: ProviderAccountUsageSnapshotV1Schema.parse(snapshot),
                fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
            });
            const latest = () => emitted.mock.calls.filter(([event]) => event.userId === account.id
                && event.payload.body.t === 'account-change').at(-1)?.[0].payload;
            const entityIds = buildProviderAccountUsageMaterialChangesV1(first.recordId).map(change => change.entityId);
            await write(first);
            expect(latest()?.body).toMatchObject({ t: 'account-change', entityIds });
            const firstCursor = latest()?.seq;
            // A write at the same fetch can update ancillary facets, but it
            // cannot replace the provider observation owned by that fetch.
            await write({ ...first, observedAtMs: start + 250 });
            expect(latest()?.seq).toBe(firstCursor);
            await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId }))
                .resolves.toMatchObject({ snapshot: { observedAtMs: first.observedAtMs } });
            let reading = first;
            for (const [fetch, observed, sub, error] of [
                [1_000, 0, 0, 0], // fetch only
                [2_000, 1_000, 0, 0], // fetch and provider
                [2_000, 1_000, 2_000, 0], // same-fetch writes need an ordered read
                [3_000, 3_000, 3_000, 0], // ordinary renewal
                [4_000, 500, 3_000, 0], // newer fetch, lower provider evidence
                [4_000, 500, 3_000, 4_000], // error clock alone is material
            ] as const) {
                const cursor = latest()?.seq;
                reading = { ...reading, fetchedAtMs: start + fetch, observedAtMs: start + observed,
                    subscription: { ...subscription, observedAtMs: start + sub,
                        lastRefreshError: { ...subscription.lastRefreshError, observedAtMs: start + error } } };
                await expect(write(reading)).resolves.toBe('written');
                expect.soft(latest()?.seq).toBeGreaterThan(cursor!);
                expect.soft(latest()?.body).toMatchObject({ t: 'account-change', entityIds });
                await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId }))
                    .resolves.toMatchObject({ snapshot: reading });
            }
            const cursor = latest()?.seq;
            await expect(write(first)).resolves.toBe('stale');
            expect(latest()?.seq).toBe(cursor);
        } finally { emitted.mockRestore(); }
    });

    it.each(['plain', 'e2ee'] as const)('keeps first-read status but retains only measured quota history (%s)', async (mode) => {
        const account = await db.account.create({
            data: { ...(mode === 'e2ee' ? createSignedAccountContentBinding() : {}), encryptionMode: mode },
            select: { id: true },
        });
        const measuredAt = Date.now() - 1;
        const reading = createUsageSnapshot({ fetchedAt: measuredAt });
        const key = { accountId: account.id, recordId: reading.recordId };
        const empty = { ...reading, fetchedAtMs: 0, observedAtMs: 0, state: 'not_loaded' as const,
            confidence: 'unknown' as const, meters: [] };
        const errorAt = measuredAt - 1;
        const failure = ProviderAccountUsageSnapshotV1Schema.parse({
            ...empty, state: 'error_last_known_good',
            diagnostics: [{ kind: 'provider_http', code: 'network', observedAtMs: errorAt }],
        });
        const write = (snapshot: typeof reading, status: 'ok' | 'unavailable' | 'error', refreshErrorAt?: number) =>
            writeProviderAccountUsageRecordWithPolicy({
                ...key, recordKey: reading.recordKey, status,
                fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
                ...(mode === 'plain' ? { payloadMode: 'plain_json_v1', snapshot } : {
                    payloadMode: 'sealed_account_scoped_v1',
                    sealedPayload: { format: 'account_scoped_v1', ciphertext: status, refreshErrorAt },
                }),
            });
        const history = () => readProviderAccountUsageHistory({ ...key,
            history: { range: { startAtMs: 0, endAtMs: measuredAt + 1 }, pageSize: 10 } });
        const dayChange = async () => {
            const entityIds = buildProviderAccountUsageMaterialChangesV1(reading.recordId).map(change => change.entityId);
            return readProviderAccountUsageDayChangeV1(await db.accountChange.findMany({
                where: { accountId: account.id, kind: 'account', entityId: { in: entityIds } },
            }));
        };
        await expect(write(empty, 'unavailable')).resolves.toBe('written');
        await expect(readProviderAccountUsageRecord(key)).resolves.toMatchObject({ status: 'unavailable', fetchedAt: 0 });
        expect.soft((await history()).entries.map(entry => entry.observedAtMs)).toEqual([]);
        expect.soft(await dayChange()).toBeUndefined();

        await expect(write(failure, 'error', errorAt)).resolves.toBe('written');
        await expect(readProviderAccountUsageRecord(key)).resolves.toMatchObject({ status: 'error', fetchedAt: 0 });
        expect.soft((await history()).entries.map(entry => entry.observedAtMs)).toEqual([]);
        expect.soft(await dayChange()).toBeUndefined();

        await expect(write(reading, 'ok')).resolves.toBe('written');
        await expect(readProviderAccountUsageRecord(key)).resolves.toMatchObject({ status: 'ok', fetchedAt: measuredAt,
            metadata: { daySummaryPendingDays: [Math.floor(measuredAt / 86_400_000) * 86_400_000] } });
        expect((await history()).entries.map(entry => entry.observedAtMs)).toEqual([measuredAt]);
        expect(await dayChange()).toMatchObject({ history: { fromAtMs: measuredAt } });

        const refreshFailedAt = measuredAt + 1;
        const retainedFailure = ProviderAccountUsageSnapshotV1Schema.parse({
            ...reading, state: 'error_last_known_good',
            diagnostics: [{ kind: 'provider_http', code: 'network', observedAtMs: refreshFailedAt }],
        });
        await expect(write(retainedFailure, 'error', refreshFailedAt)).resolves.toBe('written');
        await expect(readProviderAccountUsageRecord(key)).resolves.toMatchObject({ status: 'error', fetchedAt: measuredAt });
        const retained = (await history()).entries;
        expect(retained.map(entry => entry.observedAtMs)).toEqual([measuredAt, measuredAt]);
        expect(retained.map(entry => entry.record.status)).toEqual(expect.arrayContaining(['ok', 'error']));
    });

    it('chains interleaved and back-to-back usage publications to the exact record within the existing query budget', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain' }, select: { id: true } });
        const dayStartAtMs = Math.floor(Date.now() / 86_400_000) * 86_400_000;
        const gemini = buildProviderAccountUsageRecordId(createProviderAccountUsageRecordKey({ providerId: 'gemini' }));
        const claude = buildProviderAccountUsageRecordId(createProviderAccountUsageRecordKey({ providerId: 'claude' }));
        const publish = async (recordId: string, ...offsets: number[]) => {
            const accountChangeQueries: string[] = [];
            const stop = observeSqliteRequests({ before: ({ model, action }) => {
                if (model === 'AccountChange') accountChangeQueries.push(action);
            } });
            try {
                await inTx(async tx => {
                    for (const offset of offsets) {
                        publishUsageRecordChange(tx, { accountId: account.id, recordId, dayStartAtMs,
                            historyFromAtMs: dayStartAtMs + offset });
                    }
                });
            } finally {
                stop();
            }
            expect(accountChangeQueries.filter(action => action === 'findMany')).toHaveLength(offsets.length);
            expect(accountChangeQueries.length).toBeLessThanOrEqual(3 * offsets.length);
            const [global, exact] = buildProviderAccountUsageMaterialChangesV1(recordId);
            const rows = await db.accountChange.findMany({
                where: { accountId: account.id, kind: 'account', entityId: { in: [global.entityId, exact.entityId] } },
            });
            const day = readProviderAccountUsageDayChangeV1(rows);
            expect(day).toBeDefined();
            return day!;
        };

        const firstGemini = await publish(gemini, 1_000);
        const firstClaude = await publish(claude, 2_000);
        const secondGemini = await publish(gemini, 3_000);
        const secondClaude = await publish(claude, 4_000);
        const finalGemini = await publish(gemini, 5_000, 6_000);

        expect(secondGemini.publication?.afterCursor).toBe(firstGemini.throughCursor);
        expect(secondClaude.publication?.afterCursor).toBe(firstClaude.throughCursor);
        expect(finalGemini.publication?.afterCursor).toBe(finalGemini.throughCursor - 2);
        expect(finalGemini.history).toEqual({ fromAtMs: dayStartAtMs + 6_000, afterCursor: finalGemini.throughCursor - 2 });
        expect(finalGemini.publication!.afterCursor).toBeGreaterThan(secondGemini.throughCursor);
    });

    it('acknowledges current-record mutations without reading a payload while its write lock is held', async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: 'plain' },
            select: { id: true },
        });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 3_000 });
        // This persistence boundary rejects the redundant roundtrip that used
        // to prolong the caller's credential/record locks. Verify actual rows
        // separately through the unwrapped database after acknowledgement.
        const write = (snapshot: typeof first) => ({
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: 'plain_json_v1' as const, status: 'ok' as const, snapshot,
            fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
        });
        const next = createUsageSnapshot({ fetchedAt: first.fetchedAtMs + 1_000, planLabel: 'changed' });
        await inTx(async tx => {
            const client = {
                providerAccountUsageRecord: new Proxy(tx.providerAccountUsageRecord, {
                    get(target, property, receiver) {
                        if (property === 'findUnique') return () => {
                            throw new Error('Payload read extends the current-record write lock');
                        };
                        return Reflect.get(target, property, receiver);
                    },
                }),
                providerAccountUsageHistory: tx.providerAccountUsageHistory,
                $executeRaw: tx.$executeRaw.bind(tx),
            };
            await expect(persistProviderAccountUsageObservation(write(first), null, client))
                .resolves.toEqual({ historyChanged: true });
            await expect(persistProviderAccountUsageObservation(write(next), {
                fetchedAt: first.fetchedAtMs,
            }, client)).resolves.toEqual({ historyChanged: true });
            await expect(persistProviderAccountUsageObservation(write(first), {
                fetchedAt: first.fetchedAtMs,
            }, client)).resolves.toBeNull();
        });
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId }))
            .resolves.toMatchObject({ fetchedAt: next.fetchedAtMs, snapshot: { planLabel: 'changed' } });
    });

    it('preserves the derived page projection across accepted latest updates without changing exact witnesses', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const write = (snapshot: typeof first) => writeProviderAccountUsageRecordWithPolicy({ accountId: account.id,
            recordId: first.recordId, recordKey: first.recordKey, payloadMode: 'plain_json_v1', status: 'ok',
            snapshot, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs });
        await write(first);
        const range = { startAtMs: first.fetchedAtMs, endAtMs: first.fetchedAtMs + 10_000 };
        const history = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history: { range, pageSize: 100 } });
        const witness = history.entries[0]!;
        const pageProjection = { recordId: first.recordId, encoding: PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING, demand: { range, resolution: 'accepted_observations' as const },
            frontier: { id: witness.id, observedAtMs: witness.observedAtMs }, observationCount: 1,
            content: sealProviderAccountUsagePageProjectionV1({ accountMode: 'plain', projection: buildProviderAccountUsagePageProjectionV1({
                recordId: first.recordId, range, history: { entries: [{ id: witness.id, observedAtMs: witness.observedAtMs, snapshot: first }], nextCursor: null },
            }) }) };
        await db.providerAccountUsageRecord.update({ where: { accountId_recordId: { accountId: account.id, recordId: first.recordId } },
            data: { metadata: { pageProjection } } });
        await db.providerAccountUsageRecord.update({ where: { accountId_recordId: { accountId: account.id, recordId: first.recordId } },
            data: { metadata: { pageProjection, futureReadExtension: { value: true } } } });
        const readParams = { accountId: account.id, recordId: first.recordId };
        expect((await readProviderAccountUsageRecordWithCurrentGuard(readParams, db))?.record.metadata?.pageProjection).toEqual(pageProjection);
        expect(await readProviderAccountUsagePageProjection({ ...readParams, projection: pageProjection.demand }, db))
            .toEqual({ projection: pageProjection, complete: true });
        await write({ ...first, fetchedAtMs: first.fetchedAtMs + 500, observedAtMs: first.observedAtMs + 500 });
        expect((await readProviderAccountUsageRecordWithCurrentGuard(readParams, db))?.record.metadata?.pageProjection).toEqual(pageProjection);
        expect(await readProviderAccountUsagePageProjection({ ...readParams, projection: pageProjection.demand }, db))
            .toEqual({ projection: pageProjection, complete: false });
        expect(await writeProviderAccountUsagePageProjection({ accountId: account.id, value: pageProjection }, db)).toBeNull();
        await write({ ...first, planLabel: 'new plan', fetchedAtMs: first.fetchedAtMs + 1000, observedAtMs: first.observedAtMs + 1000 });
        const row = await db.providerAccountUsageRecord.findUniqueOrThrow({ where: { accountId_recordId: { accountId: account.id, recordId: first.recordId } } });
        expect(row.pageProjection).toEqual(pageProjection);
        expect(row.metadata).not.toHaveProperty('pageProjection');
        const accepted = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId,
            history: { range, pageSize: 100 } });
        expect(accepted.entries.map(entry => entry.observedAtMs))
            .toEqual([first.fetchedAtMs, first.fetchedAtMs + 500, first.fetchedAtMs + 1000]);
        expect(accepted.entries[2]!.record.metadata).not.toHaveProperty('pageProjection');
        expect(await readProviderAccountUsageHistoryWitness({ accountId: account.id, recordId: first.recordId,
            witness: pageProjection.frontier })).toEqual(witness);
    });

    it('keeps current-record database results independent of retained page-projection size', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const key = { accountId: account.id, recordId: snapshot.recordId };
        const subscription = { status: 'subscribed' as const, renewal: 'off' as const,
            observedAtMs: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs };
        await upsertProviderAccountUsageRecord({ ...key, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1',
            status: 'ok', snapshot, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs,
            refreshRequestedAt: snapshot.fetchedAtMs + 1, metadata: { subscription, materialFingerprint: 'retained' } });
        const returnedBytes: number[] = [];
        const capture = (value: unknown) => {
            returnedBytes.push(Buffer.byteLength(JSON.stringify(value, (_key, leaf) => typeof leaf === 'bigint' ? Number(leaf) : leaf)));
            return value;
        };
        // Observe actual driver results before parsing; stripping metadata in JS
        // would still transfer the entire retained projection and fail this test.
        const storage = new Proxy(db, {
            get(target, property, receiver) {
                if (property === '$queryRaw') return async (...args: Parameters<typeof db.$queryRaw>) => capture(await target.$queryRaw(...args));
                if (property === 'providerAccountUsageRecord') return new Proxy(target.providerAccountUsageRecord, {
                    get(delegate, method, delegateReceiver) {
                        if (method === 'findUnique') return async (...args: Parameters<typeof delegate.findUnique>) => capture(await delegate.findUnique(...args));
                        return Reflect.get(delegate, method, delegateReceiver);
                    },
                });
                return Reflect.get(target, property, receiver);
            },
        });
        for (const repetitions of [1, 4096]) {
            const pageProjection = { recordId: snapshot.recordId, encoding: PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING,
                demand: { range: { startAtMs: 0, endAtMs: snapshot.fetchedAtMs + 1 }, resolution: 'accepted_observations' as const },
                frontier: null, observationCount: 0, content: { t: 'encrypted' as const, c: 'projection-only'.repeat(repetitions) } };
            await db.providerAccountUsageRecord.update({ where: { accountId_recordId: key },
                data: { metadata: { subscription, materialFingerprint: 'retained', pageProjection } } });
            const record = await readProviderAccountUsageRecord(key, storage);
            expect(record).toMatchObject({ snapshot: { ...snapshot, subscription }, fetchedAt: snapshot.fetchedAtMs,
                refreshRequestedAt: snapshot.fetchedAtMs + 1, metadata: { subscription, materialFingerprint: 'retained' } });
            expect(record?.metadata).toEqual({ subscription, materialFingerprint: 'retained' });
            expect((await readProviderAccountUsageRecordWithCurrentGuard(key, db))?.rawMetadata).toMatchObject({ pageProjection });
        }
        expect(returnedBytes).toHaveLength(2);
        expect(returnedBytes[1], 'projection growth transfers zero additional current-record bytes').toBe(returnedBytes[0]);
        await expect(readProviderAccountUsageRecord({ ...key, accountId: `${account.id}-other` }, storage)).resolves.toBeNull();
    });

    it('keeps an interior Pending reset witness after material changes and unchanged refreshes', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 10_000 });
        const write = (offset: number, snapshot = first) => writeProviderAccountUsageRecordWithPolicy({ accountId: account.id,
            recordId: first.recordId, recordKey: first.recordKey, payloadMode: 'plain_json_v1', status: 'ok',
            fetchedAt: first.fetchedAtMs + offset, staleAfterMs: first.staleAfterMs,
            snapshot: { ...snapshot, fetchedAtMs: first.fetchedAtMs + offset, observedAtMs: first.observedAtMs + offset } });
        const middle = { ...first, planLabel: 'middle entitlement' };
        await write(0); await write(1000, middle);
        const history = { range: { startAtMs: first.fetchedAtMs, endAtMs: first.fetchedAtMs + 10_000 }, pageSize: 100 };
        const before = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history });
        expect(before.entries.map(entry => entry.observedAtMs)).toEqual([first.fetchedAtMs, first.fetchedAtMs + 1000]);
        const pinned = before.entries[1]!;
        const session = await db.session.create({ data: { accountId: account.id, tag: 'compact-witness', metadata: '{}', agentState: '{}' }, select: { id: true } });
        await db.sessionPendingMessage.create({ data: { sessionId: session.id, authorAccountId: account.id,
            localId: 'held', position: 0, requestedAction: { v: 1, kind: 'reset_start', reset: {
                recordId: first.recordId, meterId: 'weekly', witness: { id: pinned.id, observedAtMs: pinned.observedAtMs },
                source: { ref: { service: { pluginId: 'example.usage', localId: 'usage' }, accountId: 'connected-account' }, bindingKind: 'account' },
            } }, content: { t: 'plain', v: { text: 'held' } } } });
        const changed = { ...first, planLabel: 'changed entitlement' };
        await write(2000, changed); await write(3000, changed);
        const after = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history });
        expect(after.entries.map(entry => entry.observedAtMs)).toEqual([
            first.fetchedAtMs, first.fetchedAtMs + 1000, first.fetchedAtMs + 2000, first.fetchedAtMs + 3000,
        ]);
        expect(await readProviderAccountUsageHistoryWitness({ accountId: account.id, recordId: first.recordId,
            witness: { id: pinned.id, observedAtMs: pinned.observedAtMs } })).toEqual(pinned);
    });

    it('validates each distinct projection prefix once and seeks only the remaining tail', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const write = (snapshot: typeof first) => writeProviderAccountUsageRecordWithPolicy({ accountId: account.id,
            recordId: first.recordId, recordKey: first.recordKey, payloadMode: 'plain_json_v1', status: 'ok',
            snapshot, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs });
        await write(first);
        await write({ ...first, fetchedAtMs: first.fetchedAtMs + 1000, planLabel: 'changed entitlement' });
        const params = { accountId: account.id, recordId: first.recordId };
        const range = { startAtMs: first.fetchedAtMs, endAtMs: first.fetchedAtMs + 2000 };
        const history = await readProviderAccountUsageHistory({ ...params, history: { range, pageSize: 100 } });
        const [oldest, last] = history.entries;
        if (!oldest || !last) throw new Error('Expected two accepted observations');
        expect(await hasProviderAccountUsageHistory(params, db)).toBe(true);
        const absent = { ...params, accountId: account.id + '-absent' };
        expect(await hasProviderAccountUsageHistory(absent, db)).toBe(false);
        expect(await readProviderAccountUsageHistory({ ...absent, history: { range, pageSize: 100 } }))
            .toEqual({ entries: [], nextCursor: null });
        expect(await readProviderAccountUsageHistoryWitness({ ...absent, witness: { id: last.id, observedAtMs: last.observedAtMs } })).toBeNull();
        const demand = { range, resolution: 'accepted_observations' as const };
        const projection = { recordId: first.recordId, encoding: PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING, demand,
            observationCount: 2, frontier: { id: last.id, observedAtMs: last.observedAtMs },
            content: sealProviderAccountUsagePageProjectionV1({ accountMode: 'plain', projection: buildProviderAccountUsagePageProjectionV1({
                recordId: first.recordId, range, history: { entries: history.entries.map(entry => ({ id: entry.id,
                    observedAtMs: entry.observedAtMs, snapshot: entry.record.snapshot! })), nextCursor: null },
            }) }) };
        await db.providerAccountUsageRecord.update({ where: { accountId_recordId: params }, data: { metadata: { pageProjection: projection } } });
        const held = { demand, frontier: projection.frontier, observationCount: 2, contentMode: 'plain' as const };
        const read = (heldProjection = held) => readProviderAccountUsagePageProjection({ ...params, projection: demand, heldProjection }, db);
        const statements: string[] = [];
        const stop = observeSqliteRequests({ before(request) {
            if (request.model === 'ProviderAccountUsageHistory' || (request.action === 'queryRaw'
                && JSON.stringify(request.args).includes('ProviderAccountUsageHistory'))) statements.push(request.action);
        } });
        try {
            expect(await read()).toMatchObject({ projection, complete: true, prefix: { complete: true } });
        } finally { stop(); }
        expect(statements, 'combined count/frontier and remaining tail').toHaveLength(2);
        expect(await writeProviderAccountUsagePageProjection({ accountId: account.id, value: projection }, db)).toEqual(projection);
        const retained = await db.providerAccountUsageHistory.findUniqueOrThrow({ where: { id: last.id } });
        await db.providerAccountUsageHistory.create({ data: { ...params, id: 'zzzz-later-at-same-time',
            observedAt: retained.observedAt, payload: retained.payload! } });
        expect(await read()).toMatchObject({ projection, complete: false, prefix: { complete: false } });
        expect(await read({ ...held, observationCount: 1, frontier: { id: oldest.id, observedAtMs: oldest.observedAtMs } }))
            .toMatchObject({ projection, complete: false, prefix: { held: { observationCount: 1 }, complete: false } });
        await db.providerAccountUsageHistory.create({ data: { ...params, id: 'backdated',
            observedAt: new Date(first.fetchedAtMs + 500), payload: retained.payload! } });
        expect(await read()).toEqual({ projection: null, complete: false });
        await db.providerAccountUsageHistory.delete({ where: { id: 'backdated' } });
        await db.providerAccountUsageHistory.delete({ where: { id: oldest.id } });
        expect(await read()).toEqual({ projection: null, complete: false });
        await db.providerAccountUsageHistory.deleteMany({ where: params });
        expect(await hasProviderAccountUsageHistory(params, db)).toBe(false);
        const empty = { ...projection, observationCount: 0, frontier: null,
            content: sealProviderAccountUsagePageProjectionV1({ accountMode: 'plain', projection: buildProviderAccountUsagePageProjectionV1({
                recordId: first.recordId, range, history: { entries: [], nextCursor: null },
            }) }) };
        expect(await writeProviderAccountUsagePageProjection({ accountId: account.id, value: empty }, db)).toEqual(empty);
        const emptyRead = (endAtMs: number) => readProviderAccountUsagePageProjection({ ...params,
            projection: { ...demand, range: { ...range, endAtMs } },
            heldProjection: { ...held, observationCount: 0, frontier: null } }, db);
        expect(await emptyRead(range.endAtMs)).toMatchObject({ projection: empty, complete: true, prefix: { complete: true } });
        await db.providerAccountUsageHistory.create({ data: { ...params, id: 'outside-original-range',
            observedAt: new Date(range.endAtMs), payload: retained.payload! } });
        expect(await emptyRead(range.endAtMs)).toMatchObject({ projection: empty, complete: true, prefix: { complete: true } });
        expect(await emptyRead(range.endAtMs + 1)).toMatchObject({ projection: empty, complete: false, prefix: { complete: false } });
    });

    it('reads existing uncompacted history with unknown persisted fields but keeps writes canonical', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() - 1000 });
        const write = { accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: 'plain_json_v1' as const, status: 'ok' as const, fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs, snapshot };
        await writeProviderAccountUsageRecordWithPolicy(write);
        const row = await db.providerAccountUsageHistory.findFirstOrThrow({ where: { accountId: account.id } });
        await db.providerAccountUsageHistory.update({ where: { id: row.id }, data: { payload: {
            ...write, unknownHistoryField: true, metadata: { unknownMetadata: true },
            snapshot: { ...snapshot, unknownSnapshotField: true, meters: snapshot.meters.map(meter => ({ ...meter, unknownMeterField: true })) },
        } } });
        const strictWriteParse = vi.spyOn(UpsertProviderAccountUsageRecordSchema, 'parse');
        const { page, witness } = await (async () => {
            try {
                const page = await readProviderAccountUsageHistory({ accountId: account.id, recordId: snapshot.recordId,
                    history: { range: { startAtMs: snapshot.fetchedAtMs, endAtMs: snapshot.fetchedAtMs + 1 }, pageSize: 10 } });
                const witness = await readProviderAccountUsageHistoryWitness({ accountId: account.id, recordId: snapshot.recordId,
                    witness: { id: row.id, observedAtMs: snapshot.fetchedAtMs } });
                expect(strictWriteParse).toHaveBeenCalledTimes(0);
                return { page, witness };
            } finally {
                strictWriteParse.mockRestore();
            }
        })();
        expect(page.entries[0]?.record.snapshot).toEqual(snapshot);
        expect(page.entries[0]?.record).not.toHaveProperty('unknownHistoryField');
        expect(witness).toEqual(page.entries[0]);
        await db.providerAccountUsageRecord.update({ where: { accountId_recordId: { accountId: account.id, recordId: snapshot.recordId } },
            data: { recordKeyJson: { ...snapshot.recordKey, unknownKeyField: true },
                metadata: { unknownMetadata: true },
                snapshot: { ...snapshot, unknownSnapshotField: true,
                    meters: snapshot.meters.map(meter => ({ ...meter, unknownMeterField: true })) } } });
        expect((await readProviderAccountUsageRecord({ accountId: account.id, recordId: snapshot.recordId }))?.snapshot).toEqual(snapshot);
        const noncanonicalWrite = { ...write, snapshot: { ...snapshot, unknownSnapshotField: true } };
        await expect(upsertProviderAccountUsageRecord(noncanonicalWrite)).rejects.toThrow();
        for (const malformed of [
            { ...write, snapshot: { ...snapshot, staleAfterMs: 'invalid' } },
            { ...write, recordId: buildProviderAccountUsageRecordId({ ...snapshot.recordKey, accountSubjectId: 'other-account' }) },
            { ...write, payloadMode: 'sealed_account_scoped_v1' },
        ]) {
            await db.providerAccountUsageHistory.update({ where: { id: row.id }, data: { payload: malformed } });
            await expect(readProviderAccountUsageHistory({ accountId: account.id, recordId: snapshot.recordId,
                history: { range: { startAtMs: snapshot.fetchedAtMs, endAtMs: snapshot.fetchedAtMs + 1 }, pageSize: 10 } }))
                .rejects.toBeInstanceOf(ProviderAccountUsagePayloadInvariantError);
            await expect(readProviderAccountUsageHistoryWitness({ accountId: account.id, recordId: snapshot.recordId,
                witness: { id: row.id, observedAtMs: snapshot.fetchedAtMs } }))
                .rejects.toBeInstanceOf(ProviderAccountUsagePayloadInvariantError);
        }
    });


    it("reads predecessor plain recovery details from metadata into the intrinsic V4 snapshot", async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const subscription = { status: "subscribed", renewal: "off", observedAtMs: snapshot.fetchedAtMs, staleAfterMs: 60000 };
        const recoveryCreditDetails = { reset_one: { remainingCount: 2, appliesToProviderLimitIds: ["weekly"] } };
        await upsertProviderAccountUsageRecord({
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: "plain_json_v1", status: "ok", fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs, snapshot,
        });
        // 0.2 recordStorage writes supplemental facts in metadata beside its strict base snapshot.
        await db.providerAccountUsageRecord.update({
            where: { accountId_recordId: { accountId: account.id, recordId: snapshot.recordId } },
            data: {
                snapshot: {
                    ...snapshot,
                    recoveryCredits: {
                        kind: "usage_limit_resets", availableCount: 1,
                        credits: [{ providerCreditId: "reset_one", kind: "rate_limit_reset", status: "available" }],
                    },
                },
                metadata: { subscription, recoveryCreditDetails },
            },
        });
        const record = await readProviderAccountUsageRecord({ accountId: account.id, recordId: snapshot.recordId });
        expect(record?.snapshot).toMatchObject({ subscription, recoveryCreditDetails, meters: snapshot.meters });
        expect(projectProviderAccountUsageRecordV4(record!, []).content)
            .toMatchObject({ t: "plain", v: { subscription, recoveryCreditDetails } });
        const nativeDetails = { reset_one: { remainingCount: 1, appliesToProviderLimitIds: [] } };
        const nativeSubscription = { ...subscription, renewal: "on" };
        await db.providerAccountUsageRecord.update({
            where: { accountId_recordId: { accountId: account.id, recordId: snapshot.recordId } },
            data: { snapshot: { ...snapshot, subscription: nativeSubscription, recoveryCreditDetails: nativeDetails } },
        });
        expect((await readProviderAccountUsageRecord({ accountId: account.id, recordId: snapshot.recordId }))?.snapshot)
            .toMatchObject({ subscription: nativeSubscription, recoveryCreditDetails: nativeDetails });
        const native = { ...snapshot, fetchedAtMs: snapshot.fetchedAtMs + 1000, observedAtMs: snapshot.observedAtMs + 1000 };
        await writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: "plain_json_v1", status: "ok", fetchedAt: native.fetchedAtMs,
            staleAfterMs: native.staleAfterMs, snapshot: native,
        });
        expect((await readProviderAccountUsageRecord({ accountId: account.id, recordId: snapshot.recordId }))?.snapshot)
            .not.toHaveProperty("recoveryCreditDetails");
    });

    it("preserves every credential alias when another source reports the same usage observation", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" }, select: { id: true } });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const source = (index: number) => ({ serviceId: "openai-codex" as const, profileId: `profile-${index}`, bindingKind: "profile" as const });
        const sealed = { format: "account_scoped_v1" as const, ciphertext: "opaque-quota" };
        const write = {
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: "sealed_account_scoped_v1" as const, status: "ok" as const, fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs, sealedPayload: { format: "account_scoped_v1" as const, ciphertext: "opaque-base" },
        };
        await upsertProviderAccountUsageRecord({ ...write, metadata: {
            materialFingerprint: "same-observation",
            legacyQuotaCompatibilityProjections: Array.from({ length: 100 }, (_, index) => ({
                source: source(index), providerAccountUsageFetchedAt: snapshot.fetchedAtMs, sealed,
            })),
        } });
        await expect(writeProviderAccountUsageRecordWithPolicy({ ...write,
            materialFingerprint: "same-observation",
            legacyQuotaCompatibility: { source: source(100), sealed },
        })).resolves.toBe("written");
        const retained = await readProviderAccountUsageRecord({ accountId: account.id, recordId: snapshot.recordId });
        const aliases = retained?.metadata?.legacyQuotaCompatibilityProjections;
        expect(aliases).toHaveLength(101);
        expect(aliases?.some(alias => alias.source.profileId === "profile-0")).toBe(true);
        expect(aliases?.some(alias => alias.source.profileId === "profile-100")).toBe(true);
        const history = await db.providerAccountUsageHistory.findMany({
            where: { accountId: account.id, recordId: snapshot.recordId },
            select: { payload: true },
        });
        const storedBytes = history.map(({ payload }) => Buffer.byteLength(JSON.stringify(payload)));
        const observationBytes = Buffer.byteLength(JSON.stringify({
            ...write, metadata: { materialFingerprint: "same-observation" },
        }));
        expect(storedBytes).toEqual([observationBytes]);
        const exact = await readProviderAccountUsageHistory({
            accountId: account.id, recordId: snapshot.recordId,
            history: { range: { startAtMs: write.fetchedAt, endAtMs: write.fetchedAt + 1 }, pageSize: 10 },
        });
        expect(exact.entries.map(entry => entry.record.sealedPayload)).toEqual([write.sealedPayload]);
    });

    it("preserves opaque recovery details in current and historical V4 encrypted projections", async () => {
        const account = await db.account.create({ data: { ...createSignedAccountContentBinding(), encryptionMode: "e2ee" }, select: { id: true } });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const recoveryCreditDetails = { ciphertext: "opaque-recovery-details" };
        await writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: "sealed_account_scoped_v1", status: "ok", fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
            sealedPayload: { format: "account_scoped_v1", ciphertext: "opaque-base", recoveryCreditDetails },
        });
        const storedSealed = { format: "account_scoped_v1", ciphertext: "opaque-base", unknownEnvelopeField: true,
            recoveryCreditDetails: { ...recoveryCreditDetails, unknownFacetField: true } };
        await db.providerAccountUsageRecord.update({
            where: { accountId_recordId: { accountId: account.id, recordId: snapshot.recordId } },
            data: { sealedPayload: storedSealed },
        });
        const accepted = await db.providerAccountUsageHistory.findFirstOrThrow({ where: { accountId: account.id } });
        await db.providerAccountUsageHistory.update({ where: { id: accepted.id }, data: { payload: {
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: "sealed_account_scoped_v1", status: "ok", fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs, sealedPayload: storedSealed, unknownHistoryField: true,
        } } });
        const current = await readProviderAccountUsageRecord({ accountId: account.id, recordId: snapshot.recordId });
        expect(projectProviderAccountUsageRecordV4(current!, []).content)
            .toEqual({ t: "encrypted", c: "opaque-base", recoveryCreditDetails });
        const history = await readProviderAccountUsageHistory({
            accountId: account.id, recordId: snapshot.recordId,
            history: { range: { startAtMs: snapshot.fetchedAtMs, endAtMs: snapshot.fetchedAtMs + 1 }, pageSize: 10 },
        });
        expect(history.entries.map(entry => projectProviderAccountUsageRecordV4(entry.record, []).content))
            .toEqual([{ t: "encrypted", c: "opaque-base", recoveryCreditDetails }]);
    });

    it('retains advancing observation clocks and pages the requested range', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = { ...createUsageSnapshot({ fetchedAt: Date.now() - 3000 }),
            diagnostics: [{ kind: 'provider_http' as const, status: 200, observedAtMs: 1, headers: { 'x-request-id': 'first' } }] };
        const write = (snapshot: typeof first, materialFingerprint: string) => writeProviderAccountUsageRecordWithPolicy({ accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1', status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, snapshot, materialFingerprint });
        await write(first, 'first');
        await write({ ...first, fetchedAtMs: first.fetchedAtMs + 1000, observedAtMs: first.observedAtMs + 1000,
            diagnostics: [{ kind: 'provider_http', status: 200, observedAtMs: 2, headers: { 'x-request-id': 'second' } }] }, 'first');
        const changed = { ...first, fetchedAtMs: first.fetchedAtMs + 2000, observedAtMs: first.observedAtMs + 2000, planLabel: 'changed entitlement' };
        await write(changed, 'changed');
        const range = { startAtMs: first.fetchedAtMs, endAtMs: changed.fetchedAtMs + 1 };
        const page = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history: { range, pageSize: 1 } });
        expect(page.entries.map(entry => entry.record.snapshot)).toEqual([first]);
        expect(page.nextCursor).not.toBeNull();
        const next = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history: { range, pageSize: 2, cursor: page.nextCursor! } });
        expect(next.entries.map(entry => entry.observedAtMs)).toEqual([first.fetchedAtMs + 1000, changed.fetchedAtMs]);
        expect(next.nextCursor).toBeNull();
    });

    it('retains reset-boundary witnesses even when plain readings have the same caller fingerprint', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const at = Date.now() - 3000;
        const base = createUsageSnapshot({ fetchedAt: at });
        const snapshots = [at, at + 1000, at + 2000].map(time => ({ ...base, observedAtMs: time, fetchedAtMs: time,
            meters: base.meters.map(meter => ({ ...meter, resetsAt: at + 1000, windowDurationMs: 10_000 })) }));
        for (const snapshot of snapshots) await writeProviderAccountUsageRecordWithPolicy({ accountId: account.id,
            recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1', status: 'ok',
            snapshot, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, materialFingerprint: 'same-reading' });
        const history = await readProviderAccountUsageHistory({ accountId: account.id, recordId: base.recordId,
            history: { range: { startAtMs: at, endAtMs: at + 3000 }, pageSize: 10 } });
        expect(history.entries.map(entry => entry.record.snapshot)).toEqual(snapshots);
        expect((await db.account.findUniqueOrThrow({ where: { id: account.id }, select: { seq: true } })).seq)
            .toBe(snapshots.length * buildProviderAccountUsageMaterialChangesV1(base.recordId).length);
    });

    it('keeps both witnessed endpoints of a flat quota run across UTC days', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const dayMs = 86_400_000;
        const day1 = Math.floor(Date.now() / dayMs) * dayMs - 7 * dayMs;
        const day6 = day1 + 5 * dayMs;
        const first = createUsageSnapshot({ fetchedAt: day1 });
        const reading = (time: number) => ({ ...first, fetchedAtMs: time, observedAtMs: time,
            meters: first.meters.map(meter => ({ ...meter, used: 20, remaining: 80, remainingPct: 80,
                usedPct: 20, utilizationPct: 20, resetsAt: day1 + 7 * dayMs,
                windowDurationMs: 7 * dayMs })) });
        const write = (snapshot: typeof first) => writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: 'plain_json_v1', status: 'ok', snapshot, fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs, materialFingerprint: 'flat-twenty-percent',
        });
        const read = () => readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId,
            history: { range: { startAtMs: day1, endAtMs: day6 + dayMs }, pageSize: 10 } });

        await write(reading(day1 + 1000));
        await write(reading(day6 + 1000));
        expect((await read()).entries.map(entry => entry.observedAtMs)).toEqual([day1 + 1000, day6 + 1000]);

        await write(reading(day6 + 2000));
        const held = (await read()).entries[2]!;
        await write(reading(day6 + 3000));
        expect((await read()).entries.map(entry => entry.observedAtMs)).toEqual(
            [day1 + 1000, day6 + 1000, day6 + 2000, day6 + 3000]);
        expect(await readProviderAccountUsageHistoryWitness({ accountId: account.id, recordId: first.recordId,
            witness: { id: held.id, observedAtMs: held.observedAtMs } })).toEqual(held);
        const change = await db.accountChange.findFirstOrThrow({
            where: { accountId: account.id, kind: 'account', entityId: 'provider-account-usage' },
        });
        expect(change.hint).toMatchObject({
            providerAccountUsageHistoryChange: { fromAtMs: day6 + 3000 },
        });
    });

    it('keeps the new witness when the current record has diverged from the retained run', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' } });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 4000 });
        const writeParams = (snapshot: typeof first) => ({ accountId: account.id, recordId: snapshot.recordId,
            recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1' as const, status: 'ok' as const,
            snapshot, fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs });
        await writeProviderAccountUsageRecordWithPolicy(writeParams(first));
        await upsertProviderAccountUsageRecord(writeParams({ ...first, planLabel: 'other' }));
        const repeat = { ...first, fetchedAtMs: first.fetchedAtMs + 1000, observedAtMs: first.observedAtMs + 1000 };
        await expect(writeProviderAccountUsageRecordWithPolicy(writeParams(repeat))).resolves.toBe('written');
        const readParams = { accountId: account.id, recordId: first.recordId };
        await expect(readProviderAccountUsageRecord(readParams)).resolves.toMatchObject({ snapshot: repeat });
        const history = { range: { startAtMs: first.fetchedAtMs, endAtMs: first.fetchedAtMs + 4000 }, pageSize: 10 };
        const page = await readProviderAccountUsageHistory({ ...readParams, history });
        expect(page.entries.map(entry => entry.record.snapshot)).toEqual([first, repeat]);
    });

    it('coalesces plain subscription-only observation refreshes without relying on caller fingerprints', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = { ...createUsageSnapshot({ fetchedAt: Date.now() - 3000 }), subscription: { status: 'subscribed' as const, renewal: 'on' as const, observedAtMs: Date.now() - 3000, staleAfterMs: 5000 } };
        const write = (snapshot: typeof first) => writeProviderAccountUsageRecordWithPolicy({ accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1', status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, snapshot });
        await write(first);
        const refreshed = { ...first, subscription: { ...first.subscription, observedAtMs: first.subscription.observedAtMs + 1000 } };
        await expect(write(refreshed)).resolves.toBe('written');
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId })).resolves.toMatchObject({ snapshot: refreshed });
        await write(first);
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId })).resolves.toMatchObject({ snapshot: refreshed });
        const page = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history: { range: { startAtMs: first.fetchedAtMs, endAtMs: first.fetchedAtMs + 3000 }, pageSize: 10 } });
        expect(page.entries.map(entry => entry.record.snapshot)).toEqual([first]);
    });

    it('retains the first actual accepted observation for pre-history latest records, without backfilling older observations', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        await upsertProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId, recordKey: first.recordKey, payloadMode: 'plain_json_v1', status: 'ok', fetchedAt: first.fetchedAtMs, staleAfterMs: first.staleAfterMs, snapshot: first, metadata: { materialFingerprint: 'first' } });
        const observed = { ...first, fetchedAtMs: first.fetchedAtMs + 1000, observedAtMs: first.observedAtMs + 1000 };
        await writeProviderAccountUsageRecordWithPolicy({ accountId: account.id, recordId: observed.recordId, recordKey: observed.recordKey, payloadMode: 'plain_json_v1', status: 'ok', fetchedAt: observed.fetchedAtMs, staleAfterMs: observed.staleAfterMs, snapshot: observed, materialFingerprint: 'first' });
        const page = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history: { range: { startAtMs: first.fetchedAtMs, endAtMs: observed.fetchedAtMs + 1 }, pageSize: 10 } });
        expect(page.entries.map(entry => entry.record.snapshot)).toEqual([observed]);
    });

    it('ignores identical timestamps and publishes a new history witness for advanced freshness', async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: 'plain' }, select: { id: true } });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const write = (snapshot: typeof first, materialFingerprint: string) => writeProviderAccountUsageRecordWithPolicy({ accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey, payloadMode: 'plain_json_v1', status: 'ok', fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, snapshot, materialFingerprint });
        await write(first, 'first');
        const initial = await db.accountChange.findFirst({ where: { accountId: account.id, kind: 'account', entityId: 'provider-account-usage' } });
        const accountWideChange = buildProviderAccountUsageMaterialChangesV1(first.recordId)[0];
        expect(initial).toMatchObject(accountWideChange);
        const unchangedWrites: string[] = [];
        for (let second = 0; second < 60; second++) unchangedWrites.push(await write(first, 'first'));
        expect(unchangedWrites.filter(outcome => outcome === 'written'), 'identical observations perform zero record writes').toHaveLength(0);
        await write({ ...first, fetchedAtMs: first.fetchedAtMs - 1, observedAtMs: first.observedAtMs - 1, planLabel: 'rejected old tier' }, 'older');
        const unchanged = await db.accountChange.findFirst({ where: { accountId: account.id, kind: 'account', entityId: 'provider-account-usage' } });
        expect(unchanged?.cursor).toEqual(initial?.cursor);
        const refreshed = { ...first, fetchedAtMs: first.fetchedAtMs + 1000, observedAtMs: first.observedAtMs + 1000 };
        await expect(write(refreshed, 'first')).resolves.toBe('written');
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: first.recordId })).resolves.toMatchObject({ fetchedAt: refreshed.fetchedAtMs, snapshot: refreshed });
        const freshnessChanged = await db.accountChange.findFirst({ where: { accountId: account.id, kind: 'account', entityId: 'provider-account-usage' } });
        expect(freshnessChanged?.cursor).toBeGreaterThan(initial!.cursor);
        const history = await readProviderAccountUsageHistory({ accountId: account.id, recordId: first.recordId, history: { range: { startAtMs: first.fetchedAtMs, endAtMs: refreshed.fetchedAtMs + 1 }, pageSize: 10 } });
        expect(history.entries.map(entry => entry.record.snapshot)).toEqual([first, refreshed]);
        await write({ ...first, fetchedAtMs: first.fetchedAtMs + 2000, observedAtMs: first.observedAtMs + 2000, planLabel: 'new tier' }, 'changed');
        const changed = await db.accountChange.findFirst({ where: { accountId: account.id, kind: 'account', entityId: 'provider-account-usage' } });
        expect(changed?.cursor).toBeGreaterThan(freshnessChanged!.cursor);
        expect(changed?.hint).toMatchObject({
            ...accountWideChange.hint,
            providerAccountUsageHistoryChange: { fromAtMs: first.fetchedAtMs + 2000 },
        });
    });

    it("persists refresh-requested records without requiring a payload", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const recordKey = createProviderAccountUsageRecordKey();
        const recordId = buildProviderAccountUsageRecordId(recordKey);
        const refreshRequestedAt = Date.now();

        await expect(writeProviderAccountUsageRecord({
            accountId: account.id,
            recordId,
            recordKey,
            payloadMode: "plain_json_v1",
            status: "refresh_requested",
            refreshRequestedAt,
        })).resolves.toMatchObject({
            recordId,
            status: "refresh_requested",
            refreshRequestedAt,
        });
        await expect(readProviderAccountUsageRecord({
            accountId: account.id,
            recordId,
        })).resolves.toMatchObject({
            recordId,
            status: "refresh_requested",
            refreshRequestedAt,
        });
    });

    it("rejects invalid payload-mode combinations", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() });

        await expect(upsertProviderAccountUsageRecord({
            accountId: account.id,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            payloadMode: "plain_json_v1",
            snapshot,
            sealedPayload: {
                format: "account_scoped_v1",
                ciphertext: "sealed-payload",
            },
            status: "ok",
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
        })).rejects.toBeInstanceOf(
            ProviderAccountUsagePayloadInvariantError,
        );
        await expect(upsertProviderAccountUsageRecord({
            accountId: account.id,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            payloadMode: "sealed_account_scoped_v1",
            status: "ok",
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
        })).rejects.toBeInstanceOf(
            ProviderAccountUsagePayloadInvariantError,
        );
    });

    it("rejects a payload mode that disagrees with the account mode", async () => {
        const account = await db.account.create({
            data: {
                publicKey: "e2ee-provider-usage",
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() });

        await expect(writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            payloadMode: "plain_json_v1",
            snapshot,
            status: "ok",
            fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs,
        })).rejects.toBeInstanceOf(
            ProviderAccountUsagePayloadInvariantError,
        );
        await expect(db.providerAccountUsageRecord.count({
            where: { accountId: account.id },
        })).resolves.toBe(0);
    });

    it.each(['plain', 'e2ee'] as const)('coalesces subscription freshness at the same quota clock in %s history', async encryptionMode => {
        const account = await db.account.create({
            data: encryptionMode === 'e2ee' ? { ...createSignedAccountContentBinding(), encryptionMode }
                : { publicKey: null, encryptionMode },
        });
        const first = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const key = { accountId: account.id, recordId: first.recordId };
        const subscription = { status: 'subscribed' as const, renewal: 'on' as 'on' | 'off',
            observedAtMs: first.fetchedAtMs, staleAfterMs: 60_000 };
        const write = async (value: typeof subscription, ciphertext: string) => {
            const snapshot = { ...first, subscription: value };
            const materialFingerprint = createHash('sha256')
                .update(serializeProviderAccountUsageHistoryMaterialV1(snapshot)).digest('hex');
            return writeProviderAccountUsageRecordWithPolicy({
                ...key, recordKey: first.recordKey, status: 'ok', fetchedAt: first.fetchedAtMs, staleAfterMs: first.staleAfterMs,
                materialFingerprint, ...(encryptionMode === 'plain' ? { payloadMode: 'plain_json_v1', snapshot } : {
                    payloadMode: 'sealed_account_scoped_v1',
                    sealedPayload: { format: 'account_scoped_v1', ciphertext: 'quota',
                        subscription: { observedAtMs: value.observedAtMs, ciphertext } },
                }),
            });
        };
        const history = () => readProviderAccountUsageHistory({ ...key,
            history: { range: { startAtMs: first.fetchedAtMs, endAtMs: first.fetchedAtMs + 1 }, pageSize: 10 } });
        await expect(write(subscription, 'first-seal')).resolves.toBe('written');
        const witness = (await history()).entries[0]!;
        const refreshed = { ...subscription, observedAtMs: subscription.observedAtMs + 1000 };
        let historyPayloadReads = 0;
        const stop = observeSqliteRequests({ before(request) {
            if (request.model === 'ProviderAccountUsageHistory' && request.action === 'findFirst' && selectsField(request, 'payload')) {
                historyPayloadReads++;
            }
        } });
        try {
            await expect(write(refreshed, 'new-seal-same-material')).resolves.toBe('written');
        } finally {
            stop();
        }
        expect(historyPayloadReads).toBe(0);
        const current = await readProviderAccountUsageRecord(key);
        expect((current?.snapshot?.subscription ?? current?.sealedPayload?.subscription)?.observedAtMs)
            .toBe(refreshed.observedAtMs);
        expect((await history()).entries.map(entry => entry.id)).toEqual([witness.id]);

        // History IDs are opaque and can sort before their predecessors at the same clock.
        await db.providerAccountUsageHistory.update({ where: { id: witness.id }, data: { id: 'zzzz-first' } });
        const changed = { ...refreshed, renewal: 'off' as const, observedAtMs: refreshed.observedAtMs + 500 };
        await expect(write(changed, 'changed-subscription-seal')).resolves.toBe('written');
        const changedHistory = await history();
        expect(changedHistory.entries).toHaveLength(2);
        const resealed = { ...changed, observedAtMs: changed.observedAtMs + 500 };
        await expect(write(resealed, 'resealed-changed-subscription')).resolves.toBe('written');
        const afterReseal = await readProviderAccountUsageRecord(key);
        expect((afterReseal?.snapshot?.subscription ?? afterReseal?.sealedPayload?.subscription)?.observedAtMs)
            .toBe(resealed.observedAtMs);
        expect((await history()).entries.map(entry => entry.id)).toEqual(changedHistory.entries.map(entry => entry.id));
        await db.providerAccountUsageHistory.deleteMany({ where: key });
        const restored = { ...resealed, observedAtMs: resealed.observedAtMs + 500 };
        await expect(write(restored, 'restored-subscription')).resolves.toBe('written');
        expect((await history()).entries).toHaveLength(1);
    });

    it('publishes changed sealed subscription material at the same quota clock for an inclusive reread', async () => {
        const account = await db.account.create({
            data: { ...createSignedAccountContentBinding(), encryptionMode: 'e2ee' }, select: { id: true },
        });
        const snapshot = createUsageSnapshot({ fetchedAt: Date.now() - 3000 });
        const key = { accountId: account.id, recordId: snapshot.recordId };
        const write = {
            ...key, recordKey: snapshot.recordKey, payloadMode: 'sealed_account_scoped_v1' as const, status: 'ok' as const,
            fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, materialFingerprint: 'unchanged-quota',
        };
        const quota = { format: 'account_scoped_v1' as const, ciphertext: 'quota' };
        await writeProviderAccountUsageRecordWithPolicy({ ...write, sealedPayload: { ...quota,
            subscription: { observedAtMs: write.fetchedAt - 1000, ciphertext: 'old-subscription' } } });
        const changeKey = { accountId: account.id, kind: 'account', entityId: 'provider-account-usage' };
        const before = await db.accountChange.findFirstOrThrow({ where: changeKey });
        const first = await db.providerAccountUsageHistory.findFirstOrThrow({ where: key });
        // The new generated ID sorts before the cursor's opaque ID at this clock.
        const held = await db.providerAccountUsageHistory.update({ where: { id: first.id }, data: { id: 'zzzz-held' } });
        const subscription = { observedAtMs: write.fetchedAt, ciphertext: 'new-subscription' };
        await expect(writeProviderAccountUsageRecordWithPolicy({ ...write, materialFingerprint: 'changed-subscription',
            sealedPayload: { ...quota, subscription } }))
            .resolves.toBe('written');
        const change = await db.accountChange.findFirstOrThrow({ where: changeKey });
        expect(change.cursor).toBeGreaterThan(before.cursor);
        expect(change.hint).toMatchObject({ providerAccountUsageHistoryChange: { fromAtMs: write.fetchedAt } });
        const history = await readProviderAccountUsageHistory({ ...key,
            history: { range: { startAtMs: write.fetchedAt, endAtMs: write.fetchedAt + 1 }, pageSize: 10 } });
        expect(history.entries.map(entry => entry.record.sealedPayload?.subscription?.ciphertext))
            .toEqual(['new-subscription', 'old-subscription']);
        expect(history.entries[1]?.id).toBe(held.id);
    });

    it("preserves a sealed predecessor subscription when a newer quota write omits it", async () => {
        const account = await db.account.create({
            data: {
                ...createSignedAccountContentBinding(),
                encryptionMode: "e2ee",
            },
            select: { id: true },
        });
        const recordKey = createProviderAccountUsageRecordKey();
        const recordId = buildProviderAccountUsageRecordId(recordKey);
        const fetchedAt = Date.now() - 2_000;
        const subscription = { observedAtMs: fetchedAt - 1_000, ciphertext: "predecessor-subscription" };
        await writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId, recordKey,
            payloadMode: "sealed_account_scoped_v1", status: "ok",
            fetchedAt, staleAfterMs: 60_000,
            materialFingerprint: 'same-material',
            sealedPayload: { format: "account_scoped_v1", ciphertext: "old-quota", subscription },
        });

        await expect(writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId, recordKey,
            payloadMode: "sealed_account_scoped_v1", status: "ok",
            fetchedAt: fetchedAt + 1_000, staleAfterMs: 60_000,
            materialFingerprint: 'same-material',
            sealedPayload: { format: "account_scoped_v1", ciphertext: "new-quota" },
        })).resolves.toBe("written");
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId }))
            .resolves.toMatchObject({
                fetchedAt: fetchedAt + 1_000,
                sealedPayload: { ciphertext: "new-quota", subscription },
            });
        const history = { range: { startAtMs: fetchedAt, endAtMs: fetchedAt + 3000 }, pageSize: 10 };
        const knownMaterial = await readProviderAccountUsageHistory({ accountId: account.id, recordId, history });
        expect(knownMaterial.entries.map(entry => [entry.observedAtMs, entry.record.sealedPayload?.ciphertext]))
            .toEqual([[fetchedAt, 'old-quota'], [fetchedAt + 1000, 'new-quota']]);
        await writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId, recordKey,
            payloadMode: 'sealed_account_scoped_v1', status: 'ok',
            fetchedAt: fetchedAt + 1500, staleAfterMs: 60_000,
            sealedPayload: { format: 'account_scoped_v1', ciphertext: 'unknown-material-quota' },
        });
        await writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId, recordKey,
            payloadMode: 'sealed_account_scoped_v1', status: 'ok',
            fetchedAt: fetchedAt + 1750, staleAfterMs: 60_000,
            sealedPayload: { format: 'account_scoped_v1', ciphertext: 'unknown-material-quota' },
        });
        const unknownMaterial = await readProviderAccountUsageHistory({ accountId: account.id, recordId, history });
        expect(unknownMaterial.entries.map(entry => entry.observedAtMs)).toEqual(
            [fetchedAt, fetchedAt + 1000, fetchedAt + 1500, fetchedAt + 1750]);
    });

    it("preserves a plain subscription when a newer quota write omits it", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const fetchedAt = Date.now() - 2_000;
        const subscription = {
            status: "subscribed" as const,
            renewal: "off" as const,
            observedAtMs: fetchedAt - 1_000,
            staleAfterMs: 60_000,
        };
        const previous = { ...createUsageSnapshot({ fetchedAt, planLabel: "old-quota" }), subscription };
        await writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id,
            recordId: previous.recordId,
            recordKey: previous.recordKey,
            payloadMode: "plain_json_v1",
            status: "ok",
            fetchedAt,
            staleAfterMs: previous.staleAfterMs,
            snapshot: previous,
        });
        const incoming = createUsageSnapshot({ fetchedAt: fetchedAt + 1_000, planLabel: "new-quota" });
        await expect(writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id,
            recordId: incoming.recordId,
            recordKey: incoming.recordKey,
            payloadMode: "plain_json_v1",
            status: "ok",
            fetchedAt: incoming.fetchedAtMs,
            staleAfterMs: incoming.staleAfterMs,
            snapshot: incoming,
        })).resolves.toBe("written");
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: incoming.recordId }))
            .resolves.toMatchObject({
                fetchedAt: incoming.fetchedAtMs,
                snapshot: { planLabel: "new-quota", subscription },
            });
    });

    it("preserves refresh state and fences stale guarded updates", async () => {
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const fetchedAt = Date.now() - 30_000;
        const snapshot = createUsageSnapshot({
            fetchedAt,
            planLabel: "guarded-current",
        });
        await writeProviderAccountUsageRecord({
            accountId: account.id,
            recordId: snapshot.recordId,
            recordKey: snapshot.recordKey,
            payloadMode: "plain_json_v1",
            snapshot,
            status: "ok",
            fetchedAt,
            staleAfterMs: snapshot.staleAfterMs,
            metadata: { materialFingerprint: "same-material" },
        });
        await expect(requestProviderAccountUsageRefresh({
            accountId: account.id,
            recordId: snapshot.recordId,
        })).resolves.toBe("written");
        const refreshed = await readProviderAccountUsageRecord({
            accountId: account.id,
            recordId: snapshot.recordId,
        });
        expect(refreshed?.refreshRequestedAt).toEqual(expect.any(Number));

        const replacement = createUsageSnapshot({
            fetchedAt: fetchedAt + 10_000,
            recordKey: snapshot.recordKey,
            planLabel: "guarded-current-newer",
        });
        await expect(inTx(tx => persistProviderAccountUsageObservation({
            accountId: account.id,
            recordId: replacement.recordId,
            recordKey: replacement.recordKey,
            payloadMode: "plain_json_v1",
            snapshot: replacement,
            status: "ok",
            fetchedAt: replacement.fetchedAtMs,
            staleAfterMs: replacement.staleAfterMs,
        }, {
            fetchedAt: fetchedAt - 1,
        }, tx))).resolves.toBeNull();
        await expect(readProviderAccountUsageRecord({
            accountId: account.id,
            recordId: snapshot.recordId,
        })).resolves.toMatchObject({
            snapshot: expect.objectContaining({
                planLabel: "guarded-current",
            }),
            refreshRequestedAt: refreshed?.refreshRequestedAt,
        });
    });

    it("does not let a clockless reading delayed after acquisition replace a newer real observation or tie", async () => {
        const account = await db.account.create({ data: { publicKey: null, encryptionMode: "plain" }, select: { id: true } });
        const now = Date.now();
        const acquiredAtMs = now - 20_000;
        const newerAtMs = now - 10_000;
        const clockless = createUsageSnapshot({ fetchedAt: 0 });
        const old = normalizeAcquiredProviderAccountUsageSnapshot(clockless, { kind: 'acquired', acquiredAtMs });
        const newer = { ...old, observedAtMs: newerAtMs, fetchedAtMs: newerAtMs, planLabel: "newer" };
        const write = (snapshot: typeof clockless) => writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id, recordId: snapshot.recordId, recordKey: snapshot.recordKey,
            payloadMode: "plain_json_v1", status: "ok", fetchedAt: snapshot.fetchedAtMs,
            staleAfterMs: snapshot.staleAfterMs, snapshot,
        });
        await expect(write(newer)).resolves.toBe("written");
        await expect(write(old)).resolves.toBe("stale");
        await expect(write({ ...old, observedAtMs: newerAtMs, fetchedAtMs: newerAtMs })).resolves.toBe("stale");
        expect((await readProviderAccountUsageRecord({ accountId: account.id, recordId: old.recordId }))?.snapshot)
            .toMatchObject({ observedAtMs: newerAtMs, planLabel: "newer" });
        const history = await readProviderAccountUsageHistory({ accountId: account.id, recordId: old.recordId,
            history: { range: { startAtMs: acquiredAtMs, endAtMs: now }, pageSize: 10 } });
        expect(history.entries.map(entry => entry.observedAtMs)).toEqual([newerAtMs]);
    });

    it("rejects future-dated writes and lets a current observation replace a previously persisted future clock", async () => {
        const nowMs = Date.now();
        const account = await db.account.create({
            data: { publicKey: null, encryptionMode: "plain" },
            select: { id: true },
        });
        const recordKey = createProviderAccountUsageRecordKey();
        const future = createUsageSnapshot({ fetchedAt: nowMs + 600_000, recordKey, planLabel: "poisoned" });
        const current = createUsageSnapshot({ fetchedAt: nowMs, recordKey, planLabel: "recovered" });

        await writeProviderAccountUsageRecord({
            accountId: account.id,
            recordId: future.recordId,
            recordKey,
            payloadMode: "plain_json_v1",
            snapshot: future,
            status: "ok",
            fetchedAt: future.fetchedAtMs,
            staleAfterMs: future.staleAfterMs,
        });

        await expect(writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id,
            recordId: current.recordId,
            recordKey,
            payloadMode: "plain_json_v1",
            snapshot: current,
            status: "ok",
            fetchedAt: current.fetchedAtMs,
            staleAfterMs: current.staleAfterMs,
        })).resolves.toBe("written");
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: current.recordId }))
            .resolves.toEqual(expect.objectContaining({
                fetchedAt: nowMs,
                snapshot: expect.objectContaining({ planLabel: "recovered" }),
            }));

        const futureOnlyKey = createProviderAccountUsageRecordKey({ accountSubjectId: "acct_future_only" });
        const futureOnly = createUsageSnapshot({ fetchedAt: nowMs + 600_000, recordKey: futureOnlyKey, planLabel: "future-only" });
        await expect(writeProviderAccountUsageRecordWithPolicy({
            accountId: account.id,
            recordId: futureOnly.recordId,
            recordKey: futureOnlyKey,
            payloadMode: "plain_json_v1",
            snapshot: futureOnly,
            status: "ok",
            fetchedAt: futureOnly.fetchedAtMs,
            staleAfterMs: futureOnly.staleAfterMs,
        })).rejects.toThrow(ProviderAccountUsagePayloadInvariantError);
        await expect(readProviderAccountUsageRecord({ accountId: account.id, recordId: futureOnly.recordId }))
            .resolves.toBeNull();
    });
});
