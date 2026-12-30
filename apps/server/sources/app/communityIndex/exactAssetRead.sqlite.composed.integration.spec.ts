import { PASSWORD_ENVELOPE_WRITER_PROFILE_V1 } from "@happier-dev/protocol/auth/accountPasswordCredential";
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import tweetnacl from 'tweetnacl';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { ARTIFACT_PLAIN_DATA_KEY_MARKER, encodePlainArtifactStoredContent } from '@happier-dev/protocol/storage/artifactStoredContent';
import { COMMUNITY_INDEX_HTTP_PATH_V1, CommunityIndexActionErrorV1Schema, CommunityIndexListingReadV1Schema, CommunityIndexMineV1Schema,
    CommunityIndexPublishReceiptV1Schema, CommunityIndexListingUpdateReceiptV1Schema, CommunityIndexReportsV1Schema,
    makeRegistryAssetMessageReferenceV1, type CommunityIndexPublishInputV1 } from '@happier-dev/protocol/registries';
import { ARTIFACT_UPLOAD_CONTENT_TYPE_V1, ARTIFACT_UPLOAD_PATH_V1 } from '@happier-dev/transfers';
import { DiscussionCreateResponseV1Schema, DiscussionMessagesResponseV1Schema } from '@happier-dev/protocol/discussions/api';

import { artifactsRoutes } from '@/app/api/routes/artifacts/artifactsRoutes';
import { registerCommunityIndexRoutes } from '@/app/api/routes/communityIndex/registerCommunityIndexRoutes';
import { registerDiscussionRoutes } from '@/app/api/routes/discussions/registerDiscussionRoutes';
import { withAuthenticatedTestApp } from '@/app/api/testkit/sqliteFastify';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { auth } from '@/app/auth/auth';
import { hashPasswordMaterial } from '@/app/auth/password/passwordMaterialVerifier';
import { readArtifactStorageUsageInTx } from '@/app/artifacts/artifactStorageService';
import { deleteAccountForErasure } from '@/app/plugins/data/accountDataErase';
import { db } from '@/storage/db';
import { inReadSnapshot } from '@/storage/inTx';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';

const registerRoutes: Parameters<typeof withAuthenticatedTestApp>[0] = app => {
    app.register(import('@fastify/rate-limit'), resolveApiRateLimitPluginOptions(process.env));
    artifactsRoutes(app);
    registerCommunityIndexRoutes(app);
    registerDiscussionRoutes(app);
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

    it('publishes ordered listing images and reopens metadata edits without exposing restricted bytes', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const operator = await db.account.create({ data: { publicKey: 'listing-gallery-operator', homeRole: 'owner' } });
        const publisher = await db.account.create({ data: {
            publicKey: Buffer.from(tweetnacl.sign.keyPair().publicKey).toString('hex'), encryptionMode: 'plain',
        } });
        const outsider = await db.account.create({ data: { publicKey: 'listing-gallery-outsider' } });
        const publisherHeaders = bearer(await createToken(publisher.id));
        const outsiderHeaders = bearer(await createToken(outsider.id));
        const publication = pack('listing-gallery');
        const { slug, version } = publication;
        const listing = `${listings}/${slug}`;
        const sand = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
        const upload = (bytes: Buffer) => ({
            key: createHash('sha256').update(bytes).digest('hex'),
            mediaType: 'image/png',
            contentBase64: bytes.toString('base64'),
        });
        const first = upload(wave);
        const second = upload(sand);
        const blue = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGOwyJgBAAIUATmAQ8BqAAAAAElFTkSuQmCC', 'base64');
        const third = upload(blue);
        const usedBytes = () => inReadSnapshot(async tx => (await readArtifactStorageUsageInTx(tx, publisher.id)).usedBytes);
        const asset = (key: string) => `${listing}/assets/${key}`;

        await withAuthenticatedTestApp(registerRoutes, async app => {
            const imageless = await app.inject({ method: 'POST', url: listings, headers: publisherHeaders,
                payload: pack('listing-gallery-empty') });
            expect(imageless.statusCode, imageless.body).toBe(201);
            expect(CommunityIndexPublishReceiptV1Schema.parse(imageless.json()).slug).toBe('listing-gallery-empty');

            const beforePublish = await usedBytes();
            const published = await app.inject({ method: 'POST', url: listings, headers: publisherHeaders, payload: {
                ...publication, galleryKeys: [second.key, first.key], cover: null, galleryMedia: [first, second],
            } });
            expect(published.statusCode, published.body).toBe(201);
            expect(CommunityIndexPublishReceiptV1Schema.parse(published.json())).toEqual({ slug, version });
            const beforePatch = await usedBytes();
            expect(beforePatch - beforePublish).toBe(Buffer.byteLength(JSON.stringify(publication.payload)) + wave.length + sand.length);
            const before = await app.inject(listing);
            expect(before.statusCode, before.body).toBe(200);
            expect(CommunityIndexListingReadV1Schema.parse(before.json())).toMatchObject({
                galleryKeys: [second.key, first.key], cover: second.key,
            });

            const cold = await app.inject({ url: asset(first.key), headers: outsiderHeaders });
            expect(cold.statusCode, cold.body).toBe(200);
            expect(cold.rawPayload.equals(wave)).toBe(true);
            expect(cold.headers['content-type']).toBe('image/png');
            expect(cold.headers['cache-control']).toContain('no-cache');
            expect(cold.headers.etag).toBeTypeOf('string');
            const warmHeaders = { ...outsiderHeaders, 'if-none-match': cold.headers.etag! };
            expect((await app.inject({ url: asset(first.key), headers: warmHeaders })).statusCode).toBe(304);

            const unbased = await app.inject({ method: 'PATCH', url: listing, headers: publisherHeaders,
                payload: { galleryKeys: [first.key], tags: ['ink'] } });
            expect(unbased.statusCode, unbased.body).toBe(409);
            expect(CommunityIndexActionErrorV1Schema.parse(unbased.json())).toEqual({ error: 'gallery_changed' });
            expect((await app.inject(asset(second.key))).rawPayload).toEqual(sand);

            const foreign = await app.inject({ method: 'PATCH', url: `${listings}/listing-gallery-empty`, headers: publisherHeaders,
                payload: { expectedGalleryKeys: [], galleryKeys: [first.key], cover: first.key } });
            expect(foreign.statusCode, foreign.body).toBe(400);
            expect(foreign.json()).toEqual({ error: 'unknown_gallery_key' });

            const revised = await app.inject({ method: 'PATCH', url: listing, headers: publisherHeaders,
                payload: { expectedGalleryKeys: [second.key, first.key], galleryKeys: [first.key, third.key], cover: third.key, galleryMedia: [third] } });
            expect(revised.statusCode, revised.body).toBe(200);
            expect(CommunityIndexListingUpdateReceiptV1Schema.parse(revised.json())).toEqual({ slug });
            const mine = await app.inject({ url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/mine`, headers: publisherHeaders });
            expect(mine.statusCode, mine.body).toBe(200);
            const reopened = CommunityIndexMineV1Schema.parse(mine.json()).listings.find(entry => entry.slug === slug);
            expect(reopened).toMatchObject({ galleryKeys: [first.key, third.key], cover: third.key,
                versions: [{ version }] });
            expect(await usedBytes()).toBe(beforePatch + blue.length - sand.length);
            expectUnavailable(await app.inject(asset(second.key)));
            expect((await app.inject(asset(third.key))).rawPayload.equals(blue)).toBe(true);

            const report = await app.inject({ method: 'POST', url: `${listing}/report`, payload: { kind: 'abuse', details: 'Copied picture' } });
            expect(report.statusCode, report.body).toBe(201);
            const operatorHeaders = bearer(await createToken(operator.id));
            const moderation = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${slug}/restrict`;
            const restricted = await app.inject({ method: 'POST', url: moderation, headers: operatorHeaders,
                payload: { reason: 'safety review' } });
            expect(restricted.statusCode, restricted.body).toBe(200);
            expectUnavailable(await app.inject({ url: asset(first.key), headers: warmHeaders }));

            // The publisher changes the restricted listing; its report shows the operator what Restore would make public.
            const changed = await app.inject({ method: 'PATCH', url: listing, headers: publisherHeaders, payload: {
                expectedGalleryKeys: [first.key, third.key], galleryKeys: [third.key, second.key], cover: second.key, galleryMedia: [second],
                markdownDescription: 'Redrawn while restricted.', tags: ['redrawn'] } });
            expect(changed.statusCode, changed.body).toBe(200);
            const reports = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/reports`;
            const detailUrl = `${reports}?reportId=${encodeURIComponent(report.json().id)}`;
            const readReported = async () => {
                const detail = await app.inject({ url: detailUrl, headers: operatorHeaders });
                expect(detail.statusCode, detail.body).toBe(200);
                return CommunityIndexReportsV1Schema.parse(detail.json()).listing;
            };
            const reported = await readReported();
            expect(reported).toMatchObject({ status: 'restricted', gallery: [third, second], preview: {
                payload: publication.payload, listingDetails: { markdownDescription: 'Redrawn while restricted.', tags: ['redrawn'],
                    galleryKeys: [third.key, second.key] } } });
            // Only the report's own read carries it: not the queue, another Account, or any public read.
            const queue = await app.inject({ url: reports, headers: operatorHeaders });
            expect(queue.statusCode, queue.body).toBe(200);
            const secrets = ['Redrawn while restricted.', second.contentBase64];
            for (const secret of secrets) expect(queue.body).not.toContain(secret);
            for (const headers of [outsiderHeaders, publisherHeaders]) {
                const refused = await app.inject({ url: detailUrl, headers });
                expect(refused.statusCode, refused.body).toBe(403);
                for (const secret of secrets) expect(refused.body).not.toContain(secret);
            }
            for (const url of [asset(second.key), asset(third.key)]) expectUnavailable(await app.inject({ url, headers: outsiderHeaders }));
            for (const url of [listing, `${listing}?listingDetails=1`, `${listing}/versions/${version}?listingDetails=1`, `${COMMUNITY_INDEX_HTTP_PATH_V1}/catalog.json`]) {
                const open = await app.inject({ url, headers: outsiderHeaders });
                for (const secret of secrets) expect(open.body).not.toContain(secret);
            }

            await expect(deleteAccountForErasure({ accountId: publisher.id })).resolves.toMatchObject({ status: 'deleted' });
            expect(await db.communityIndexListingMedia.count({ where: { listing: { slug } } })).toBe(0);
            const erased = await readReported();
            expect(erased).toMatchObject({ gallery: [], preview: { listingDetails: { markdownDescription: '', tags: [], galleryKeys: [] } } });
            expect(erased?.preview?.summary.publisher).toBeUndefined();
        }, { authentication: 'real' });
    });

    it.each([false, true])('preserves both gallery additions after refreshing the second save (reverse order %s)', async reverse => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: { publicKey: `gallery-replacement-${reverse}`, homeRole: 'owner' } });
        const headers = bearer(await createToken(publisher.id));
        const publication = pack(`gallery-replacement-${reverse}`);
        const listing = `${listings}/${publication.slug}`;
        const sand = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
        const [firstImage, secondImage] = reverse ? [sand, wave] : [wave, sand];
        const upload = (bytes: Buffer) => ({
            key: createHash('sha256').update(bytes).digest('hex'),
            mediaType: 'image/png',
            contentBase64: bytes.toString('base64'),
        });
        const first = upload(firstImage);
        const second = upload(secondImage);
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: listings, headers, payload: publication });
            expect(created.statusCode, created.body).toBe(201);
            const read = async () => {
                const response = await app.inject({ url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/mine?slug=${publication.slug}`, headers });
                expect(response.statusCode, response.body).toBe(200);
                return CommunityIndexMineV1Schema.parse(response.json()).listings[0]!;
            };
            const save = (payload: object) => app.inject({ method: 'PATCH', url: listing, headers, payload });
            const { galleryKeys: base } = await read();
            const accepted = await save({ expectedGalleryKeys: base, galleryKeys: [first.key], galleryMedia: [first] });
            expect(accepted.statusCode, accepted.body).toBe(200);
            expect(CommunityIndexListingUpdateReceiptV1Schema.parse(accepted.json())).toEqual({ slug: publication.slug });
            const draft = { galleryKeys: [second.key], galleryMedia: [second], tags: ['ink'], title: 'Updated pack' };
            const stale = await save({ ...draft, expectedGalleryKeys: base });
            expect(stale.statusCode, stale.body).toBe(409);
            expect(CommunityIndexActionErrorV1Schema.parse(stale.json())).toEqual({ error: 'gallery_changed' });
            const current = await read();
            expect(current).toMatchObject({ galleryKeys: [first.key], tags: publication.tags, title: publication.title });
            const retried = await save({ ...draft, expectedGalleryKeys: current.galleryKeys, galleryKeys: [...current.galleryKeys, second.key] });
            expect(retried.statusCode, retried.body).toBe(200);
            expect(await read()).toMatchObject({ galleryKeys: [first.key, second.key], tags: draft.tags, title: draft.title });
            expect((await app.inject(`${listing}/assets/${first.key}`)).rawPayload).toEqual(firstImage);
            expect((await app.inject(`${listing}/assets/${second.key}`)).rawPayload).toEqual(secondImage);
        }, { authentication: 'real' });
    });

    it('replays the same published gallery but refuses a different order or cover', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: { publicKey: 'listing-gallery-replay', homeRole: 'owner' } });
        const headers = bearer(await createToken(publisher.id));
        const publication = pack('listing-gallery-replay');
        const sand = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
        const galleryMedia = [wave, sand].map(bytes => ({ key: createHash('sha256').update(bytes).digest('hex'),
            mediaType: 'image/png', contentBase64: bytes.toString('base64') }));
        const first = galleryMedia[0]!.key, second = galleryMedia[1]!.key;
        const galleryKeys = [first, second];
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const publish = (keys: string[], cover: string | null) => app.inject({ method: 'POST', url: listings, headers,
                payload: { ...publication, galleryKeys: keys, cover, galleryMedia } });
            const created = await publish(galleryKeys, null);
            expect(created.statusCode, created.body).toBe(201);
            const retry = await publish(galleryKeys, first);
            expect(retry.statusCode, retry.body).toBe(201);
            expect(retry.json()).toEqual(created.json());
            const reordered = await publish([second, first], first);
            expect(reordered.statusCode, reordered.body).toBe(409);
            expect(reordered.json()).toEqual({ error: 'slug_taken' });
            const changedCover = await publish(galleryKeys, second);
            expect(changedCover.statusCode, changedCover.body).toBe(409);
            const current = await app.inject(`${listings}/${publication.slug}`);
            expect(CommunityIndexListingReadV1Schema.parse(current.json())).toMatchObject({ galleryKeys, cover: first });
        }, { authentication: 'real' });
    });

    it('replaces an old hand-typed gallery from My listings with a readable upload', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: { publicKey: 'listing-gallery-legacy', homeRole: 'owner' } });
        const headers = bearer(await createToken(publisher.id));
        const publication = pack('listing-gallery-legacy');
        const { slug, version } = publication;
        const listing = `${listings}/${slug}`;
        const key = createHash('sha256').update(wave).digest('hex');
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const created = await app.inject({ method: 'POST', url: listings, headers, payload: publication });
            expect(created.statusCode, created.body).toBe(201);
            // Old Index versions stored these references without any owned image bytes.
            await db.communityIndexListing.update({ where: { slug }, data: { galleryKeys: ['old-hand-typed-key'], cover: 'old-hand-typed-key' } });
            const readMine = async () => {
                const response = await app.inject({ url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/mine`, headers });
                return CommunityIndexMineV1Schema.parse(response.json()).listings.find(entry => entry.slug === slug)!;
            };
            const opened = await readMine();
            expect(opened).toMatchObject({ galleryKeys: [], cover: null });
            const publicListing = await app.inject(listing);
            expect(CommunityIndexListingReadV1Schema.parse(publicListing.json())).toMatchObject({ galleryKeys: [], cover: null });
            const saved = await app.inject({ method: 'PATCH', url: listing, headers,
                payload: { expectedGalleryKeys: opened.galleryKeys, galleryKeys: [...opened.galleryKeys, key], galleryMedia: [{ key, mediaType: 'image/png',
                    contentBase64: wave.toString('base64') }] } });
            expect(saved.statusCode, saved.body).toBe(200);
            expect(await readMine()).toMatchObject({ galleryKeys: [key], cover: key, versions: [{ version }] });
            const asset = `${listing}/assets/${key}`;
            const cached = await app.inject(asset);
            expect(cached.statusCode, cached.body).toBe(200);
            expect(cached.rawPayload).toEqual(wave);
            expect(cached.headers.etag).toBeDefined();
            const withdrawn = await app.inject({ method: 'DELETE', url: `${listing}/withdraw`, headers });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expectUnavailable(await app.inject({ url: asset, headers: { 'if-none-match': cached.headers.etag! } }));
        }, { authentication: 'real' });
    });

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

    it.each(['shared with', 'owned by'] as const)('serves only the pinned asset to a reader of a Plain Artifact pack %s the Team', async (relation) => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'false', HAPPIER_FEATURE_AUTH_EMAIL_PASSWORD__ENABLED: '1',
            HAPPIER_FEATURE_E2EE__KEYLESS_ACCOUNTS_ENABLED: '1', HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'optional' });
        const account = (role: string) => db.account.create({ data: { publicKey: `asset-private-${relation}-${role}`, encryptionMode: 'plain' } });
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
                    ...(relation === 'owned by' ? { owner: { kind: 'team', teamId: team.id } } : {}),
                } : { ...common, kind: 'update', expectedBodyVersion: 1 };
                const result = await app.inject({ method: 'POST', url: ARTIFACT_UPLOAD_PATH_V1,
                    headers: { ...ownerHeaders, 'content-type': ARTIFACT_UPLOAD_CONTENT_TYPE_V1 },
                    payload: Buffer.concat([Buffer.from(`${JSON.stringify(metadata)}\n`), bytes]),
                });
                expect(result.statusCode, result.body).toBe(200);
            };
            await upload(1, 'wave');
            await upload(2, 'v2-only');
            if (relation === 'shared with') {
                const granted = await app.inject({ method: 'PUT', url: `/v1/artifacts/${packId}/access/grants`, headers: ownerHeaders,
                    payload: { artifactId: packId, principal: { kind: 'team', teamId: team.id }, accessLevel: 'view' } });
                expect(granted.statusCode, granted.body).toBe(200);
            }
            expect(await db.artifact.findUniqueOrThrow({ where: { id: packId } }))
                .toMatchObject({ ownerTeamId: relation === 'owned by' ? team.id : null });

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
            // The Team asks for a certain sign-in: being a member alone no longer opens the picture.
            const evidence = [{ kind: 'home_method' as const, methodId: 'email_password' }];
            await db.accountIdentity.create({ data: { accountId: reader.id, provider: 'email', providerUserId: `${reader.id}@example.test`, profile: {} } });
            await db.accountPasswordCredential.create({ data: { accountId: reader.id, credential: { v: 1, kind: 'password_verifier',
                kdf: { ...PASSWORD_ENVELOPE_WRITER_PROFILE_V1, salt: "AAAAAAAAAAAAAAAAAAAAAA" }, authVerifier: { v: 1, hash: await hashPasswordMaterial(new TextEncoder().encode(`asset fixture ${reader.id}`)) } } } });
            await db.team.update({ where: { id: team.id }, data: { authenticationPolicy: { v: 1, mode: 'restricted', accepted: evidence } } });
            const signedIn = bearer(await auth.createToken(reader.id, undefined, { kind: 'account', authority: 'present_user', signIn: 'new', authenticationEvidence: evidence }));
            expectUnavailable(await app.inject({ url, headers: readerHeaders }));
            const admitted = await app.inject({ url, headers: signedIn });
            expect(admitted.statusCode, admitted.body).toBe(200);
            expect(admitted.rawPayload.equals(wave)).toBe(true);
            await db.teamMembership.delete({ where: { id: membership.id } });
            expectUnavailable(await app.inject({ url, headers: signedIn }));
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

            const remainingReport = await app.inject({ method: 'POST', url: `${listings}/${pinned.slug}/report`,
                payload: { kind: 'malware', details: 'Also investigate version 2' } });
            expect(remainingReport.statusCode, remainingReport.body).toBe(201);
            const purged = await app.inject({ method: 'POST', url: `${moderation}/purge`, headers,
                payload: { reason: 'legal removal', version: pinned.version } });
            expect(purged.statusCode, purged.body).toBe(200);
            expect(purged.json()).toEqual({ ok: true });
            for (const purged of [url, messageUrl]) expectUnavailable(await app.inject({ url: purged, headers: validators }));
            expect((await app.inject(storeAsset(pinned.slug, next.version, 'only-in-v2'))).statusCode).toBe(200);
            const replacement = await app.inject({ method: 'POST', url: `${listings}/${pinned.slug}/versions`, headers,
                payload: { version: pinned.version, payload: pinned.payload } });
            expect(replacement.statusCode, replacement.body).toBe(409);
            const listing = await app.inject(`${listings}/${pinned.slug}`);
            expect(listing.json().versions.map((row: { version: string }) => row.version)).toEqual([next.version]);
            expect((await db.communityIndexReport.findUniqueOrThrow({ where: { id: remainingReport.json().id } })).status).toBe('open');
            const withdrawn = await app.inject({ method: 'DELETE', url: `${listings}/${sibling.slug}/withdraw`, headers });
            expect(withdrawn.statusCode, withdrawn.body).toBe(200);
            expectUnavailable(await app.inject({ url: storeAsset(sibling.slug, sibling.version, 'other'), headers: validators }));
            const retained = await app.inject(messageAsset(sibling.slug, sibling.version, 'other'));
            expect(retained.statusCode, retained.body).toBe(200);
            expect(retained.rawPayload.equals(wave)).toBe(true);
            const purgedAfterWithdrawal = await app.inject({ method: 'POST',
                url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${sibling.slug}/purge`, headers,
                payload: { reason: 'legal removal of the withdrawn publication' } });
            expect(purgedAfterWithdrawal.statusCode, purgedAfterWithdrawal.body).toBe(200);
            expectUnavailable(await app.inject(messageAsset(sibling.slug, sibling.version, 'other')));
            expectUnavailable(await app.inject(messageAsset(pinned.slug, pinned.version, 'wave')));
            const restrictedAgain = await app.inject({ method: 'POST', url: `${moderation}/restrict`, headers,
                payload: { reason: 'safety review for version 2' } });
            expect(restrictedAgain.statusCode, restrictedAgain.body).toBe(200);
            const withdrawnWhileRestricted = await app.inject({ method: 'DELETE', url: `${listings}/${pinned.slug}/withdraw`, headers });
            expect(withdrawnWhileRestricted.statusCode, withdrawnWhileRestricted.body).toBe(200);
            expectUnavailable(await app.inject(messageAsset(pinned.slug, next.version, 'only-in-v2')));
        }, { authentication: 'real' });
    });

    it.each(['plain', 'e2ee'] as const)('purges published %s bytes through Home governance and keeps reports and appeals', async encryptionMode => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true', HAPPIER_FEATURE_SESSIONS__ENABLED: 'true', HAPPIER_FEATURE_SESSIONS_CONVERSATIONS__ENABLED: 'true' });
        const operator = await db.account.create({ data: { publicKey: `purge-operator-${encryptionMode}`, homeRole: 'owner', encryptionMode: 'plain' } });
        const publisher = await db.account.create({ data: { publicKey: `purge-publisher-${encryptionMode}`, encryptionMode } });
        const outsider = await db.account.create({ data: { publicKey: `purge-outsider-${encryptionMode}` } });
        const operatorHeaders = bearer(await createToken(operator.id));
        const publisherHeaders = bearer(await createToken(publisher.id));
        const publication = pack(`purge-${encryptionMode}`);
        const cover = createHash('sha256').update(wave).digest('hex');
        publication.galleryKeys = [cover];
        publication.cover = cover;
        publication.galleryMedia = [{ key: cover, mediaType: 'image/png', contentBase64: wave.toString('base64') }];
        const galleryUrl = `${listings}/${publication.slug}/assets/${cover}`;
        const url = messageAsset(publication.slug, publication.version, 'wave');
        const moderation = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${publication.slug}`;
        const usage = () => inReadSnapshot(async tx => (await readArtifactStorageUsageInTx(tx, publisher.id)).usedBytes);
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const before = await usage();
            const published = await app.inject({ method: 'POST', url: listings, headers: publisherHeaders, payload: publication });
            expect(published.statusCode, published.body).toBe(201);
            const stored = await db.communityIndexVersion.findFirstOrThrow({ where: { listing: { slug: publication.slug } } });
            expect((await usage()) - before, 'Publishing charges the exact version and gallery bytes').toBe(Number(stored.byteSize) + wave.length);
            const gallery = await app.inject(galleryUrl);
            expect(gallery.statusCode, gallery.body).toBe(200);
            expect(gallery.rawPayload.equals(wave)).toBe(true);
            const readable = await app.inject(url);
            expect(readable.statusCode, readable.body).toBe(200);
            expect(readable.rawPayload.equals(wave)).toBe(true);
            const validators = { 'if-none-match': readable.headers.etag! };
            const reference = makeRegistryAssetMessageReferenceV1({
                packId: publication.slug, assetId: 'wave', version: publication.version, label: 'Wave',
            });
            const content = { t: 'plain', v: { v: 1, parts: [{ t: 'reference', reference }] } };
            const posted = await app.inject({ method: 'POST', url: '/v1/discussions', headers: operatorHeaders, payload: {
                creationLocalId: randomUUID(), titleContent: { t: 'plain', v: { v: 1, title: 'Published sticker' } },
                firstMessage: { localId: randomUUID(), content, mentionedAccountIds: [] },
            } });
            expect(posted.statusCode, posted.body).toBe(200);
            const discussion = DiscussionCreateResponseV1Schema.parse(posted.json());
            expect(discussion.firstMessage.content).toEqual(content);
            const report = await app.inject({ method: 'POST', url: `${listings}/${publication.slug}/report`,
                payload: { kind: 'malware', details: 'Malicious published bytes' } });
            expect(report.statusCode, report.body).toBe(201);
            expect((await app.inject({ method: 'POST', url: `${moderation}/restrict`, headers: operatorHeaders,
                payload: { reason: 'investigation' } })).statusCode).toBe(200);
            const appeal = await app.inject({ method: 'POST', url: `${listings}/${publication.slug}/appeal`, headers: publisherHeaders,
                payload: { details: 'Publisher counter-notice' } });
            expect(appeal.statusCode, appeal.body).toBe(201);
            const refused = await app.inject({ method: 'POST', url: `${moderation}/purge`, headers: bearer(await createToken(outsider.id)),
                payload: { reason: 'not an operator' } });
            expect(refused.statusCode, refused.body).toBe(403);
            expect(refused.json()).toEqual({ error: 'home_governance_forbidden' });
            expect(await db.communityIndexVersion.findUnique({ where: { id: stored.id } })).not.toBeNull();
            const purged = await app.inject({ method: 'POST', url: `${moderation}/purge`, headers: operatorHeaders,
                payload: { reason: 'legal and abuse removal' } });
            expect(purged.statusCode, purged.body).toBe(200);
            expect(purged.json()).toEqual({ ok: true });
            expectUnavailable(await app.inject({ url, headers: validators }));
            expectUnavailable(await app.inject(storeAsset(publication.slug, publication.version, 'wave')));
            const reopened = await app.inject({ url: `/v1/discussions/${discussion.discussion.id}/messages`, headers: operatorHeaders });
            expect(reopened.statusCode, reopened.body).toBe(200);
            expect(DiscussionMessagesResponseV1Schema.parse(reopened.json()).messages[0]?.content).toEqual(content);
            const purgedVersion = await db.communityIndexVersion.findUniqueOrThrow({ where: { id: stored.id } });
            expect(purgedVersion.payloadBytes.byteLength).toBe(0);
            expect(purgedVersion).toMatchObject({ byteSize: 0n, changelog: '', assetPackMetadata: null });
            expect((await app.inject({ url: galleryUrl, headers: { 'if-none-match': gallery.headers.etag! } })).statusCode).toBe(404);
            expect(await usage()).toBe(before);
            const tombstone = await db.communityIndexListing.findUniqueOrThrow({ where: { slug: publication.slug } });
            expect(tombstone).toMatchObject({ title: '', summary: '', markdownDescription: '', publisherByline: '', publisherAccountId: null,
                galleryKeys: [], tags: [], cover: null, category: null, license: '' });
            expect(await db.communityIndexListingMedia.count({ where: { listingId: tombstone.id } })).toBe(0);
            const records = await db.communityIndexReport.findMany({ where: { listingId: tombstone.id }, orderBy: { createdAt: 'asc' } });
            expect(records.map(row => ({ id: row.id, details: row.details, status: row.status }))).toEqual([
                { id: report.json().id, details: 'Malicious published bytes', status: 'resolved' },
                { id: appeal.json().id, details: 'Publisher counter-notice', status: 'resolved' },
            ]);
            const audit = await db.homeAdministrationEvent.findFirstOrThrow({ where: { targetId: tombstone.id, action: 'community_index.listing.purged' } });
            expect(audit.actorAccountId).toBe(operator.id);
            expect(audit.summary).toMatchObject({ slug: publication.slug, reason: 'legal and abuse removal' });
            expect((await app.inject({ method: 'POST', url: `${moderation}/restore`, headers: operatorHeaders,
                payload: { reason: 'cannot restore deleted bytes' } })).statusCode).toBe(404);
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

            const newer = pack(erasedPack.slug, 'second-wave', '2.0.0');
            const republished = await app.inject({
                method: 'POST', url: `${listings}/${erasedPack.slug}/versions`, headers: publisherHeaders,
                payload: { version: newer.version, payload: newer.payload, changelog: 'Second wave' },
            });
            expect(republished.statusCode, republished.body).toBe(201);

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

            const detailUrl = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/reports?reportId=${encodeURIComponent(reportRes.json().id)}&compareVersion=${erasedPack.version}`;
            const deniedDetail = await app.inject({ url: detailUrl, headers: reporterHeaders });
            expect(deniedDetail.statusCode, deniedDetail.body).toBe(403);
            const detail = await app.inject({ url: detailUrl, headers: operatorHeaders });
            expect(detail.statusCode, detail.body).toBe(200);
            const { listing } = CommunityIndexReportsV1Schema.parse(detail.json());
            expect(listing).toMatchObject({
                status: 'erased',
                preview: { summary: { title: erasedPack.slug, version: newer.version }, payload: newer.payload },
                comparison: { summary: { title: erasedPack.slug, version: erasedPack.version }, payload: erasedPack.payload },
            });
            expect(listing?.preview?.summary.publisher).toBeUndefined();
            expect(listing?.comparison?.summary.publisher).toBeUndefined();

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

            const restrictedDetail = await app.inject({ url: detailUrl, headers: operatorHeaders });
            expect(restrictedDetail.statusCode, restrictedDetail.body).toBe(200);
            expect(CommunityIndexReportsV1Schema.parse(restrictedDetail.json()).listing).toMatchObject({
                status: 'restricted', preview: { summary: { title: erasedPack.slug, version: newer.version } },
                history: { items: expect.arrayContaining([expect.objectContaining({
                    action: 'community_index.listing.restricted',
                    summary: { slug: erasedPack.slug, reason: 'legal takedown' },
                })]) },
            });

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

            const purge = await app.inject({
                method: 'POST', url: `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${erasedPack.slug}/purge`,
                headers: operatorHeaders, payload: { reason: 'Remove retained test versions' },
            });
            expect(purge.statusCode, purge.body).toBe(200);
            const purgedDetail = await app.inject({ url: detailUrl, headers: operatorHeaders });
            expect(purgedDetail.statusCode, purgedDetail.body).toBe(200);
            expect(CommunityIndexReportsV1Schema.parse(purgedDetail.json()).listing).toMatchObject({
                status: 'purged', preview: null, comparison: null, versions: [],
            });
            expectUnavailable(await app.inject(messageAsset(erasedPack.slug, erasedPack.version, 'wave')));
        }, { authentication: 'real' });
    });

    it('decodes only the requested pack member and revalidates it without reading the pack again', async () => {
        harness.resetEnv({ HAPPIER_FEATURE_COMMUNITY_INDEX__ENABLED: 'true' });
        const publisher = await db.account.create({ data: { publicKey: 'asset-warm-304', homeRole: 'owner' } });
        const headers = bearer(await createToken(publisher.id));
        const spark = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN4sKABAARkAgEV0Nz7AAAAAElFTkSuQmCC', 'base64');
        const multiMemberPack: CommunityIndexPublishInputV1 = {
            ...pack('warm-pack', 'wave', '1.0.0'),
            payload: {
                kind: 'asset',
                version: '1.0.0',
                itemType: 'sticker',
                items: [
                    { id: 'wave', label: 'Wave', mediaType: 'image/png', contentBase64: wave.toString('base64') },
                    { id: 'spark', label: 'Spark', mediaType: 'image/png', contentBase64: spark.toString('base64') },
                ],
            },
        };
        const waveUrl = storeAsset(multiMemberPack.slug, multiMemberPack.version, 'wave');
        const sparkUrl = storeAsset(multiMemberPack.slug, multiMemberPack.version, 'spark');
        const missingUrl = storeAsset(multiMemberPack.slug, multiMemberPack.version, 'does-not-exist');
        const moderation = `${COMMUNITY_INDEX_HTTP_PATH_V1}/operator/listings/${multiMemberPack.slug}`;
        await withAuthenticatedTestApp(registerRoutes, async app => {
            const published = await app.inject({ method: 'POST', url: listings, headers, payload: multiMemberPack });
            expect(published.statusCode, published.body).toBe(201);

            const observeRead = async <T>(fn: () => Promise<T>) => {
                let payloadByteReads = 0;
                const stop = observeSqliteRequests({
                    before: ({ args }) => {
                        if (JSON.stringify(args).includes('"payloadBytes":true')) payloadByteReads += 1;
                    },
                });
                const parseSpy = vi.spyOn(JSON, 'parse');
                const nativeDecoder = Uint8Array as typeof Uint8Array & { fromBase64?: (input: string) => Uint8Array };
                const nativeSpy = nativeDecoder.fromBase64 ? vi.spyOn(nativeDecoder, 'fromBase64') : undefined;
                const bufferSpy = vi.spyOn(Buffer, 'from');
                try {
                    const result = await fn();
                    const memberInputs = multiMemberPack.payload.kind === 'asset'
                        ? multiMemberPack.payload.items.map(item => item.contentBase64) : [];
                    const decodedMembers = (nativeSpy?.mock.calls ?? bufferSpy.mock.calls)
                        .map(([value]) => value).filter(value => memberInputs.includes(String(value)));
                    return { result, payloadByteReads, jsonParseCalls: parseSpy.mock.calls.length, decodedMembers };
                } finally {
                    bufferSpy.mockRestore();
                    nativeSpy?.mockRestore();
                    parseSpy.mockRestore();
                    stop();
                }
            };

            const cold = await observeRead(() => app.inject(waveUrl));
            expect(cold.result.statusCode, cold.result.body).toBe(200);
            expect(cold.result.rawPayload.equals(wave)).toBe(true);
            expect(cold.payloadByteReads).toBe(1);
            expect(cold.decodedMembers).toEqual([wave.toString('base64')]);
            const etag = cold.result.headers.etag!;
            expect(etag).toBeTypeOf('string');

            const second = await observeRead(() => app.inject({ url: sparkUrl, headers: { 'if-none-match': etag } }));
            expect(second.result.statusCode, second.result.body).toBe(200);
            expect(second.result.rawPayload.equals(spark)).toBe(true);
            expect(second.payloadByteReads).toBe(1);
            expect(second.decodedMembers).toEqual([spark.toString('base64')]);

            const warmHit = await observeRead(() => app.inject({ url: waveUrl, headers: { 'if-none-match': etag } }));
            expect(warmHit.result.statusCode).toBe(304);
            expect(warmHit.result.headers.etag).toBe(etag);
            expect(warmHit.payloadByteReads).toBe(0);
            expect(warmHit.jsonParseCalls).toBe(0);

            const warmMissing = await observeRead(() => app.inject({ url: missingUrl, headers: { 'if-none-match': '*' } }));
            expectUnavailable(warmMissing.result);
            expect(warmMissing.decodedMembers).toEqual([]);

            expect((await app.inject({ method: 'POST', url: `${moderation}/restrict`, headers, payload: { reason: 'review' } })).statusCode).toBe(200);
            const restrictedWarm = await observeRead(() => app.inject({ url: waveUrl, headers: { 'if-none-match': etag } }));
            expectUnavailable(restrictedWarm.result);
            expect(restrictedWarm.payloadByteReads).toBe(0);

            expect((await app.inject({ method: 'POST', url: `${moderation}/restore`, headers, payload: { reason: 'cleared' } })).statusCode).toBe(200);
            const restoredWarm = await observeRead(() => app.inject({ url: waveUrl, headers: { 'if-none-match': etag } }));
            expect(restoredWarm.result.statusCode).toBe(304);
            expect(restoredWarm.payloadByteReads).toBe(0);
            expect(restoredWarm.jsonParseCalls).toBe(0);
        }, { authentication: 'real' });
    });
});
