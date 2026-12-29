import { createHash, randomUUID } from 'node:crypto';
import { COMMUNITY_INDEX_HTTP_PATH_V1, CommunityIndexMineV1Schema } from '@happier-dev/protocol/registries';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { db, getDbProviderFromEnv, initDbPostgres } from '@/storage/db';
import type { Tx } from '@/storage/inTx';

function deferred() {
    let resolve!: () => void;
    const promise = new Promise<void>(done => { resolve = done; });
    return { promise, resolve };
}

const registerRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = app => {
    app.register(import('@fastify/rate-limit'), resolveApiRateLimitPluginOptions(process.env));
    registerCommunityIndexRoutes(app);
};
const images = [
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=',
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC',
].map(contentBase64 => ({
    key: createHash('sha256').update(Buffer.from(contentBase64, 'base64')).digest('hex'),
    mediaType: 'image/png',
    contentBase64,
}));

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Community Index PostgreSQL gallery contention', () => {
    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED', 'true');
        initDbPostgres();
        await db.$connect();
    });
    afterAll(async () => {
        vi.unstubAllEnvs();
        await db.$disconnect();
    });

    it('admits only one of two overlapping gallery replacements from the same base', async () => {
        const account = await db.account.create({ data: { encryptionMode: 'plain', homeRole: 'owner' } });
        const headers = { 'x-test-user-id': account.id };
        const slug = `gallery-${randomUUID()}`;
        const listings = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;
        const listing = `${listings}/${slug}`;

        await withAuthenticatedTestApp(registerRoutes, async app => {
            const published = await app.inject({ method: 'POST', url: listings, headers, payload: {
                slug, version: '1.0.0', kind: 'asset', title: 'Waves', summary: '', markdownDescription: '',
                galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Publisher',
                payload: { kind: 'asset', version: '1.0.0', itemType: 'sticker',
                    items: [{ id: 'wave', label: 'Wave', mediaType: 'image/png', contentBase64: images[0]!.contentBase64 }] },
            } });
            expect(published.statusCode, published.body).toBe(201);
            const read = async () => {
                const response = await app.inject({ url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/mine?slug=${slug}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return CommunityIndexMineV1Schema.parse(response.json()).listings[0]!;
            };
            const { galleryKeys: base } = await read();
            const save = async (upload: typeof images[number]) => app.inject({ method: 'PATCH', url: listing, headers,
                payload: { expectedGalleryKeys: base, galleryKeys: [upload.key], galleryMedia: [upload] },
            });

            const readFirst = deferred(), releaseFirst = deferred();
            const transaction = db.$transaction;
            let holdFirst = true;
            // Pause the real first transaction after its Gallery read. All reads,
            // writes and PostgreSQL lock acquisition still run on the database.
            db.$transaction = new Proxy(transaction, { apply(target, receiver, args: unknown[]) {
                const callback = args[0];
                if (typeof callback !== 'function') return Reflect.apply(target, receiver, args);
                return Reflect.apply(target, receiver, [async (tx: Tx) => callback(new Proxy(tx, {
                    get(inner, property, innerReceiver) {
                        if (property !== 'communityIndexListing') return Reflect.get(inner, property, innerReceiver);
                        return new Proxy(inner.communityIndexListing, {
                            get(delegate, method, delegateReceiver) {
                                if (method !== 'findUnique') return Reflect.get(delegate, method, delegateReceiver);
                                return async (query: Parameters<typeof delegate.findUnique>[0]) => {
                                    const result = await delegate.findUnique(query);
                                    if (holdFirst && query.where.slug === slug && query.select?.media) {
                                        holdFirst = false;
                                        readFirst.resolve();
                                        await releaseFirst.promise;
                                    }
                                    return result;
                                };
                            },
                        });
                    },
                })), ...args.slice(1)]);
            } });

            const first = save(images[0]!);
            try {
                await Promise.race([readFirst.promise, first.then(response => {
                    throw new Error(`First save completed before the Gallery read: ${response.statusCode} ${response.body}`);
                })]);
                let secondFinished = false;
                const second = save(images[1]!).finally(() => { secondFinished = true; });
                try {
                    // Let the second request reach the Account lock or complete
                    // while the first is paused. Match this database and its transaction.
                    while (!secondFinished) {
                        const locks = await db.$queryRaw<Array<{ waiting: boolean }>>`
                            SELECT EXISTS (
                                SELECT 1 FROM pg_stat_activity
                                WHERE datname = current_database() AND wait_event_type = 'Lock'
                                AND query LIKE '%FROM "Account"%FOR %'
                                AND cardinality(pg_blocking_pids(pid)) > 0
                            ) AS waiting`;
                        if (locks[0]?.waiting) break;
                    }
                } finally { releaseFirst.resolve(); }
                const responses = await Promise.all([first, second]);
                expect(responses.map(response => response.statusCode), responses.map(response => response.body).join('\n')).toEqual([200, 409]);
                expect(responses[1]!.json()).toEqual({ error: 'gallery_changed' });
                expect((await read()).galleryKeys).toEqual([images[0]!.key]);
                const asset = await app.inject(`${listing}/assets/${images[0]!.key}`);
                expect(asset.statusCode, asset.body).toBe(200);
                expect(asset.rawPayload).toEqual(Buffer.from(images[0]!.contentBase64, 'base64'));
            } finally {
                releaseFirst.resolve();
                db.$transaction = transaction;
            }
        });
    });
});
