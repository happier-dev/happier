import { randomUUID } from 'node:crypto';
import tweetnacl from 'tweetnacl';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodePlainArtifactStoredContent, isPlainArtifactDataKeyMarker } from '@happier-dev/protocol/storage/artifactStoredContent';
import { AccountReleasedContentConversionRequestV1Schema } from '@happier-dev/protocol/account/encryptionMigrate';
import { SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1 } from '@happier-dev/protocol/server/http/requestBodyBoundsV1';
import { withAuthenticatedTestApp } from '../../../../../server/sources/app/api/testkit/sqliteFastify';
import type { Fastify as AccountApi } from '../../../../../server/sources/app/api/types';
import { registerAccountEncryptionMigrateRoutes } from '../../../../../server/sources/app/api/routes/account/registerAccountEncryptionMigrateRoutes';
import { registerAccountProfileRoute } from '../../../../../server/sources/app/api/routes/account/registerAccountProfileRoute';
import { artifactsRoutes } from '../../../../../server/sources/app/api/routes/artifacts/artifactsRoutes';
import { db } from '../../../../../server/sources/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '../../../../../server/sources/testkit/lightSqliteHarness';
import { createSignedAccountContentBinding } from '../../../../../server/sources/testkit/accountEncryption';
import { captureSqlTelemetry } from '../../../../../server/sources/utils/sqlTelemetry';
import { convertReleasedEncryptedContent } from './convertReleasedEncryptedContent';
import { Encryption } from '@/sync/encryption/encryption';
import { ArtifactEncryption } from '@/sync/encryption/artifactEncryption';

const bytes = (value: string) => new Uint8Array(Buffer.from(value, 'base64'));
const writtenAt = new Date('2026-05-04T03:02:01.000Z');

describe('content 0.2 encrypted in a Plain Account (App and Home, real SQLite)', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-released-content-', initEncrypt: true, initFiles: true,
            env: { HAPPIER_SQL_TELEMETRY: '1' } });
    }, 180_000);
    afterAll(async () => { await harness?.close(); });

    /** Rows as App 0.2.28 stored them: own data key in the legacy envelope, no kind column, raw To-do ciphertext. */
    async function releasedAccount(count: number) {
        const secret = tweetnacl.randomBytes(32);
        const encryption = await Encryption.create(secret);
        const account = await db.account.create({ data: { encryptionMode: 'plain', ...createSignedAccountContentBinding() } });
        const artifact = async (title: string) => {
            const dataKey = ArtifactEncryption.generateDataEncryptionKey();
            const content = new ArtifactEncryption(dataKey);
            return db.artifact.create({ data: { id: randomUUID(), accountId: account.id, headerVersion: 1, bodyVersion: 1, seq: 0,
                createdAt: writtenAt, updatedAt: writtenAt,
                header: bytes(await content.encryptHeader({ v: 1, kind: 'prompt_doc.v2', title })),
                body: bytes(await content.encryptBody({ body: `Body of ${title}` })),
                dataEncryptionKey: new Uint8Array(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })) } });
        };
        const artifacts = [];
        for (let index = 0; index < count; index += 1) artifacts.push(await artifact(`Prompt ${index}`));
        const ids = Array.from({ length: count }, () => randomUUID());
        for (const id of ids) await db.userKVStore.create({ data: { accountId: account.id, key: `todo.${id}`, version: 0,
            value: bytes(await encryption.encryptRaw({ id, title: `Task ${id}`, done: false, createdAt: 1, updatedAt: 1 })) } });
        await db.userKVStore.create({ data: { accountId: account.id, key: 'todo.index', version: 3,
            value: bytes(await encryption.encryptRaw({ undoneOrder: ids, completedOrder: [] })) } });
        return { account, artifacts, ids, credentials: { token: 'token', secret: Buffer.from(secret).toString('base64url') } };
    }

    async function withHome<T>(accountId: string, run: (home: Readonly<{
        request: (path: string, init?: RequestInit) => Promise<Response>; posts: string[];
        read: (path: string) => Promise<any>;
    }>) => Promise<T>): Promise<T> {
        const results: T[] = [];
        await withAuthenticatedTestApp(app => {
            const api = app as unknown as AccountApi;
            registerAccountEncryptionMigrateRoutes(api);
            registerAccountProfileRoute(api);
            artifactsRoutes(api);
        }, async app => {
            const posts: string[] = [];
            const request = async (path: string, init?: RequestInit) => {
                const method = init?.method === 'POST' ? 'POST' as const : 'GET' as const;
                if (method === 'POST') posts.push(String(init?.body));
                const response = await app.inject({ method, url: path,
                    headers: { 'x-test-user-id': accountId, ...(method === 'POST' ? { 'content-type': 'application/json' } : {}) },
                    ...(method === 'POST' ? { payload: String(init?.body) } : {}) });
                return new Response(response.body, { status: response.statusCode });
            };
            results.push(await run({ request, posts, read: async path => (await request(path)).json() }));
        });
        return results[0]!;
    }
    const convert = (accountId: string, credentials: Parameters<typeof convertReleasedEncryptedContent>[0]['credentials'],
        request: Parameters<typeof convertReleasedEncryptedContent>[0]['request']) =>
        convertReleasedEncryptedContent({ credentials, request, scope: { scope: { serverId: 'home', accountId }, isCurrent: () => true } });
    const releasedContent = async (read: (path: string) => Promise<any>) =>
        (await read('/v1/account/profile?includeRepairCandidates=1')).repairCandidates.releasedContent;

    it('stores every item its kept key opens in the Plain form and leaves the unreadable ones alone', async () => {
        const { account, artifacts, ids, credentials } = await releasedAccount(3);
        const foreign = await releasedAccount(1);
        // One Artifact and one To-do among the good ones carry bytes this key never sealed.
        const unreadable = await db.artifact.update({ where: { id: artifacts[1]!.id }, data: { updatedAt: writtenAt,
            dataEncryptionKey: foreign.artifacts[0]!.dataEncryptionKey } });
        const unreadableTodo = await db.userKVStore.update({ where: { accountId_key: { accountId: account.id, key: `todo.${ids[1]}` } },
            data: { value: (await db.userKVStore.findFirstOrThrow({ where: { accountId: foreign.account.id, key: 'todo.index' } })).value } });
        await withHome(account.id, async ({ request, posts, read }) => {
            expect(await releasedContent(read)).toBe(true);
            // A Home that merely says "plain" gets nothing: the person has not chosen to keep an earlier key.
            expect(await convert(account.id, credentials, request)).toBe(false);
            expect(posts).toEqual([]);

            const kept = { ...credentials, custody: 'historical' as const };
            expect(await convert(account.id, kept, request)).toBe(true);
            const sent = AccountReleasedContentConversionRequestV1Schema.parse(JSON.parse(posts[0]!));
            expect(sent.todos.at(-1)?.key).toBe('todo.index');

            const listed = (await read('/v1/artifacts?includeBody=true'));
            const items: any[] = Array.isArray(listed) ? listed : listed.items;
            for (const index of [0, 2]) {
                const item = items.find(row => row.id === artifacts[index]!.id);
                expect(item).toMatchObject({ createdAt: writtenAt.getTime(), updatedAt: writtenAt.getTime(), headerVersion: 2, bodyVersion: 2 });
                expect(isPlainArtifactDataKeyMarker(item.dataEncryptionKey)).toBe(true);
                expect(decodePlainArtifactStoredContent(item.header)).toMatchObject({ title: `Prompt ${index}`, kind: 'prompt_doc.v2' });
                const { artifact } = (await (await request('/v1/artifacts/read', { method: 'POST',
                    body: JSON.stringify({ artifactIds: [item.id] }) })).json()).items[0];
                expect(decodePlainArtifactStoredContent(artifact.body)).toEqual({ body: `Body of Prompt ${index}` });
            }
            expect(items.find(row => row.id === unreadable.id)).toMatchObject({ availability: { kind: 'locked' } });
            expect(await db.artifact.findUniqueOrThrow({ where: { id: unreadable.id } })).toEqual(unreadable);
            expect(await db.userKVStore.findUniqueOrThrow({ where: { id: unreadableTodo.id } })).toEqual(unreadableTodo);
            const index = await db.userKVStore.findUniqueOrThrow({ where: { accountId_key: { accountId: account.id, key: 'todo.index' } } });
            expect(JSON.parse(Buffer.from(index.value!).toString())).toEqual({ t: 'plain', v: { undoneOrder: ids, completedOrder: [] } });

            // The next opening finds only what it can't open and writes nothing.
            const before = await db.artifact.findMany({ where: { accountId: account.id }, orderBy: { id: 'asc' } });
            posts.length = 0;
            expect(await convert(account.id, kept, request)).toBe(false);
            expect(posts).toEqual([]);
            expect(await db.artifact.findMany({ where: { accountId: account.id }, orderBy: { id: 'asc' } })).toEqual(before);

            // 0.2 never wrote private revision metadata, so a row that has some isn't one of its items.
            const annotated = await db.artifact.update({ where: { id: unreadable.id }, data: { provenance: new Uint8Array([1]) } });
            const { artifacts: [accepted] } = sent;
            expect((await request('/v1/account/encryption/released-content', { method: 'POST', body: JSON.stringify({ todos: [], artifacts: [{ ...accepted!,
                artifactId: annotated.id, expectedDataEncryptionKey: Buffer.from(annotated.dataEncryptionKey).toString('base64') }] }) })).status).toBe(200);
            expect(await db.artifact.findUniqueOrThrow({ where: { id: annotated.id } })).toEqual(annotated);
        });
    });

    it('settles two Apps opening at once, and an Account with nothing left names nothing', async () => {
        const { account, artifacts, credentials } = await releasedAccount(2);
        const kept = { ...credentials, custody: 'historical' as const };
        await withHome(account.id, async ({ request, posts, read }) => {
            // Both read before either writes; the later write meets rows that have moved on.
            const arrived: (() => void)[] = [];
            const together = async (path: string, init?: RequestInit) => {
                if (init?.method === 'POST') await new Promise<void>(resolve => {
                    arrived.push(resolve);
                    if (arrived.length === 2) for (const release of arrived) release();
                });
                return request(path, init);
            };
            await Promise.all([convert(account.id, kept, together), convert(account.id, kept, together)]);
            expect(posts).toHaveLength(2);
            const rows = await db.artifact.findMany({ where: { accountId: account.id } });
            expect(rows).toHaveLength(artifacts.length);
            for (const row of rows) expect(row).toMatchObject({ headerVersion: 2, bodyVersion: 2 });
            expect(await releasedContent(read)).toBe(false);
        });
    });

    it('costs the Home the same number of statements for 2 and for 20 items', async () => {
        const measure = async (count: number) => {
            const { account, credentials } = await releasedAccount(count);
            return withHome(account.id, async ({ request }) => {
                const { result, summary } = await captureSqlTelemetry(() => convert(account.id, { ...credentials, custody: 'historical' }, request));
                expect(result).toBe(true);
                expect(await db.artifact.count({ where: { accountId: account.id, headerVersion: 2 } })).toBe(count);
                return summary?.sqlCount;
            });
        };
        // The first conversion of a process also pays its one-time reads.
        await measure(2);
        const two = await measure(2);
        expect(two).toBeGreaterThan(0);
        expect(await measure(20)).toBe(two);
    });

    it('sends items that exceed one request in two, each within the Home limit', async () => {
        const secret = tweetnacl.randomBytes(32);
        const encryption = await Encryption.create(secret);
        const dataKey = ArtifactEncryption.generateDataEncryptionKey();
        const content = new ArtifactEncryption(dataKey);
        const row = { ownership: { kind: 'ordinary' }, publicAudience: 'none', headerVersion: 1, bodyVersion: 1, revisions: [],
            header: await content.encryptHeader({ v: 1, kind: 'prompt_doc.v2', title: 'Large' }),
            // Three of these, encoded for the request, pass the limit; two don't.
            body: await content.encryptBody({ body: 'x'.repeat(27_000_000) }),
            dataEncryptionKey: Buffer.from(await encryption.encryptEncryptionKey(dataKey, { suite: 'legacy', purpose: 'artifact' })).toString('base64') };
        const ids = [randomUUID(), randomUUID(), randomUUID()].sort();
        const sizes: number[] = [];
        const sent: string[][] = [];
        // The wire is the boundary here: these bodies are too large to store in a test database.
        expect(await convert('account', { token: 'token', secret: Buffer.from(secret).toString('base64url'), custody: 'historical' }, async (path, init) => {
            if (path.startsWith('/v1/account/encryption/artifacts')) return Response.json({ ownerAccountId: 'account', encryptionMode: 'e2ee',
                items: ids.map(id => ({ ...row, id })), nextCursor: null });
            if (path.startsWith('/v1/account/encryption/migrate/todos/inventory')) return Response.json({ items: [] });
            const body = String(init?.body);
            sizes.push(Buffer.byteLength(body));
            sent.push(AccountReleasedContentConversionRequestV1Schema.parse(JSON.parse(body)).artifacts.map(item => item.artifactId));
            return Response.json({ success: true });
        })).toBe(true);
        expect(sent).toEqual([ids.slice(0, 2), ids.slice(2)]);
        for (const size of sizes) expect(size).toBeLessThanOrEqual(SERVER_HTTP_REQUEST_MAX_BODY_UTF8_BYTES_V1);
    }, 120_000);
});
