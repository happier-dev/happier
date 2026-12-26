// Server performance maintainers run this file with HAPPIER_MEASURE_USAGE_WAL=1 using the disposable PostgreSQL DB contract runner.
import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { inTx } from '@/storage/inTx';
import { createProviderAccountUsageRecordKey, createUsageSnapshot } from '../providerAccountUsageTestkit';
import { writeProviderAccountUsageRecordWithPolicy } from './routeWritePolicy';
import { readProviderAccountUsagePageProjection, writeProviderAccountUsagePageProjection } from './pageProjectionStorage';
import { clearProviderAccountUsagePageProjection, readProviderAccountUsageHistory } from './recordStorage';
import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { signAccountContentKeyBindingV1 } from '@happier-dev/protocol/crypto/accountContentKeyBindingV1';
import { sealProviderAccountUsageSnapshot } from '@happier-dev/protocol/connect/accountUsage';
import { buildProviderAccountUsagePageProjectionV1, PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING } from '@happier-dev/protocol/connect/providerAccountUsagePageProjection';
import { openProviderAccountUsagePageProjectionV1, sealProviderAccountUsagePageProjectionV1 } from '@happier-dev/protocol/connect/providerAccountUsagePageProjectionCrypto';
import nacl from 'tweetnacl';

beforeAll(() => {
    if (process.env.HAPPIER_MEASURE_USAGE_WAL !== '1') return;
    if (process.env.HAPPIER_DB_PROVIDER !== 'postgres'
        || !process.env.HAPPIER_DB_CONTRACT_CONTAINER_ID
        || !process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
        || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
        throw new Error('Requires the disposable PostgreSQL Docker DB-contract harness');
    }
    initDbPostgres();
});
afterAll(shutdownDbClient);

type Counters = Record<'headUpdates' | 'toastInserts' | 'toastDeletes' | 'toastBytes' | 'walBytes', number>;
async function sample(tx: Pick<typeof db, '$queryRaw'>, startLsn?: string) {
    const [row] = await tx.$queryRaw<Array<Counters & { lsn: string }>>`
        SELECT pg_current_wal_insert_lsn()::text AS lsn,
            pg_wal_lsn_diff(pg_current_wal_insert_lsn(), COALESCE(${startLsn ?? null}::pg_lsn, pg_current_wal_insert_lsn()))::float8 AS "walBytes",
            pg_stat_get_tuples_updated(oid)::float8 AS "headUpdates",
            pg_stat_get_tuples_inserted(reltoastrelid)::float8 AS "toastInserts",
            pg_stat_get_tuples_deleted(reltoastrelid)::float8 AS "toastDeletes",
            pg_total_relation_size(reltoastrelid)::float8 AS "toastBytes"
        FROM pg_class WHERE oid = '"ProviderAccountUsageRecord"'::regclass
    `;
    return row!;
}

it.skipIf(process.env.HAPPIER_MEASURE_USAGE_WAL !== '1').each(['control', 'published', 'migrated', 'compacted'] as const)('isolates provider-head projection in the %s arm', async (arm) => {
    const accountId = randomUUID();
    const signing = nacl.sign.keyPair();
    const contentPublicKey = new Uint8Array(nacl.box.keyPair().publicKey);
    await db.account.create({ data: { id: accountId, encryptionMode: 'e2ee', publicKey: Buffer.from(signing.publicKey).toString('hex'),
        contentPublicKey, contentPublicKeySig: signAccountContentKeyBindingV1({ accountSigningSecretKey: signing.secretKey, contentPublicKey }) } });
    const material = { type: 'legacy' as const, secret: randomBytes(32) };
    const writePolicy = admitAccountWritePolicy({ mode: 'e2ee', accountScopedWriteV2At: null });
    const at = Date.UTC(2026, 11, 9);
    const prefixCount = arm === 'compacted' ? 2 : 512;
    const backfillCount = 512;
    const range = { startAtMs: at, endAtMs: at + 86_400_000 };
    {
        const withProjection = arm !== 'control';
        const recordKey = createProviderAccountUsageRecordKey({ accountSubjectId: `quota-prefix-${arm}` });
        const initial = createUsageSnapshot({ fetchedAt: at, recordKey });
        const key = { accountId, recordId: initial.recordId };
        const buildSnapshot = (clock: number, version: number) => ({
            ...initial, observedAtMs: at + clock, fetchedAtMs: at + clock,
            meters: initial.meters.map(meter => ({ ...meter, used: version % 101, remaining: 100 - version % 101,
                usedPct: version % 101, remainingPct: 100 - version % 101, utilizationPct: version % 101 })),
        });
        const write = (clock: number, version: number) => inTx(async client => {
            const snapshot = buildSnapshot(clock, version);
            const status = await writeProviderAccountUsageRecordWithPolicy({
                ...key, recordKey, payloadMode: 'sealed_account_scoped_v1', status: 'ok',
                sealedPayload: sealProviderAccountUsageSnapshot({ writePolicy, snapshot, material, randomBytes }),
                fetchedAt: snapshot.fetchedAtMs, staleAfterMs: snapshot.staleAfterMs, materialFingerprint: String(version), client,
            });
            await client.$queryRaw`SELECT 1 FROM pg_stat_force_next_flush()`;
            return status;
        }, { isolationLevel: 'ReadCommitted' });
        for (let i = 0; i < prefixCount; i++) expect(await write(i, i)).toBe('written');

        const history = await readProviderAccountUsageHistory({ ...key, history: { range, pageSize: prefixCount } });
        expect(history.entries).toHaveLength(prefixCount);
        const entries = history.entries.map((entry, i) => ({ id: entry.id, observedAtMs: entry.observedAtMs, snapshot: buildSnapshot(i, i) }));
        const frontier = { id: entries.at(-1)!.id, observedAtMs: entries.at(-1)!.observedAtMs };
        const demand = { range, resolution: 'accepted_observations' as const };
        const projection = buildProviderAccountUsagePageProjectionV1({ recordId: key.recordId, range, history: { entries, nextCursor: null } });
        const content = sealProviderAccountUsagePageProjectionV1({ accountMode: 'e2ee', material, writePolicy, projection, randomBytes });
        const value = { recordId: key.recordId, encoding: PROVIDER_ACCOUNT_USAGE_PAGE_ENCODING, demand, frontier,
            observationCount: entries.length, content };
        if (arm === 'migrated' || arm === 'compacted') {
            const record = await db.providerAccountUsageRecord.findUniqueOrThrow({ where: { accountId_recordId: key }, select: { metadata: true } });
            expect(record.metadata).toMatchObject({ materialFingerprint: String(prefixCount - 1) });
            await inTx(async tx => {
                await tx.$executeRaw`UPDATE "ProviderAccountUsageRecord" SET "metadata" = jsonb_set("metadata", '{pageProjection}', ${JSON.stringify(value)}::jsonb)
                    WHERE "accountId" = ${accountId} AND "recordId" = ${key.recordId}`;
                expect(await readProviderAccountUsagePageProjection({ ...key, projection: demand }, tx)).toEqual({ projection: value, complete: true });
                await tx.$executeRaw`UPDATE "ProviderAccountUsageRecord" SET "pageProjection" = ${JSON.stringify(value)}::jsonb
                    WHERE "accountId" = ${accountId} AND "recordId" = ${key.recordId}`;
                await tx.$queryRaw`SELECT 1 FROM pg_stat_force_next_flush()`;
            }, { isolationLevel: 'ReadCommitted' });
            if (arm === 'compacted') {
                await clearProviderAccountUsagePageProjection(key, db);
                expect(await readProviderAccountUsagePageProjection({ ...key, projection: demand }, db)).toEqual({ projection: null, complete: false });
                const [row] = await db.$queryRaw<Array<{ dedicated: unknown; legacy: unknown }>>`
                    SELECT "pageProjection" AS dedicated, "metadata" -> 'pageProjection' AS legacy
                    FROM "ProviderAccountUsageRecord" WHERE "accountId" = ${accountId} AND "recordId" = ${key.recordId}`;
                expect(row).toEqual({ dedicated: null, legacy: null });
                return;
            }
        } else if (withProjection) {
            const published = await inTx(async client => {
                const result = await writeProviderAccountUsagePageProjection({ accountId, value }, client);
                await client.$queryRaw`SELECT 1 FROM pg_stat_force_next_flush()`;
                return result;
            });
            expect(published).toEqual(value);
            expect(await readProviderAccountUsagePageProjection({ ...key, projection: demand }, db)).toEqual({ projection: value, complete: true });
        }
        const retainedBytes = withProjection ? Buffer.byteLength(JSON.stringify(value)) : 0;
        const measure = async (label: string, count: number, operation: () => Promise<void>) => {
            const before = await sample(db);
            await operation();
            const after = await sample(db, before.lsn);
            const delta = {
                headUpdates: after.headUpdates - before.headUpdates, toastInserts: after.toastInserts - before.toastInserts,
                toastDeletes: after.toastDeletes - before.toastDeletes, toastBytes: after.toastBytes - before.toastBytes,
                walBytes: after.walBytes,
            };
            expect(delta.headUpdates).toBe(count);
            console.log('[usage-provider-head]', JSON.stringify({ arm, label, retainedBytes, ...delta }));
            if (label === 'changed-backfill') {
                expect(delta.toastInserts, 'published projection TOAST inserts').toBe(0);
                expect(delta.toastDeletes, 'published projection TOAST deletes').toBe(0);
            }
        };
        await measure('unchanged', 0, async () => { expect(await write(prefixCount - 1, prefixCount - 1)).toBe('noop'); });
        await measure('freshness-only', 1, async () => { expect(await write(prefixCount, prefixCount - 1)).toBe('written'); });
        if (arm === 'migrated') {
            const row = await db.providerAccountUsageRecord.findUniqueOrThrow({ where: { accountId_recordId: key }, select: { metadata: true } });
            expect(row.metadata).not.toHaveProperty('pageProjection');
            expect(await readProviderAccountUsagePageProjection({ ...key, projection: demand }, db)).toEqual({ projection: value, complete: false });
        }
        await measure('changed-append', 1, async () => { expect(await write(prefixCount + 1, prefixCount + 1)).toBe('written'); });
        await measure('changed-backfill', backfillCount, async () => {
            for (let i = prefixCount + 2; i < prefixCount + 2 + backfillCount; i++) expect(await write(i, i)).toBe('written');
        });
        expect(await db.providerAccountUsageHistory.count({ where: key })).toBe(prefixCount + 2 + backfillCount);
        const read = await readProviderAccountUsagePageProjection({ ...key, projection: demand }, db);
        if (withProjection) {
            expect(read).toEqual({ projection: value, complete: false });
            expect(openProviderAccountUsagePageProjectionV1({ recordId: key.recordId, accountMode: 'e2ee', material, content: value.content })).toEqual(projection);
        } else {
            expect(read).toEqual({ projection: null, complete: false });
        }
    }
});
