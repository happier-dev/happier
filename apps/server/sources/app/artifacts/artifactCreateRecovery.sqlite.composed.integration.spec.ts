import { createHash, randomUUID } from 'node:crypto';
import { readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { TransactionDeadlineExceededError } from '@/storage/inTx';
import { resolveLocalPrivateFilesDir } from '@/storage/privateFiles/privateFilesLocal';

const fault = vi.hoisted(() => ({ once: null as unknown, persistent: null as unknown, reads: 0, failBlobCensus: false,
    /** The transaction that creates this Artifact fails right before its commit, or its answer is lost right after it. */
    lost: null as null | Readonly<{ artifactId: string; when: 'before commit' | 'after commit' }> }));
vi.mock('@/storage/db', async importOriginal => {
    const actual = await importOriginal<typeof import('@/storage/db')>();
    return { ...actual, db: new Proxy(actual.db, {
        get(target, key) {
            const value: unknown = Reflect.get(target, key);
            if (key !== '$transaction' || typeof value !== 'function') return value;
            return (...args: unknown[]) => {
                const error = fault.once ?? fault.persistent;
                fault.once = null;
                if (error) return Promise.reject(error);
                const [work, options] = args;
                const lost = fault.lost;
                if (lost && typeof work === 'function') {
                    const where = { id: lost.artifactId };
                    return (async () => {
                        const result: unknown = await Reflect.apply(value, target, [async (tx: typeof target) => {
                            const answer: unknown = await work(tx);
                            if (lost.when === 'before commit' && await tx.artifact.findUnique({ where })) throw new Error('Connection lost');
                            return answer;
                        }, options]);
                        if (lost.when === 'after commit' && await target.artifact.findUnique({ where })) {
                            fault.lost = null;
                            throw new Error('Connection lost');
                        }
                        return result;
                    })();
                }
                if (!fault.failBlobCensus || typeof work !== 'function') return Reflect.apply(value, target, args);
                return Reflect.apply(value, target, [(tx: object) => work(new Proxy(tx, {
                    get(inner, property) {
                        const delegate = Reflect.get(inner, property);
                        if (property !== 'artifactBlob') return delegate;
                        return new Proxy(delegate, {
                            get(blob, operation) {
                                if (operation === 'findMany') return async () => { throw new Error('Blob census failed'); };
                                return Reflect.get(blob, operation);
                            },
                        });
                    },
                })), options]);
            };
        },
    }) };
});
vi.mock('@/storage/prisma', async importOriginal => {
    const actual = await importOriginal<typeof import('@/storage/prisma')>();
    return { ...actual, withSqliteReadSnapshot: (...args: Parameters<typeof actual.withSqliteReadSnapshot>) => {
        fault.reads++;
        return actual.withSqliteReadSnapshot(...args);
    } };
});

describe('Artifact creation storage recovery through real HTTP wiring', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-artifact-create-recovery-', initEncrypt: true, initFiles: true,
            env: { HAPPIER_DB_TX_MAX_RETRIES: '1', HAPPIER_DB_TX_RETRY_BASE_DELAY_MS: '0', HAPPIER_DB_TX_RETRY_MAX_DELAY_MS: '0' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });
    afterEach(() => { fault.once = null; fault.persistent = null; fault.reads = 0; fault.failBlobCensus = false; fault.lost = null; });

    function payload(id: string) {
        return { id, header: encodePlainArtifactStoredContent({ title: 'Approval' }),
            body: encodePlainArtifactStoredContent({ body: 'Approve gateway creation' }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER };
    }

    it('preserves storage deadlines as typed 503 for create and update without changing durable content', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const existingId = randomUUID();
        const newId = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: payload(existingId) })).statusCode).toBe(200);
            fault.persistent = new TransactionDeadlineExceededError(null, 'artifact-timeout');
            for (const request of [
                { url: '/v1/artifacts', payload: payload(newId) },
                { url: `/v1/artifacts/${existingId}`, payload: { body: encodePlainArtifactStoredContent({ body: 'changed' }), expectedBodyVersion: 1 } },
            ]) {
                const response = await app.inject({ method: 'POST', headers, ...request });
                expect(response.statusCode, response.body).toBe(503);
                expect(response.json()).toEqual({ error: 'database_transaction_timeout', statusCode: 503 });
            }
            expect(await db.artifact.count({ where: { id: newId } })).toBe(0);
            expect(await db.artifact.findUniqueOrThrow({ where: { id: existingId } })).toMatchObject({ bodyVersion: 1 });
        });
    });

    it('recovers a rolled-back create within the canonical transaction budget, without duplicate durable content', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            // Genuine DB/driver boundary: the first attempt is rejected before
            // commit; every subsequent attempt uses the real migrated database.
            fault.once = Object.assign(new Error('private SQL conflict'), { code: 'P2034' });
            const request = { method: 'POST' as const, url: '/v1/artifacts', headers: { 'x-test-user-id': owner.id }, payload: payload(id) };
            const response = await app.inject(request);
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ id, headerVersion: 1, bodyVersion: 1 });
            expect((await app.inject(request)).statusCode).toBe(200);
            expect(await db.artifact.count({ where: { id } })).toBe(1);
            expect(await db.artifact.findUniqueOrThrow({ where: { id } })).toMatchObject({ headerVersion: 1, bodyVersion: 1 });
        });
    });

    it.each([
        { nativeCode: 'P2034', expectedCode: 'database_transaction_conflict_exhausted' },
        { nativeCode: 'P2024', expectedCode: 'database_connection_unavailable' },
    ])('preserves $nativeCode exhaustion as typed 503 and writes nothing', async ({ nativeCode, expectedCode }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            fault.persistent = Object.assign(new Error('private SQL contents'), { code: nativeCode });
            const response = await app.inject({ method: 'POST', url: '/v1/artifacts', headers: { 'x-test-user-id': owner.id }, payload: payload(id) });
            expect(response.statusCode, response.body).toBe(503);
            expect(response.json()).toEqual({ error: expectedCode, statusCode: 503 });
            expect(response.body).not.toContain('private');
            expect(await db.artifact.findUnique({ where: { id } })).toBeNull();
        });
    });

    it.each([
        { when: 'after commit' as const, saved: true },
        { when: 'before commit' as const, saved: false },
    ])('keeps exactly the file of a saved Artifact when the connection is lost $when', async ({ when, saved }) => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        const blobId = randomUUID();
        const bytes = Buffer.from('the only copy');
        const v = bytes.toString('base64');
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            fault.lost = { artifactId: id, when };
            const { header, dataEncryptionKey } = payload(id);
            const metadata = { kind: 'create', t: 'plain', artifactId: id, blobId, sizeBytes: bytes.length, header, dataEncryptionKey,
                body: encodePlainArtifactStoredContent({ body: { blobId, mime: 'application/octet-stream', sizeBytes: bytes.length,
                    sha256: createHash('sha256').update(bytes).digest('hex') } }) };
            const response = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                headers: { ...headers, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                payload: Buffer.concat([Buffer.from(JSON.stringify(metadata) + '\n'), bytes]) });
            expect(response.statusCode, response.body).toBe(500);
            fault.lost = null;
            const read = await app.inject({ url: `/v1/artifacts/${id}/blobs/${blobId}`, headers });
            expect(read.statusCode, read.body).toBe(saved ? 200 : 404);
            if (saved) expect(read.json()).toMatchObject({ blobId, content: { t: 'plain', v } });
            expect(await readdir(join(resolveLocalPrivateFilesDir(), 'artifacts', id, blobId))).toHaveLength(saved ? 1 : 0);
            expect(await db.uploadedFile.count({ where: { accountId: owner.id } })).toBe(0);
        });
    });

    it('updates a blob-free Artifact without opening read snapshots', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: payload(id) })).statusCode).toBe(200);
            fault.reads = 0;
            const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers,
                payload: { body: encodePlainArtifactStoredContent({ body: 'changed' }), expectedBodyVersion: 1 } });
            expect(response.statusCode, response.body).toBe(200);
            expect(response.json()).toMatchObject({ success: true, bodyVersion: 2 });
            expect(fault.reads).toBe(0);
        });
    });

    it('rolls back the write if the transaction cannot capture orphan custody', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: payload(id) })).statusCode).toBe(200);
            const request = { method: 'POST' as const, url: `/v1/artifacts/${id}`, headers,
                payload: { body: encodePlainArtifactStoredContent({ body: 'changed' }), expectedBodyVersion: 1 } };
            fault.failBlobCensus = true;
            expect((await app.inject(request)).statusCode).toBe(500);
            expect(await db.artifact.findUniqueOrThrow({ where: { id } })).toMatchObject({ bodyVersion: 1 });
            expect(await db.artifactRevision.count({ where: { artifactId: id } })).toBe(0);
            fault.failBlobCensus = false;
            expect((await app.inject(request)).json()).toMatchObject({ success: true, bodyVersion: 2 });
        });
    });

    it('retains typed rollback exhaustion on revision update without changing content', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        await withAuthenticatedTestApp(artifactsRoutes, async app => {
            const headers = { 'x-test-user-id': owner.id };
            expect((await app.inject({ method: 'POST', url: '/v1/artifacts', headers, payload: payload(id) })).statusCode).toBe(200);
            // The actual write's transaction acquisition fails at the driver boundary.
            fault.persistent = Object.assign(new Error('private SQL contents'), { code: 'P2034' });
            const response = await app.inject({ method: 'POST', url: `/v1/artifacts/${id}`, headers,
                payload: { body: encodePlainArtifactStoredContent({ body: 'changed' }), expectedBodyVersion: 1 } });
            expect(response.statusCode, response.body).toBe(503);
            expect(response.json()).toEqual({ error: 'database_transaction_conflict_exhausted', statusCode: 503 });
            expect(await db.artifact.findUniqueOrThrow({ where: { id } })).toMatchObject({ bodyVersion: 1 });
        });
    });

    it('carries the server refusal through the CLI store and acknowledges a create without another read snapshot', async () => {
        const owner = await db.account.create({ data: { encryptionMode: 'plain' } });
        const id = randomUUID();
        await withAuthenticatedTestApp(app => {
            app.addHook('onRequest', async (request: { headers: Record<string, unknown> }) => { request.headers['x-test-user-id'] = owner.id; });
            artifactsRoutes(app);
        }, async app => {
            // Cross-package source is loaded by the composed Vitest harness;
            // the Server production compiler must retain its own rootDir.
            const cliStorePath = '../../../../cli/src/api/artifacts/accountArtifactStore';
            const cliServerUrlPath = '../../../../cli/src/api/client/serverHttpBaseUrl';
            const { createAccountArtifactStore } = await import(cliStorePath);
            const { runWithServerHttpBaseUrl } = await import(cliServerUrlPath);
            const baseUrl = await app.listen({ host: '127.0.0.1', port: 0 });
            await runWithServerHttpBaseUrl(baseUrl, async () => {
                const store = createAccountArtifactStore({ credentials: { token: 'fixture', encryption: null }, getAccountEncryptionMode: async () => 'plain' });
                fault.persistent = Object.assign(new Error('private SQL contents'), { code: 'P2034' });
                const refusal: unknown = await store.create({ artifactId: id, header: {}, body: 'approval' }).catch((error: unknown) => error);
                expect(refusal).toMatchObject({ code: 'database_transaction_conflict_exhausted', response: { status: 503 } });
                expect(await db.artifact.count({ where: { id } })).toBe(0);
                fault.persistent = null;
                fault.reads = 0;
                const input = { artifactId: id, header: { title: 'Approval' }, body: 'approval', includeAcknowledgedContent: true };
                const created = await store.create(input);
                expect(created).toMatchObject({ artifactId: id, revision: { headerVersion: 1, bodyVersion: 1 },
                    acknowledged: { access: 'owner', publicAudience: 'none', header: { title: 'Approval' }, body: 'approval' } });
                // The follow-up writer is bound to its own create; every returned fact is the same.
                expect(await store.create(input)).toEqual({ ...created, acknowledgedUpdate: expect.any(Function) });
                expect(fault.reads).toBe(0);
                expect(await db.artifact.count({ where: { id } })).toBe(1);
            });
        });
    });
});
