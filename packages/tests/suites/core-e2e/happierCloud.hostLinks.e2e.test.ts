import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { request as requestHttp } from 'node:http';
import { Readable } from 'node:stream';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
    ARTIFACT_PLAIN_DATA_KEY_MARKER,
    FeaturesResponseSchema,
    decodeBase64,
    decodePlainArtifactStoredContent,
    encodeBase64,
    encodePlainArtifactStoredContent,
    openSessionDataKeyBundleV0,
    readServerEnabledBit,
    readSessionDataKeyBundleV0,
} from '@happier-dev/protocol';
import { updateArtifactPublicReviewSettingsV1, type ArtifactPublicLinkIssuedV1 } from '@happier-dev/protocol/actions/executor/artifactPublicLinkActions';
import { AccountEncryptionCurrentnessResponseSchema } from '@happier-dev/protocol/account/encryptionMode';
import { AccountSelfProfileV1Schema } from '@happier-dev/protocol/account/profile';
import { ArtifactCreateHttpResponseV1Schema, ArtifactHttpReadV1Schema } from '@happier-dev/protocol/artifacts/artifactAccessV1';
import { ArtifactQuotaExceededV1Schema, ArtifactStorageUsageV1Schema } from '@happier-dev/protocol/artifacts/artifactActionsV1';
import { ArtifactBlobReadResponseV1Schema } from '@happier-dev/protocol/artifacts/artifactBinaryV1';
import { DESIGN_PREVIEW_ARTIFACT_KIND_V1, DESIGN_WORK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { AccountPqEnrollmentMutationResponseV1Schema, enrollAccountFromRecoverySecretV1 } from '@happier-dev/protocol/crypto/accountPqEnrollment';
import { StoredContentPublicShareReadResponseV1Schema } from '@happier-dev/protocol/sharing/storedContentPublicShareV1';
import { z } from 'zod';

import { createDesignPackageAssetV1, DESIGN_PACKAGE_MIME_V1, encodeDesignPackageV1,
    type DesignPackageAssetV1 } from '../../../plugins/design/src/artifacts/designPackageV1';
import { compilePublishedDesignPreviewHtmlV1, freezePublishedDesignArtifactV1 } from '../../../plugins/design/src/artifacts/publishedDesignContentV1';
import { createPublicShareReviewClient, readPublicShareGuestSecret } from '../../../../apps/server/sources/app/api/routes/share/publicShareReviewClient';
import { loadPublicShareViewerContent } from '../../../../apps/server/sources/app/api/routes/share/publicShareViewerClient';
import { createTestAccountRecoveryAuth, createTestAuth, type TestAuth, type TestSigningAuth } from '../../src/testkit/auth';
import { fetchJson } from '../../src/testkit/http';
import { reserveAvailablePort } from '../../src/testkit/network/reserveAvailablePort';
import { startServerLight, type StartedServer } from '../../src/testkit/process/serverLight';
import { createServerLightDatabaseClient } from '../../src/testkit/process/serverLightDatabase';
import { createRunDirs } from '../../src/testkit/runDir';

const run = createRunDirs({ runLabel: 'happier-cloud-host-links' });
const sourceIdentity = 'srv_cloud_link_source_e2e';
const cloudIdentity = 'srv_cloud_link_destination_e2e';
const cloudArtifactLimitBytes = 8_192;

function accountHeaders(auth: TestSigningAuth) {
    return { Authorization: `Bearer ${auth.token}`, 'Content-Type': 'application/json' };
}

async function readProfile(home: StartedServer, auth: TestSigningAuth) {
    const response = await fetchJson<unknown>(`${home.baseUrl}/v1/account/profile`, {
        headers: accountHeaders(auth),
    });
    expect(response.status).toBe(200);
    return AccountSelfProfileV1Schema.parse(response.data);
}

async function advertisesCloudLinkHosting(home: StartedServer) {
    const response = await fetchJson<unknown>(`${home.baseUrl}/v1/features`);
    expect(response.status).toBe(200);
    return readServerEnabledBit(FeaturesResponseSchema.parse(response.data), 'happierCloud.hostLinks');
}

async function enrollCloudAccount(home: StartedServer, auth: TestAuth, accountId: string) {
    const authorized = await createTestAccountRecoveryAuth(home.baseUrl, auth);
    await enrollAccountFromRecoverySecretV1({
        homeId: cloudIdentity,
        accountId,
        recoverySecret: auth.accountSigningSeed,
        randomBytes,
        credentialIsCurrent: async () => true,
        async mutate(body) {
            const response = await fetchJson<unknown>(`${home.baseUrl}/v1/account/encryption`, {
                method: 'PATCH', headers: accountHeaders(authorized), body: JSON.stringify(body),
            });
            expect(response.status).toBe(200);
            return AccountPqEnrollmentMutationResponseV1Schema.parse(response.data);
        },
    });
    const response = await fetchJson<unknown>(`${home.baseUrl}/v1/account/encryption/currentness`, {
        headers: accountHeaders(auth),
    });
    expect(response.status).toBe(200);
    const currentness = AccountEncryptionCurrentnessResponseSchema.parse(response.data);
    expect(currentness.mode).toBe('e2ee');
    return currentness;
}

async function connectCloudAccount(home: StartedServer, auth: TestAuth) {
    vi.stubEnv('EXPO_PUBLIC_HAPPY_STORAGE_SCOPE', `host_links_${randomUUID()}`);
    const [{ accountDirectoryAuthClient }, { probeServerFeaturesAtUrl }, { setAccountServiceEndpoint }] = await Promise.all([
        import('../../../../apps/ui/sources/auth/accountDirectory/accountDirectoryAuthClient'),
        import('../../../../apps/ui/sources/sync/api/capabilities/serverFeaturesClient'),
        import('../../../../apps/ui/sources/sync/domains/server/serverProfiles'),
    ]);
    const endpointUrl = home.baseUrl;
    const snapshot = await probeServerFeaturesAtUrl({ endpointUrl, force: true });
    if (snapshot.status !== 'ready') throw new Error('Cloud Account Service is unreachable during fixture setup');
    await accountDirectoryAuthClient.loginWithKey({
        action: 'login', endpointUrl, endpointServerIdentityId: cloudIdentity, canonicalServerUrl: endpointUrl,
        secret: auth.accountSigningSeed, verifiedServerFeaturesSnapshot: snapshot,
    });
    await setAccountServiceEndpoint({ url: endpointUrl, serverIdentityId: cloudIdentity, source: 'user' });
}

function freezeSourcePreview(text: string, image?: DesignPackageAssetV1, font?: DesignPackageAssetV1) {
    const header = { kind: DESIGN_WORK_ARTIFACT_KIND_V1 };
    const snapshot = JSON.stringify({
        v: 1, kind: DESIGN_WORK_ARTIFACT_KIND_V1, roots: ['frame'],
        nodes: { frame: { kind: 'frame', title: 'Review', children: [] } },
        viewports: [], themeModes: [], assets: image ? [image.assetId] : [],
        designSystem: { serverId: sourceIdentity, artifactId: 'private-source-system', bodyVersion: 1 },
        frames: { frame: { frameId: 'frame', frameRevision: 1, styles: {}, stylesheet: '', layerTree: {
            roots: image ? ['headline', 'image'] : ['headline'],
            nodes: {
                headline: { kind: 'element', namespace: 'html', tag: 'h1', children: ['headline-text'], attributes: {},
                    styles: font ? { 'font-family': 'Review Sans, sans-serif' } : {} },
                'headline-text': { kind: 'text', text },
                ...(image ? { image: { kind: 'element', namespace: 'html', tag: 'img', children: [],
                    attributes: { alt: 'Sample image' }, styles: {}, assetId: image.assetId } } : {}),
            },
        } } },
    });
    return image && font
        ? freezePublishedDesignArtifactV1('designTemplate', { header, body: { mime: DESIGN_PACKAGE_MIME_V1 } },
            encodeDesignPackageV1({ snapshot, assets: [image, font], fontFaces: [{ family: 'Review Sans', assetId: font.assetId }] }))
        : freezePublishedDesignArtifactV1('designTemplate', { header, body: snapshot });
}

async function storePlainPreview(home: StartedServer, auth: TestSigningAuth, input: Readonly<{ title: string; text: string }>) {
    const id = randomUUID();
    const header = { v: 1 as const, kind: DESIGN_PREVIEW_ARTIFACT_KIND_V1, title: input.title };
    const body = new TextDecoder().decode(freezeSourcePreview(input.text));
    const url = `${home.baseUrl}/v1/artifacts`;
    const headers = accountHeaders(auth);
    const created = await fetchJson<unknown>(url, {
        method: 'POST', headers, body: JSON.stringify({ id, header: encodePlainArtifactStoredContent(header),
            body: encodePlainArtifactStoredContent({ body }), dataEncryptionKey: ARTIFACT_PLAIN_DATA_KEY_MARKER }),
    });
    expect(created.status).toBe(200);
    expect(ArtifactCreateHttpResponseV1Schema.parse(created.data)).toMatchObject({ id, encryptionMode: 'plain' });
    const read = await fetchJson<unknown>(`${url}/${id}`, { headers });
    expect(read.status).toBe(200);
    const preview = ArtifactHttpReadV1Schema.parse(read.data);
    expect(preview.encryptionMode).toBe('plain');
    expect(decodePlainArtifactStoredContent(preview.header)).toEqual(header);
    expect(decodePlainArtifactStoredContent(preview.body)).toEqual({ body });
    return { id, header, body, storageMode: 'plain' as const, ownerAccountId: preview.ownerAccountId, bodyVersion: preview.bodyVersion };
}

async function readArtifactBlob(home: StartedServer, auth: TestSigningAuth, artifactId: string, blobId: string) {
    const result = await fetchJson<unknown>(`${home.baseUrl}/v1/artifacts/${artifactId}/blobs/${blobId}`, { headers: accountHeaders(auth) });
    expect(result.status).toBe(200);
    return ArtifactBlobReadResponseV1Schema.parse(result.data).content;
}

async function updatePlainPreviewWithImage(home: StartedServer, auth: TestSigningAuth,
    preview: Awaited<ReturnType<typeof storePlainPreview>>, text: string) {
    const image = createDesignPackageAssetV1('image/png', decodeBase64(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/l2YAAAAASUVORK5CYII='));
    const font = createDesignPackageAssetV1('font/woff2',
        await readFile(new URL('../../../../apps/website/public/fonts/ibm-plex-mono-ramp.woff2', import.meta.url)));
    const bytes = freezeSourcePreview(text, image, font);
    const blobId = randomUUID();
    const body = { blobId, sizeBytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), mime: DESIGN_PACKAGE_MIME_V1 };
    const url = `${home.baseUrl}/v1/artifacts/${preview.id}`;
    const headers = accountHeaders(auth);
    const changed = await fetchJson<unknown>(`${url}/content/binary`, {
        method: 'POST', headers, body: JSON.stringify({
            expectedBodyVersion: preview.bodyVersion, body: encodePlainArtifactStoredContent({ body }),
            blob: { blobId, content: { t: 'plain', v: encodeBase64(bytes) } },
        }),
    });
    expect(changed.status).toBe(200);
    expect(changed.data).toMatchObject({ success: true });
    const read = await fetchJson<unknown>(url, { headers });
    expect(read.status).toBe(200);
    const stored = ArtifactHttpReadV1Schema.parse(read.data);
    expect(decodePlainArtifactStoredContent(stored.body)).toEqual({ body });
    const storedBlob = await readArtifactBlob(home, auth, preview.id, blobId);
    if (storedBlob.t !== 'plain') throw new Error('Plain Home stored an encrypted Design package');
    expect(storedBlob.v).toBe(encodeBase64(bytes));
    return { ...preview, body, bodyVersion: stored.bodyVersion, binary: decodeBase64(storedBlob.v) };
}

function createGuestFetch(cloud: StartedServer, viewerOrigin: string): typeof fetch {
    return async (input, init) => {
        const request = new Request(input, init);
        const url = new URL(request.url);
        expect(url.origin).toBe(viewerOrigin);
        expect(url.hash === '').toBe(true);
        expect(request.headers.has('authorization')).toBe(false);
        expect(request.headers.has('cookie')).toBe(false);
        const body = request.body ? Buffer.from(await request.arrayBuffer()) : undefined;
        // Connect to the fixture's loopback port with the issued viewer hostname for real origin admission.
        return await new Promise<Response>((resolve, reject) => {
            const upstream = requestHttp(new URL(url.pathname + url.search, cloud.baseUrl), {
                method: request.method,
                headers: { ...Object.fromEntries(request.headers), host: url.host },
                signal: request.signal,
            }, response => {
                const headers = new Headers();
                for (const [name, values] of Object.entries(response.headersDistinct)) {
                    for (const value of values ?? []) headers.append(name, value);
                }
                resolve(new Response(Readable.toWeb(response), { status: response.statusCode, headers }));
            });
            upstream.once('error', reject);
            upstream.end(body);
        });
    };
}

async function readRawCloudPublication(cloud: StartedServer, artifactId: string) {
    if (!cloud.databaseUrl) throw new Error('Cloud fixture database URL unavailable');
    const database = await createServerLightDatabaseClient('sqlite', cloud.databaseUrl);
    try {
        const stored = await database.$queryRawUnsafe(`
            SELECT artifact.accountId, artifact.header, artifact.body, artifact.provenance,
                   blob.id AS blobId, blob.encryptionMode AS blobEncryptionMode,
                   share.createdByUserId, discussion.ownerAccountId AS discussionOwnerAccountId,
                   discussion.encryptionMode, json(discussion.titleContent) AS titleContent,
                   comment.id AS commentId, json(comment.content) AS commentContent,
                   json(comment.publicReviewEmail) AS guestEmail
            FROM Artifact artifact
            JOIN ArtifactBlob blob ON blob.id = artifact.currentBlobId AND blob.artifactId = artifact.id
            JOIN PublicSessionShare share ON share.artifactId = artifact.id
            JOIN Discussion discussion ON discussion.id = share.reviewDiscussionId
            JOIN DiscussionMessage comment ON comment.discussionId = discussion.id
            WHERE artifact.id = ?`, artifactId);
        return z.tuple([z.object({
            accountId: z.string(), header: z.instanceof(Uint8Array), body: z.instanceof(Uint8Array), provenance: z.null(),
            blobId: z.uuid(), blobEncryptionMode: z.string(),
            createdByUserId: z.string(), discussionOwnerAccountId: z.string(), encryptionMode: z.string(),
            titleContent: z.string(), commentId: z.string(), commentContent: z.string(), guestEmail: z.null(),
        })]).parse(stored)[0];
    } finally {
        await database.$disconnect();
    }
}

async function readCloudStorageUsage(cloud: StartedServer, auth: TestAuth) {
    const response = await fetchJson<unknown>(`${cloud.baseUrl}/v1/artifacts/storage/usage`, { headers: accountHeaders(auth) });
    expect(response.status).toBe(200);
    return ArtifactStorageUsageV1Schema.parse(response.data);
}

describe('Happier Cloud Link hosting across real Homes', () => {
    let source: StartedServer | undefined;
    let cloud: StartedServer | undefined;
    let sourceAuth: TestSigningAuth;
    let cloudAuth: TestAuth;

    beforeAll(async () => {
        source = await startServerLight({
            testDir: run.testDir('plain-source'),
            dbProvider: 'sqlite',
            extraEnv: {
                HAPPIER_SERVER_IDENTITY_ID: sourceIdentity,
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'plaintext_only',
                HAPPIER_FEATURE_HAPPIER_CLOUD_HOST_LINKS__ENABLED: undefined,
            },
        });
        const cloudPort = await reserveAvailablePort();
        cloud = await startServerLight({
            testDir: run.testDir('cloud-destination'),
            dbProvider: 'sqlite',
            port: cloudPort,
            extraEnv: {
                HAPPIER_SERVER_IDENTITY_ID: cloudIdentity,
                HAPPIER_AUTH_SIGN_IN_SERVICE_MODE: 'self',
                HAPPIER_CANONICAL_SERVER_URL: `http://127.0.0.1:${cloudPort}`,
                HAPPIER_PUBLIC_SERVER_URL: `http://127.0.0.1:${cloudPort}`,
                HAPPIER_FEATURE_AUTH_LOGIN__KEY_CHALLENGE_ENABLED: '1',
                HAPPIER_FEATURE_ENCRYPTION__STORAGE_POLICY: 'required_e2ee',
                HAPPIER_FEATURE_HAPPIER_CLOUD_HOST_LINKS__ENABLED: '1',
                HAPPIER_FEATURE_LOCAL_SERVICES_PREVIEW__HOST_ORIGIN_DOMAIN: 'localhost',
                HAPPIER_FEATURE_LOCAL_SERVICES_PUBLIC_PREVIEW__ALLOW_TEST_RATE_LIMIT_CHECKER: '1',
                HAPPIER_ARTIFACT_ACCOUNT_LIMIT_BYTES: String(cloudArtifactLimitBytes),
            },
        });
        sourceAuth = await createTestAuth(source.baseUrl, { allowPlain: true });
        cloudAuth = await createTestAuth(cloud.baseUrl);
    });

    afterAll(async () => {
        vi.unstubAllEnvs();
        const failures = (await Promise.allSettled([source?.stop(), cloud?.stop()]))
            .flatMap(result => result.status === 'rejected' ? [result.reason] : []);
        if (failures.length > 0) throw new AggregateError(failures, 'Two-Home fixture cleanup failed');
    });

    it('serves two independent Accounts and advertises Link hosting only when enabled', async () => {
        if (!source || !cloud) throw new Error('Two-Home fixture unavailable');
        expect(source.databaseUrl).toContain('file:');
        expect(cloud.databaseUrl).toContain('file:');
        expect(source.databaseUrl).not.toBe(cloud.databaseUrl);
        const [sourceAccount, cloudAccount] = await Promise.all([
            readProfile(source, sourceAuth),
            readProfile(cloud, cloudAuth),
        ]);
        expect(sourceAccount.id).not.toBe(cloudAccount.id);
        expect('accountMachineKey' in sourceAuth).toBe(false);
        expect(await advertisesCloudLinkHosting(cloud)).toBe(true);
        expect(await advertisesCloudLinkHosting(source)).toBe(false);
    });

    it('publishes, updates and revokes an encrypted Design link using a separate Cloud Account', async () => {
        if (!source || !cloud) throw new Error('Two-Home fixture unavailable');
        const [sourceAccount, cloudAccount] = await Promise.all([readProfile(source, sourceAuth), readProfile(cloud, cloudAuth)]);
        const title = 'Homepage draft in review';
        const initialHeadline = 'Design ready for review';
        const [preview, currentness] = await Promise.all([
            storePlainPreview(source, sourceAuth, { title, text: initialHeadline }),
            enrollCloudAccount(cloud, cloudAuth, cloudAccount.id),
        ]);
        expect(preview.ownerAccountId).toBe(sourceAccount.id);
        expect(currentness.recipientEnvelopeReadiness).toMatchObject({ status: 'available' });
        await connectCloudAccount(cloud, cloudAuth);
        const { publishFrozenDesignToCloud, readPublishedDesignPreviewOnCloud, resolveDesignCloudPreviewDestination, updateFrozenDesignOnCloud } =
            await import('../../../../apps/ui/sources/sync/api/accountDirectory/designCloudPreviewPublicLink');
        const destination = await resolveDesignCloudPreviewDestination();
        expect(destination).toEqual({ endpoint: cloud.baseUrl, serverIdentityId: cloudIdentity, accountId: cloudAccount.id });
        const { createAccountServiceDesignPreviewPublicationClient } =
            await import('../../../../apps/ui/sources/sync/api/accountDirectory/accountServiceDesignPreviewPublicationClient');
        const client = createAccountServiceDesignPreviewPublicationClient(destination);
        const artifactId = preview.id;
        const issuedLinks: ArtifactPublicLinkIssuedV1[] = [];
        const published = await publishFrozenDesignToCloud({ client, artifactId, source: preview, options: { commentMode: 'off' },
            onIssued: link => issuedLinks.push(link) });
        const [issued] = issuedLinks;
        if (!issued) throw new Error('Cloud publication did not issue a guest link');
        expect(published.publicShare.subject).toEqual({ kind: 'artifact', id: artifactId });
        const publication = await client.read(artifactId);
        expect(publication?.publicShare.id).toBe(published.publicShare.id);
        if (!publication) throw new Error('Published Cloud link unavailable');
        expect(publication.publicShare.commentMode).toBe('off');
        const target = { artifactId, shareId: publication.publicShare.id };
        const openedReview = await updateArtifactPublicReviewSettingsV1(target, {
            randomBytes, resolveOwnerSealRecipient: client.resolveOwnerRecipient,
            resolveReviewLinkMaterial: async () => ({ lookupId: issued.lookupId, secret: issued.secret }),
        }, activation => client.update(target, { commentMode: 'open', ...(activation ? { activation } : {}) }));
        expect(openedReview.publicShare).toMatchObject({ id: publication.publicShare.id, commentMode: 'open' });
        if (!URL.canParse(published.url)) throw new Error('Cloud publication issued an invalid guest URL');
        const location = new URL(published.url);
        expect(location.origin).toBe(publication.viewerOrigin);
        expect(location.hostname.endsWith('.localhost')).toBe(true);
        expect(location.port).toBe(new URL(cloud.baseUrl).port);
        const fetchGuest = createGuestFetch(cloud, location.origin);
        const landing = await fetchGuest(new URL(location.pathname, location.origin));
        expect(landing.status, landing.status === 200 ? undefined : await landing.clone().text()).toBe(200);
        expect((await landing.text()).includes(issued.secret)).toBe(false);
        const guestSecret = readPublicShareGuestSecret(null, issued.lookupId, randomBytes);
        const assertGuestPreview = async (headline: string, bodyVersion: number, expectedPackage?: Uint8Array) => {
            let openedBodyVersion: number | undefined;
            const opened = await loadPublicShareViewerContent({ location, guestSecret: () => guestSecret,
                async fetch(input, init) {
                    const response = await fetchGuest(input, init);
                    if (response.ok) {
                        const { content } = StoredContentPublicShareReadResponseV1Schema.parse(await response.clone().json());
                        if (content.kind === 'artifact') openedBodyVersion = content.bodyVersion;
                    }
                    return response;
                } });
            if (opened.status !== 'ready' || !opened.review || !opened.artifact?.body) {
                throw new Error(`Guest could not open the Design review (${opened.status})`);
            }
            expect(opened.encrypted).toBe(true);
            expect(opened.artifact.header).toEqual(preview.header);
            expect(openedBodyVersion).toBe(bodyVersion);
            const { body, header } = opened.artifact;
            let html: string | null;
            if (body.kind === 'binary') {
                expect(body.mime).toBe(DESIGN_PACKAGE_MIME_V1);
                expect(body.bytes).toEqual(expectedPackage);
                html = compilePublishedDesignPreviewHtmlV1({ header, body: { mime: body.mime } }, body.bytes);
                expect(html).toContain('data:image/png;base64,');
            } else {
                expect(expectedPackage).toBeUndefined();
                html = compilePublishedDesignPreviewHtmlV1({ header, body: body.text });
            }
            expect(html).toContain(`${headline}</h1>`);
            expect(opened.review.open.email.mode).toBe('hidden');
            return createPublicShareReviewClient({ origin: location.origin, ...opened.review, review: opened.review.open,
                encrypted: true, fetch: fetchGuest, randomBytes });
        };

        const guest = await assertGuestPreview(initialHeadline, publication.bodyVersion);
        const comment = { name: 'Guest reviewer', text: 'Adjust the headline', email: 'reviewer@example.test',
            pins: [{ frameId: 'frame', nodeId: 'headline', x: 0.25, y: 0.5 }] };
        const posted = await guest.post(comment);
        if (!posted.ok) throw new Error(`Guest comment refused (${posted.failure})`);
        expect(posted.value.opened).toEqual({ name: comment.name, text: comment.text, pins: comment.pins });

        const privateDraft = await updatePlainPreviewWithImage(source, sourceAuth, preview, 'Private draft '.repeat(2_000));
        expect(privateDraft.bodyVersion).toBeGreaterThan(preview.bodyVersion);
        await assertGuestPreview(initialHeadline, publication.bodyVersion);
        await expect(updateFrozenDesignOnCloud({ client, artifactId, shareId: publication.publicShare.id, source: privateDraft }))
            .rejects.toMatchObject({ code: 'quota_exceeded', status: 413 });
        expect(await client.read(artifactId)).toMatchObject({ publicShare: { id: publication.publicShare.id }, bodyVersion: publication.bodyVersion });
        await assertGuestPreview(initialHeadline, publication.bodyVersion);

        const revisedHeadline = 'Design approved for launch #';
        const revised = await updatePlainPreviewWithImage(source, sourceAuth, privateDraft, revisedHeadline);
        const updated = await updateFrozenDesignOnCloud({ client, artifactId, shareId: publication.publicShare.id, source: revised });
        expect(updated.publicShare.id).toBe(publication.publicShare.id);
        expect(updated.viewerOrigin).toBe(publication.viewerOrigin);
        expect(updated.bodyVersion).toBe(publication.bodyVersion + 1);
        const beforeOwnerPreview = await client.read(artifactId);
        await expect(client.read(artifactId, undefined, { previewBodyVersion: updated.bodyVersion }))
            .resolves.toMatchObject({ blob: { content: { t: 'encrypted' } } });
        const publishedPreview = await readPublishedDesignPreviewOnCloud({ client, artifactId, shareId: target.shareId,
            bodyVersion: updated.bodyVersion });
        expect(publishedPreview.artifact.bodyVersion).toBe(updated.bodyVersion);
        expect(publishedPreview.binaryBytes).toEqual(revised.binary);
        const ownerHtml = compilePublishedDesignPreviewHtmlV1({ header: publishedPreview.artifact.rawHeader,
            body: publishedPreview.artifact.body }, publishedPreview.binaryBytes);
        expect(ownerHtml).toContain(`${revisedHeadline}</h1>`);
        expect(ownerHtml).toContain('data:image/png;base64,');
        expect(ownerHtml).toContain('data:font/woff2;base64,');
        expect((await client.read(artifactId))?.publicShare.useCount).toBe(beforeOwnerPreview?.publicShare.useCount);
        await expect(readPublishedDesignPreviewOnCloud({ client, artifactId, shareId: target.shareId,
            bodyVersion: publication.bodyVersion })).rejects.toMatchObject({ code: 'version-mismatch', status: 409 });
        const returningGuest = await assertGuestPreview(revisedHeadline, updated.bodyVersion, revised.binary);
        const comments = await returningGuest.list();
        if (!comments.ok) throw new Error(`Guest comments unavailable (${comments.failure})`);
        expect(comments.value.comments).toMatchObject([{ id: posted.value.id, mine: true, opened: { text: comment.text, pins: comment.pins } }]);
        const ownerReview = await client.readReview({ artifactId, shareId: publication.publicShare.id });
        expect(ownerReview.comments.map(value => ({ id: value.id, kind: value.content.t, emailPresent: value.email !== undefined })))
            .toEqual([{ id: posted.value.id, kind: 'encrypted', emailPresent: false }]);
        const [ownerComment] = ownerReview.comments;
        if (ownerComment?.content.t !== 'encrypted' || !updated.discussionDataEncryptionKey) {
            throw new Error('Cloud Account did not receive an encrypted comment and its owner key envelope');
        }
        const reviewKey = await client.openDataKey(updated.discussionDataEncryptionKey, 'discussion');
        if (!reviewKey) throw new Error('Cloud Account could not open its review key');
        try {
            const opened = await openSessionDataKeyBundleV0(decodeBase64(ownerComment.content.c), reviewKey);
            expect(opened).toMatchObject({ status: 'authenticated', value: {
                parts: [{ t: 'text', text: comment.text }], publicReview: { name: comment.name, pin: comment.pins[0] },
            } });
        } finally {
            reviewKey.fill(0);
        }

        const row = await readRawCloudPublication(cloud, artifactId);
        expect(row.accountId).toBe(cloudAccount.id);
        expect(row.createdByUserId).toBe(cloudAccount.id);
        expect(row.discussionOwnerAccountId).toBe(cloudAccount.id);
        expect(row.encryptionMode).toBe('e2ee');
        expect(row.blobEncryptionMode).toBe('e2ee');
        expect(row.blobId).not.toBe(revised.body.blobId);
        expect(row.commentId).toBe(posted.value.id);
        expect(readSessionDataKeyBundleV0(row.header).status).toBe('ready');
        expect(readSessionDataKeyBundleV0(row.body).status).toBe('ready');
        expect(JSON.parse(row.titleContent)).toMatchObject({ t: 'encrypted' });
        expect(JSON.parse(row.commentContent)).toMatchObject({ t: 'encrypted' });
        expect(row.guestEmail).toBeNull();
        const storedBlob = await readArtifactBlob(cloud, cloudAuth, artifactId, row.blobId);
        if (storedBlob.t !== 'encrypted') throw new Error('Cloud stored a cleartext Design package');
        const blobBytes = decodeBase64(storedBlob.c);
        expect(readSessionDataKeyBundleV0(blobBytes).status).toBe('ready');
        const storedBytes = Buffer.concat([row.header, row.body, Buffer.from(row.titleContent), Buffer.from(row.commentContent), blobBytes]);
        for (const privateValue of [title, initialHeadline, revisedHeadline, sourceAccount.id, preview.id,
            sourceIdentity, 'private-source-system', issued.secret, comment.name, comment.text, comment.email]) {
            expect(storedBytes.includes(privateValue)).toBe(false);
        }

        const usage = await readCloudStorageUsage(cloud, cloudAuth);
        expect(usage.limitBytes).toBe(cloudArtifactLimitBytes);
        expect(usage.usedBytes).toBeGreaterThan(0);
        const largePreview = await storePlainPreview(source, sourceAuth, { title: 'Large review', text: 'x'.repeat(5_000) });
        const refusal = await publishFrozenDesignToCloud({ client, artifactId: largePreview.id, source: largePreview, options: {} }).then(
            () => { throw new Error('Cloud Account accepted an over-budget Design publication'); },
            (error: unknown) => z.object({ code: z.string(), status: z.number(), details: ArtifactQuotaExceededV1Schema }).parse(error),
        );
        expect(refusal).toMatchObject({ code: 'quota_exceeded', status: 413,
            details: { error: 'quota_exceeded', budget: 'account', limitBytes: cloudArtifactLimitBytes } });
        expect(refusal.details.usedBytes).toBeGreaterThan(cloudArtifactLimitBytes);
        expect(refusal.details.usedBytes - usage.usedBytes).toBeLessThan(cloudArtifactLimitBytes);
        expect(await client.read(largePreview.id)).toBeNull();
        expect((await readCloudStorageUsage(cloud, cloudAuth)).usedBytes).toBe(usage.usedBytes);

        const { createAccountDirectoryClient } = await import('../../../../apps/ui/sources/sync/api/accountDirectory/accountDirectoryClient');
        const directory = createAccountDirectoryClient(destination);
        const { CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1 } =
            await import('@happier-dev/protocol/sharing/storedContentPublicShareV1');
        const previousPublication = `${CLOUD_DESIGN_PREVIEW_PUBLICATIONS_PATH_V1}/${artifactId}/${randomUUID()}`;
        const staleSettings = await directory.requestResponse(previousPublication, {
            method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ commentMode: 'off' }),
        });
        expect(staleSettings.status).toBe(404);
        expect(await staleSettings.json()).toEqual({ error: 'public_share_unavailable' });
        const staleRevoke = await directory.requestResponse(previousPublication, { method: 'DELETE' });
        expect(staleRevoke.status).toBe(404);
        expect(await staleRevoke.json()).toEqual({ error: 'public_share_unavailable' });
        expect((await client.read(artifactId))?.publicShare).toMatchObject({ id: publication.publicShare.id, commentMode: 'open' });
        expect(await client.revoke({ artifactId, shareId: publication.publicShare.id })).toEqual({ success: true });
        expect(await loadPublicShareViewerContent({ location, fetch: fetchGuest, guestSecret: () => guestSecret }))
            .toEqual({ status: 'unavailable' });
        expect(await client.read(artifactId)).toBeNull();

        const outagePreview = await storePlainPreview(source, sourceAuth, { title: 'Review during outage', text: initialHeadline });
        const outage = await publishFrozenDesignToCloud({ client, artifactId: outagePreview.id, source: outagePreview, options: {} });
        const outageTarget = { artifactId: outagePreview.id, shareId: outage.publicShare.id };
        await cloud.stop();
        cloud = undefined;
        const unreachable = { code: 'cloud_link_destination_unreachable' };
        await expect(client.read(outagePreview.id)).rejects.toMatchObject(unreachable);
        await expect(client.update(outageTarget, { commentMode: 'off' })).rejects.toMatchObject(unreachable);
        await expect(client.revoke(outageTarget)).rejects.toMatchObject(unreachable);
        expect((await readProfile(source, sourceAuth)).id).toBe(sourceAccount.id);
    });
});
