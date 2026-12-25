import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';
import { changesRoutes } from '@/app/api/routes/changes/changesRoutes';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { db, initDbPostgres, shutdownDbClient } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { captureSqlTelemetry } from '@/utils/sqlTelemetry';

beforeEach(async () => {
    const testDatabase = process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL;
    if (!testDatabase || process.env.DATABASE_URL !== testDatabase) throw new Error('Use the disposable PostgreSQL harness');
    vi.stubEnv('HAPPIER_SQL_TELEMETRY', '1');
    vi.stubEnv('HAPPIER_SQL_TELEMETRY_FINGERPRINTS', '1');
    initDbPostgres();
    await db.$connect();
});

afterEach(async () => {
    await shutdownDbClient();
    vi.unstubAllEnvs();
});

async function encryptedHintArtifacts(kinds: readonly (string | null)[]) {
    const binding = createSignedAccountContentBinding();
    const owner = await db.account.create({ data: { ...binding, encryptionMode: 'e2ee' } });
    const ids: string[] = kinds.map(() => randomUUID());
    await db.artifact.createMany({ data: ids.map((id, index) => ({
        id, accountId: owner.id, kind: kinds[index], headerVersion: 1, bodyVersion: 1,
        // The server forwards E2EE content as opaque bytes; only the wrapped key has a parsed envelope.
        header: randomBytes(96), body: randomBytes(4096),
        dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({
            purpose: 'artifact', suite: 'legacy',
            dataKey: randomBytes(32), recipientPublicKey: binding.contentPublicKey, randomBytes,
        }),
    })) });
    return { owner, ids };
}

const headersFor = (id: string) => ({
    'x-test-user-id': id,
    'x-happier-account-stored-content-protocol': String(CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION),
});

it('measures the forty-artifact E2EE query-hints batch on PostgreSQL', async () => {
    const { owner, ids } = await encryptedHintArtifacts(Array<null>(40).fill(null));
    const items = ids.map(artifactId => ({ artifactId, expectedHeaderVersion: 1, kind: 'v1:other:markdown' }));
    await withAuthenticatedTestApp(artifactsRoutes, async app => {
        const post = (batch: typeof items) => captureSqlTelemetry(() => app.inject({
            method: 'POST', url: '/v1/artifacts/query-hints/batch', headers: headersFor(owner.id), payload: { items: batch },
        }));
        const empty = await post([]);
        const updated = await post(items);
        expect(empty.result.json()).toEqual({ items: [] });
        expect(updated.result.json()).toEqual({ items: items.map(({ artifactId }) => ({ artifactId, success: true })) });
        for (const [label, { summary }] of [['empty', empty], ['forty', updated]] as const) {
            if (!summary) throw new Error('Expected request SQL telemetry');
            console.info(label, { sql: summary.sqlCount, orm: summary.ormCount, transactions: summary.txCount,
                statements: summary.sqlFingerprints?.map(({ verb, table, count, callSite }) => ({ verb, table, count, callSite })) });
        }
        expect(updated.summary?.txCount).toBe(1);
        // includes BEGIN, COMMIT and the provider's transaction setup statements
        expect(updated.summary?.sqlCount).toBeLessThanOrEqual(12);
    });
    expect(await db.artifact.count({ where: { accountId: owner.id, kind: 'v1:other:markdown', headerVersion: 1 } })).toBe(40);
});

it('pages every classified Artifact change across a one-row cursor boundary', async () => {
    const { owner, ids } = await encryptedHintArtifacts(Array<string>(3).fill('v1:prompt:prompt_doc.v2'));
    const items = [...ids].sort().reverse().map(artifactId => ({ artifactId, expectedHeaderVersion: 1, kind: 'v1:prompt:prompt_bundle.v2' }));
    await withAuthenticatedTestApp(app => { artifactsRoutes(app); changesRoutes(app); }, async app => {
        const headers = headersFor(owner.id);
        const post = () => app.inject({ method: 'POST', url: '/v1/artifacts/query-hints/batch', headers, payload: { items } });
        const applied = await post();
        expect(applied.statusCode, applied.body).toBe(200);
        expect(applied.json()).toEqual({ items: items.map(({ artifactId }) => ({ artifactId, success: true })) });
        const replay = await post();
        expect(replay.json()).toEqual(applied.json());
        let after = owner.seq;
        const received: string[] = [];
        for (const cursor of [owner.seq + 1, owner.seq + 2, owner.seq + 3]) {
            const response = await app.inject({ url: `/v2/changes?after=${after}&limit=1`, headers });
            expect(response.statusCode, response.body).toBe(200);
            const page = response.json<{ nextCursor: number; changes: { kind: string; entityId: string; cursor: number }[] }>();
            expect(page.changes).toEqual([expect.objectContaining({ kind: 'artifact', cursor })]);
            expect(page.nextCursor).toBe(cursor);
            received.push(page.changes[0].entityId);
            after = page.nextCursor;
        }
        expect(received).toEqual([...ids].sort());
        expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).toEqual({ seq: after });
    });
});

it.each([1, 3])('publishes forty classified Artifacts with %i Account writes and replays without writes', async groups => {
    const beforeKinds = ['v1:prompt:prompt_doc.v2', 'v1:other:markdown', 'v1:other:plan'];
    const nextKind = 'v1:prompt:prompt_bundle.v2';
    const { owner, ids } = await encryptedHintArtifacts(Array.from({ length: 40 }, (_, index) => beforeKinds[index % groups]));
    const items = ids.map(artifactId => ({ artifactId, kind: nextKind, expectedHeaderVersion: 1 }));
    await db.$executeRawUnsafe('CREATE TABLE "ArtifactHintAccountWriteAudit" ("cursor" integer NOT NULL)');
    await db.$executeRawUnsafe(`CREATE FUNCTION audit_query_hint_account_write() RETURNS trigger LANGUAGE plpgsql AS $$
        BEGIN
            IF NEW."id" = '${owner.id}' THEN INSERT INTO "ArtifactHintAccountWriteAudit" VALUES (NEW."seq"); END IF;
            RETURN NEW;
        END $$`);
    await db.$executeRawUnsafe(`CREATE TRIGGER audit_query_hint_account_write AFTER UPDATE OF "seq" ON "Account"
        FOR EACH ROW EXECUTE FUNCTION audit_query_hint_account_write()`);
    try {
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const post = (batch = items) => captureSqlTelemetry(() => app.inject({
                method: 'POST', url: '/v1/artifacts/query-hints/batch', headers: headersFor(owner.id), payload: { items: batch },
            }));
            const empty = await post([]);
            const { result, summary } = await post();
            expect(result.json()).toEqual({ items: items.map(({ artifactId }) => ({ artifactId, success: true })) });
            expect(summary?.txCount).toBe(1);
            const accountWrites = () => db.$queryRaw<Array<{ cursor: number }>>`SELECT "cursor" FROM "ArtifactHintAccountWriteAudit" ORDER BY "cursor"`;
            expect(await accountWrites()).toHaveLength(groups);
            const rows = await db.accountChange.findMany({ where: { accountId: owner.id, kind: 'artifact' }, orderBy: { cursor: 'asc' } });
            expect(rows).toHaveLength(40);
            expect(new Set(rows.map(row => row.entityId))).toEqual(new Set(ids));
            for (const [index, row] of rows.entries()) {
                expect(row.cursor).toBe(owner.seq + index + 1);
                expect(row.hint).toMatchObject({ artifactKinds: expect.arrayContaining([beforeKinds[ids.indexOf(row.entityId) % groups], nextKind]) });
            }
            const replay = await post();
            expect(replay.result.json()).toEqual(result.json());
            expect(replay.summary?.sqlFingerprints).toBeDefined();
            expect(replay.summary?.sqlFingerprints?.filter(statement => ['UPDATE', 'INSERT', 'DELETE', 'REPLACE', 'WITH'].includes(statement.verb))).toEqual([]);
            expect(await accountWrites()).toHaveLength(groups);
            expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).toEqual({ seq: owner.seq + 40 });
            console.info('Forty classified Artifact hints', { groups, sql: (summary?.sqlCount ?? 0) - (empty.summary?.sqlCount ?? 0),
                transactions: summary?.txCount, accountWrites: groups });
        });
    } finally {
        await db.$executeRawUnsafe('DROP TRIGGER audit_query_hint_account_write ON "Account"');
        await db.$executeRawUnsafe('DROP FUNCTION audit_query_hint_account_write()');
        await db.$executeRawUnsafe('DROP TABLE "ArtifactHintAccountWriteAudit"');
    }
});

it('rolls back earlier publication when a middle Artifact hits a retryable database failure', async () => {
    const beforeKinds = ['v1:prompt:prompt_doc.v2', 'v1:other:markdown', 'v1:other:plan'];
    const { owner, ids } = await encryptedHintArtifacts(beforeKinds);
    const kind = 'v1:prompt:prompt_bundle.v2';
    const items = ids.map(artifactId => ({ artifactId, kind, expectedHeaderVersion: 1 }));
    vi.stubEnv('HAPPIER_DB_TX_MAX_RETRIES', '0');
    await withAuthenticatedTestApp(artifactsRoutes, async app => {
        const post = () => app.inject({ method: 'POST', url: '/v1/artifacts/query-hints/batch',
            headers: headersFor(owner.id), payload: { items } });
        await db.$executeRawUnsafe(`CREATE FUNCTION fail_query_hint_publication() RETURNS trigger LANGUAGE plpgsql AS $$
            BEGIN
                IF NEW."entityId" = '${ids[1]}' THEN RAISE EXCEPTION 'fixture write conflict' USING ERRCODE = '40001'; END IF;
                RETURN NEW;
            END $$`);
        await db.$executeRawUnsafe(`CREATE TRIGGER fail_query_hint_publication BEFORE INSERT ON "AccountChange"
            FOR EACH ROW EXECUTE FUNCTION fail_query_hint_publication()`);
        try {
            const failed = await post();
            expect(failed.statusCode, failed.body).toBe(503);
            expect(failed.json()).toEqual({ error: 'database_transaction_conflict_exhausted', statusCode: 503 });
            const rows = await db.artifact.findMany({ where: { id: { in: ids } }, select: { id: true, kind: true } });
            expect(new Map(rows.map(row => [row.id, row.kind]))).toEqual(new Map(ids.map((id, index) => [id, beforeKinds[index]])));
            expect(await db.accountChange.count({ where: { accountId: owner.id } })).toBe(0);
            expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).toEqual({ seq: owner.seq });
        } finally {
            await db.$executeRawUnsafe('DROP TRIGGER fail_query_hint_publication ON "AccountChange"');
            await db.$executeRawUnsafe('DROP FUNCTION fail_query_hint_publication()');
        }
        const retried = await post();
        expect(retried.json()).toEqual({ items: items.map(({ artifactId }) => ({ artifactId, success: true })) });
        expect(await db.artifact.count({ where: { id: { in: ids }, kind } })).toBe(3);
        expect(await db.account.findUniqueOrThrow({ where: { id: owner.id }, select: { seq: true } })).toEqual({ seq: owner.seq + 3 });
    });
});
