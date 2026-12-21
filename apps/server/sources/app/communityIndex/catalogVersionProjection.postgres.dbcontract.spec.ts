import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { DESIGN_SYSTEM_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
    COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1,
    COMMUNITY_INDEX_HTTP_PATH_V1,
    CommunityIndexListingReadV1Schema,
    HappierCatalogV1Schema,
} from '@happier-dev/protocol/registries';

import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { auth } from '@/app/auth/auth';
import { db, getDbProviderFromEnv, initDbPostgres, shutdownDbClient } from '@/storage/db';

const catalogPath = COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1;
const listingsPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;

describe.skipIf(getDbProviderFromEnv(process.env, 'postgres') !== 'postgres')('Community Index catalog version projection (PostgreSQL)', () => {
    const statements: string[] = [];

    beforeAll(async () => {
        if (!process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL
            || process.env.DATABASE_URL !== process.env.HAPPIER_TEST_POSTGRES_DATABASE_URL) {
            throw new Error('Run with the disposable PostgreSQL DB-contract harness');
        }
        vi.stubEnv('HANDY_MASTER_SECRET', 'community-catalog-projection-test');
        vi.stubEnv('HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED', 'true');
        initDbPostgres({ onDriverStatement: ({ query }) => { statements.push(query); } });
        await db.$connect();
        await auth.init();
    });

    afterAll(async () => {
        await shutdownDbClient();
        vi.unstubAllEnvs();
    });

    it('revalidates the live catalog without retrieving version changelogs', async () => {
        const [creator, reader] = await Promise.all(['creator', 'reader'].map(role =>
            db.account.create({ data: { publicKey: `catalog-projection-${role}`, encryptionMode: 'plain' } })));
        const [creatorToken, readerToken] = await Promise.all([creator, reader].map(account =>
            auth.createToken(account.id, undefined, { kind: 'account', authority: 'present_user', signIn: { none: 'readiness' } })));
        const creatorHeaders = { authorization: `Bearer ${creatorToken}` };
        const readerHeaders = { authorization: `Bearer ${readerToken}` };
        const slug = 'catalog-version-projection';
        const listingPath = `${listingsPath}/${slug}`;
        const contentBase64 = Buffer.from(JSON.stringify({
            v: 1, kind: DESIGN_SYSTEM_ARTIFACT_KIND_V1, designMarkdown: 'Use warm neutrals.',
            tokenModes: [], provenance: [], specimens: [], assets: [],
        })).toString('base64');
        const version = (version: string, changelog: string) => ({
            version, changelog, payload: { kind: 'designSystem', state: 'published', version, contentBase64 },
        });
        const notes = 'Refined the neutral palette.';
        const selectedChangelogs = () => statements.filter(query => query.includes('"CommunityIndexVersion"') && /\bchangelog\b/.test(query)).length;

        await withAuthenticatedTestApp(registerCommunityIndexRoutes, async app => {
            const published = await app.inject({ method: 'POST', url: listingsPath, headers: creatorHeaders, payload: {
                slug, kind: 'designSystem', title: 'Palette', summary: 'A neutral palette', markdownDescription: '',
                galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Palette author',
                ...version('1.0.0', 'Initial palette.'),
            } });
            expect(published.statusCode, published.body).toBe(201);
            const republished = await app.inject({ method: 'POST', url: `${listingPath}/versions`,
                headers: creatorHeaders, payload: version('2.0.0', notes) });
            expect(republished.statusCode, republished.body).toBe(201);

            statements.length = 0;
            const detail = await app.inject(listingPath);
            expect(detail.statusCode, detail.body).toBe(200);
            expect(CommunityIndexListingReadV1Schema.parse(detail.json()).versions[0]).toMatchObject({ version: '2.0.0', changelog: notes });
            expect(selectedChangelogs()).toBeGreaterThan(0);

            const cold = await app.inject(catalogPath);
            expect(cold.statusCode, cold.body).toBe(200);
            const initial = HappierCatalogV1Schema.parse(cold.json());
            expect(initial.items).toContainEqual({ summary: expect.objectContaining({ itemId: slug, version: '2.0.0',
                adoption: { uses: 0, likes: 0, followers: 0 } }) });
            const etag = cold.headers.etag;
            expect(etag).toBeTypeOf('string');
            const headers = { 'if-none-match': etag! };

            statements.length = 0;
            const warm = await app.inject({ url: catalogPath, headers });
            const warmChangelogReads = selectedChangelogs();
            expect(warm.statusCode, warm.body).toBe(304);
            expect(warm.headers.etag).toBe(etag);
            expect(warm.body).toBe('');

            const liked = await app.inject({ method: 'PUT', url: `${listingPath}/like`, headers: readerHeaders });
            expect(liked.statusCode, liked.body).toBe(200);
            expect(liked.json()).toEqual({ recorded: true });
            const changed = await app.inject({ url: catalogPath, headers });
            expect(changed.statusCode, changed.body).toBe(200);
            expect(changed.headers.etag).not.toBe(etag);
            expect(HappierCatalogV1Schema.parse(changed.json()).items).toContainEqual({ summary: expect.objectContaining({
                itemId: slug, version: '2.0.0', adoption: { uses: 0, likes: 1, followers: 0 },
            }) });
            expect(warmChangelogReads).toBe(0);
        }, { authentication: 'real' });
    });
});
