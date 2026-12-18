import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { COMMUNITY_INDEX_HTTP_PATH_V1, type CommunityIndexPublishInputV1 } from '@happier-dev/protocol/registries';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { auth } from '@/app/auth/auth';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

const registerRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = app => {
    app.register(import('@fastify/rate-limit'), resolveApiRateLimitPluginOptions(process.env));
    artifactsRoutes(app);
    registerCommunityIndexRoutes(app);
};

const listings = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;
const storeAsset = (slug: string, version: string, assetId: string) =>
    `${listings}/${slug}/versions/${version}/assets/${assetId}`;
const messageAsset = (packId: string, version: string, assetId: string) =>
    `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${packId}/versions/${version}/${assetId}`;
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });
const createToken = (accountId: string) => auth.createToken(accountId, undefined, { kind: 'account', authority: 'present_user', signIn: 'new' });

const wave = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMBsAAAAASUVORK5CYII=', 'base64');

function pack(slug: string, assetId = 'wave', version = '1.0.0'): CommunityIndexPublishInputV1 {
    return { slug, version, kind: 'asset', title: 'Waves', summary: 'A sticker pack', markdownDescription: '',
        galleryKeys: [], tags: [], cover: null, category: null, license: 'CC0-1.0', publisherByline: 'Publisher',
        payload: { kind: 'asset', version, itemType: 'sticker',
            items: [{ id: assetId, label: 'Wave', mediaType: 'image/png', contentBase64: wave.toString('base64') }] } };
}

function expectUnavailable(response: { statusCode: number; headers: Record<string, unknown>; json(): unknown }): void {
    expect(response.statusCode).toBe(404);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers.etag).toBeUndefined();
    expect(response.json()).toEqual({ kind: 'unavailable' });
}

describe('exact pack assets through the server API', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-exact-asset-', initAuth: true, initEncrypt: true, initFiles: true });
    }, 120_000);
    afterAll(async () => { await harness?.close(); });

    it('serves the same uncacheable refusal for unknown Store assets or an outsider’s Discussion asset fetch', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const outsider = await db.account.create({ data: { publicKey: 'asset-outsider' } });
        const token = await createToken(outsider.id);
        await withAuthenticatedTestApp(registerRoutes, async app => {
            for (const url of [
                storeAsset('unknown-pack', '1.0.0', 'wave'),
                messageAsset('unknown-pack', '1.0.0', 'wave'),
                messageAsset('08579ca1-fd35-41c5-9296-c71aa8006c6d', '1.0.0', 'wave'),
            ]) {
                expectUnavailable(await app.inject({ url, headers: { ...bearer(token), 'if-none-match': '*' } }));
            }
        }, { authentication: 'real' });
    });

    it('serves only the pinned asset to a Team reader of a Plain Artifact pack', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'false' });
        const account = (role: string) => db.account.create({ data: { publicKey: `asset-private-${role}`, encryptionMode: 'plain' } });
        const [owner, reader, outsider] = await Promise.all([account('owner'), account('reader'), account('outsider')]);
        const team = await db.team.create({ data: { name: 'Private Pack Team' } });
        await db.teamMembership.create({ data: { teamId: team.id, accountId: owner.id, role: 'owner' } });
        const membership = await db.teamMembership.create({ data: { teamId: team.id, accountId: reader.id, role: 'member' } });
        const packId = randomUUID();
        const ownerHeaders = bearer(await createToken(owner.id));
        const readerHeaders = bearer(await createToken(reader.id));
        const outsiderHeaders = bearer(await createToken(outsider.id));
        const url = messageAsset(packId, '1', 'wave');
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const upload = async (version: 1 | 2, assetId: string) => {
                const bytes = Buffer.from(JSON.stringify(pack('private-pack', assetId, String(version)).payload));
                const blobId = randomUUID();
                const body = encodePlainArtifactStoredContent({ body: {
                    blobId, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime: 'application/json',
                } });
                const common = { t: 'plain', artifactId: packId, blobId, sizeBytes: bytes.length, body };
                const metadata = version === 1 ? { ...common, kind: 'create', dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER,
                    header: encodePlainArtifactStoredContent({ kind: ASSET_PACK_ARTIFACT_KIND_V1, title: 'Private pack' }),
                } : { ...common, kind: 'update', expectedBodyVersion: 1 };
                const result = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                    headers: { ...ownerHeaders, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([Buffer.from(`${JSON.stringify(metadata)}\n`), bytes]),
                });
                expect(result.statusCode, result.body).toBe(200);
            };
            await upload(1, 'wave');
            await upload(2, 'v2-only');
            const granted = await app.inject({ method: 'PUT', url: `/v1/artifacts/${packId}/access/grants`, headers: ownerHeaders,
                payload: { artifactId: packId, principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' } });
            expect(granted.statusCode, granted.body).toBe(200);

            const read = await app.inject({ url, headers: { ...readerHeaders, 'if-none-match': '*' } });
            expect(read.statusCode, read.body).toBe(200);
            expect(read.rawPayload.equals(wave)).toBe(true);
            expect(read.headers['cache-control']).toBe('no-store');
            expect(read.headers.etag).toBeUndefined();
            expectUnavailable(await app.inject({ url, headers: outsiderHeaders }));
            expectUnavailable(await app.inject(url));
            expectUnavailable(await app.inject({ url: messageAsset(packId, '1', 'v2-only'), headers: readerHeaders }));
            expectUnavailable(await app.inject({ url: messageAsset(packId, '2', 'wave'), headers: readerHeaders }));
            expectUnavailable(await app.inject({ url: storeAsset(packId, '1', 'wave'), headers: readerHeaders }));
            await db.teamMembership.delete({ where: { id: membership.id } });
            expectUnavailable(await app.inject({ url, headers: readerHeaders }));
        }, { authentication: 'real' });
    });

    it('serves a pinned public pack and revalidates the exact member after restriction, withdrawal, and purge', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: { publicKey: 'asset-lifecycle', homeRole: 'owner' } });
        const headers = bearer(await createToken(publisher.id));
        const pinned = pack('waves');
        const sibling = pack('sibling', 'other');
        const next = pack(pinned.slug, 'only-in-v2', '2.0.0');
        const { version, changelog, payload } = next;
        const url = storeAsset(pinned.slug, pinned.version, 'wave');
        const messageUrl = messageAsset(pinned.slug, pinned.version, 'wave');
        await withAuthenticatedTestApp(registerRoutes, async app => {
            for (const publication of [pinned, sibling]) {
                const published = await app.inject({ method: 'POST', url: listings, headers, payload: publication });
                expect(published.statusCode, published.body).toBe(201);
            }
            const revised = await app.inject({ method: 'POST', url: `${listings}/${pinned.slug}/versions`, headers,
                payload: { version, changelog, payload } });
            expect(revised.statusCode, revised.body).toBe(201);

            const cold = await app.inject(url);
            expect(cold.statusCode, cold.body).toBe(200);
            expect(cold.rawPayload.equals(wave)).toBe(true);
            expect(cold.headers['content-type']).toBe('image/png');
            expect(cold.headers['cache-control']).toContain('no-cache');
            expect(cold.headers.etag).toBeTypeOf('string');
            const validators = { 'if-none-match': cold.headers.etag! };
            expect((await app.inject({ url, headers: validators })).statusCode).toBe(304);
            expect((await app.inject(messageUrl)).rawPayload.equals(wave)).toBe(true);

            for (const refused of [storeAsset(sibling.slug, sibling.version, 'wave'),
                storeAsset(pinned.slug, pinned.version, 'only-in-v2'), messageAsset(pinned.slug, '9.0.0', 'wave')]) {
                expectUnavailable(await app.inject({ url: refused, headers: validators }));
            }
            const moderation = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${pinned.slug}`;
            const restricted = await app.inject({ method: 'POST', url: `${moderation}/restrict`, headers, payload: { reason: 'safety review' } });
            expect(restricted.statusCode, restricted.body).toBe(200);
            for (const refused of [url, messageUrl]) expectUnavailable(await app.inject({ url: refused, headers: validators }));
            const restored = await app.inject({ method: 'POST', url: `${moderation}/restore`, headers, payload: { reason: 'review resolved' } });
            expect(restored.statusCode, restored.body).toBe(200);
            expect((await app.inject({ url, headers: validators })).statusCode).toBe(304);

            // Model a completed legal purge at the persistence boundary.
            await db.communityIndexVersion.deleteMany({ where: { listing: { slug: pinned.slug }, version: pinned.version } });
            for (const purged of [url, messageUrl]) expectUnavailable(await app.inject({ url: purged, headers: validators }));
            const withdrawn = await app.inject({ method: 'DELETE', url: `${listings}/${sibling.slug}/withdraw`, headers });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            for (const refused of [storeAsset(sibling.slug, sibling.version, 'other'), messageAsset(sibling.slug, sibling.version, 'other')]) {
                expectUnavailable(await app.inject({ url: refused, headers: validators }));
            }
        }, { authentication: 'real' });
    });

    it('removes listings and bylines on owner deletion or Account erasure while retaining published message bytes', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: {
            encryptionMode: 'plain', publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex'),
        } });
        const headers = bearer(await createToken(publisher.id));
        const byline = 'Retiring Asset Publisher';
        const removed = { ...pack('owner-removed'), publisherByline: byline };
        const erased = { ...pack('owner-erased'), publisherByline: byline };
        await withAuthenticatedTestApp(registerRoutes, async app => {
            for (const publication of [removed, erased]) {
                const published = await app.inject({ method: 'POST', url: listings, headers, payload: publication });
                expect(published.statusCode, published.body).toBe(201);
            }
            expect((await app.inject({ method: 'DELETE', url: `${listings}/${removed.slug}`, headers })).statusCode).toBe(200);
            await expect(deleteAccountForErasure({ accountId: publisher.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

            for (const publication of [removed, erased]) {
                expectUnavailable(await app.inject(storeAsset(publication.slug, publication.version, 'wave')));
                const retained = await app.inject(messageAsset(publication.slug, publication.version, 'wave'));
                expect(retained.statusCode, retained.body).toBe(200);
                expect(retained.rawPayload.equals(wave)).toBe(true);
            }
            const discovery = await app.inject(`${COMMUNITY_INDEX_HTTP_PATH_V1}/catalog.json`);
            expect(discovery.statusCode).toBe(200);
            expect(discovery.body).not.toContain('owner-removed');
            expect(discovery.body).not.toContain('owner-erased');
            expect(discovery.body).not.toContain(byline);
        }, { authentication: 'real' });
    });

    it('R10: keeps retained erased asset bytes reportable, restrictable, and restorable without resurrecting Store discovery or publisher identity', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const operator = await db.account.create({ data: { publicKey: 'asset-erased-mod-operator', homeRole: 'owner' } });
        const reporter = await db.account.create({ data: { publicKey: 'asset-erased-mod-reporter' } });
        const publisher = await db.account.create({ data: {
            encryptionMode: 'plain', publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex'),
        } });
        const operatorHeaders = bearer(await createToken(operator.id));
        const reporterHeaders = bearer(await createToken(reporter.id));
        const publisherHeaders = bearer(await createToken(publisher.id));
        const erasedPack = { ...pack('erased-moderatable'), publisherByline: 'Departed Publisher' };
        const preRestrictedPack = { ...pack('pre-restricted-erased'), publisherByline: 'Departed Publisher' };

        await withAuthenticatedTestApp(registerRoutes, async app => {
            for (const publication of [erasedPack, preRestrictedPack]) {
                const published = await app.inject({ method: 'POST', url: listings, headers: publisherHeaders, payload: publication });
                expect(published.statusCode, published.body).toBe(201);
            }

            // Restrict the second pack BEFORE publisher erasure
            const preRestrict = await app.inject({
                method: 'POST',
                url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${preRestrictedPack.slug}/restrict`,
                headers: operatorHeaders,
                payload: { reason: 'pre-erasure review' },
            });
            expect(preRestrict.statusCode, preRestrict.body).toBe(200);

            // Erase the publisher's account: erasedPack becomes status='erased', preRestrictedPack stays status='restricted' with publisherAccountId=null
            await expect(deleteAccountForErasure({ accountId: publisher.id })).resolves.toEqual({ status: 'deleted', unconfirmedExternalSteps: [] });

            // Retained message bytes of erasedPack are still readable; Store read is 404
            expectUnavailable(await app.inject(storeAsset(erasedPack.slug, erasedPack.version, 'wave')));
            const beforeRestrict = await app.inject(messageAsset(erasedPack.slug, erasedPack.version, 'wave'));
            expect(beforeRestrict.statusCode, beforeRestrict.body).toBe(200);
            expect(beforeRestrict.rawPayload.equals(wave)).toBe(true);

            // 1. Report on retained erased asset succeeds (non-appeal), while appeal_counter_notice is refused
            const reportRes = await app.inject({
                method: 'POST',
                url: `${listings}/${erasedPack.slug}/reports`,
                headers: reporterHeaders,
                payload: { kind: 'abuse', details: 'Abusive retained asset' },
            });
            expect(reportRes.statusCode, reportRes.body).toBe(201);

            const appealRes = await app.inject({
                method: 'POST',
                url: `${listings}/${erasedPack.slug}/appeal`,
                headers: reporterHeaders,
                payload: { details: 'Cannot appeal erased listing' },
            });
            expect(appealRes.statusCode, appealRes.body).toBe(404);

            // 2. Operator restricts retained erased asset -> message-purpose read immediately becomes unavailable
            const restrictErased = await app.inject({
                method: 'POST',
                url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${erasedPack.slug}/restrict`,
                headers: operatorHeaders,
                payload: { reason: 'legal takedown' },
            });
            expect(restrictErased.statusCode, restrictErased.body).toBe(200);
            expectUnavailable(await app.inject(messageAsset(erasedPack.slug, erasedPack.version, 'wave')));
            expectUnavailable(await app.inject(storeAsset(erasedPack.slug, erasedPack.version, 'wave')));

            // 3. Operator restores retained erased asset -> message-purpose read works again, but Store & catalog remain excluded and publisher stays null
            const restoreErased = await app.inject({
                method: 'POST',
                url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${erasedPack.slug}/restore`,
                headers: operatorHeaders,
                payload: { reason: 'takedown cleared' },
            });
            expect(restoreErased.statusCode, restoreErased.body).toBe(200);
            const afterRestore = await app.inject(messageAsset(erasedPack.slug, erasedPack.version, 'wave'));
            expect(afterRestore.statusCode, afterRestore.body).toBe(200);
            expect(afterRestore.rawPayload.equals(wave)).toBe(true);
            expectUnavailable(await app.inject(storeAsset(erasedPack.slug, erasedPack.version, 'wave')));

            // 4. Operator restores preRestrictedPack (restricted before erasure) -> restores to 'erased', not 'live'
            const restorePreRestricted = await app.inject({
                method: 'POST',
                url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${preRestrictedPack.slug}/restore`,
                headers: operatorHeaders,
                payload: { reason: 'cleared after erasure' },
            });
            expect(restorePreRestricted.statusCode, restorePreRestricted.body).toBe(200);
            const preAfterRestore = await app.inject(messageAsset(preRestrictedPack.slug, preRestrictedPack.version, 'wave'));
            expect(preAfterRestore.statusCode, preAfterRestore.body).toBe(200);
            expectUnavailable(await app.inject(storeAsset(preRestrictedPack.slug, preRestrictedPack.version, 'wave')));

            // Discovery catalog excludes both restored erased packs and any publisher byline
            const discovery = await app.inject(`${COMMUNITY_INDEX_HTTP_PATH_V1}/catalog.json`);
            expect(discovery.statusCode).toBe(200);
            expect(discovery.body).not.toContain(erasedPack.slug);
            expect(discovery.body).not.toContain(preRestrictedPack.slug);
            expect(discovery.body).not.toContain('Departed Publisher');

            const rows = await db.communityIndexListing.findMany({
                where: { slug: { in: [erasedPack.slug, preRestrictedPack.slug] } },
                select: { slug: true, status: true, publisherAccountId: true },
            });
            expect(rows).toEqual(expect.arrayContaining([
                { slug: erasedPack.slug, status: 'erased', publisherAccountId: null },
                { slug: preRestrictedPack.slug, status: 'erased', publisherAccountId: null },
            ]));
        }, { authentication: 'real' });
    });

    it('answers warm 304 exact asset requests and missing-member checks without reading or decoding pack payloadBytes', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: { publicKey: 'asset-warm-304', homeRole: 'owner' } });
        const headers = bearer(await createToken(publisher.id));
        const multiMemberPack: CommunityIndexPublishInputV1 = {
            ...pack('warm-pack', 'wave', '1.0.0'),
            payload: {
                kind: 'asset',
                version: '1.0.0',
                itemType: 'sticker',
                items: [
                    { id: 'wave', label: 'Wave', mediaType: 'image/png', contentBase64: wave.toString('base64') },
                    { id: 'spark', label: 'Spark', mediaType: 'image/png', contentBase64: wave.toString('base64') },
                ],
            },
        };
        const waveUrl = storeAsset(multiMemberPack.slug, multiMemberPack.version, 'wave');
        const missingUrl = storeAsset(multiMemberPack.slug, multiMemberPack.version, 'does-not-exist');
        const moderation = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${multiMemberPack.slug}`;
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const published = await app.inject({ method: 'POST', url: listings, headers, payload: multiMemberPack });
            expect(published.statusCode, published.body).toBe(201);

            const cold = await app.inject(waveUrl);
            expect(cold.statusCode, cold.body).toBe(200);
            const etag = cold.headers.etag!;
            expect(etag).toBeTypeOf('string');

            const observeWarm = async <T>(fn: () => Promise<T>) => {
                let payloadByteReads = 0;
                const stop = observeSqliteRequests({
                    before: ({ args }) => {
                        if (JSON.stringify(args).includes('payloadBytes')) payloadByteReads += 1;
                    },
                });
                const parseSpy = vi.spyOn(JSON, 'parse');
                try {
                    const result = await fn();
                    return { result, payloadByteReads, jsonParseCalls: parseSpy.mock.calls.length };
                } finally {
                    parseSpy.mockRestore();
                    stop();
                }
            };

            const warmHit = await observeWarm(() => app.inject({ url: waveUrl, headers: { 'if-none-match': etag } }));
            expect(warmHit.result.statusCode).toBe(304);
            expect(warmHit.result.headers.etag).toBe(etag);
            expect(warmHit.payloadByteReads).toBe(0);
            expect(warmHit.jsonParseCalls).toBe(0);

            const warmMissing = await observeWarm(() => app.inject({ url: missingUrl, headers: { 'if-none-match': '*' } }));
            expectUnavailable(warmMissing.result);
            expect(warmMissing.payloadByteReads).toBe(0);
            expect(warmMissing.jsonParseCalls).toBe(0);

            expect((await app.inject({ method: 'POST', url: `${moderation}/restrict`, headers, payload: { reason: 'review' } })).statusCode).toBe(200);
            const restrictedWarm = await observeWarm(() => app.inject({ url: waveUrl, headers: { 'if-none-match': etag } }));
            expectUnavailable(restrictedWarm.result);
            expect(restrictedWarm.payloadByteReads).toBe(0);

            expect((await app.inject({ method: 'POST', url: `${moderation}/restore`, headers, payload: { reason: 'cleared' } })).statusCode).toBe(200);
            const restoredWarm = await observeWarm(() => app.inject({ url: waveUrl, headers: { 'if-none-match': etag } }));
            expect(restoredWarm.result.statusCode).toBe(304);
            expect(restoredWarm.payloadByteReads).toBe(0);
            expect(restoredWarm.jsonParseCalls).toBe(0);
        }, { authentication: 'real' });
    });
});
