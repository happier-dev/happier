import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import fastifyRateLimit from '@fastify/rate-limit';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { encodeBase64 } from 'privacy-kit';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { registerApiRoutes } from '@/app/api/api';
import { registerGrowthMediaDeliveryRoute } from '@/app/api/routes/growthMediaDelivery';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { registerAuthEmailApplicationLinkTarget } from '@/app/auth/email/resolveAuthEmailDelivery';
import { GROWTH_MEDIA_DELIVERY_PATH, type GrowthMediaBinding } from '@/app/growth/growthMediaDelivery';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { encodeSensitiveContentForAtRestStorage } from '@/app/encryption/sensitiveContentAtRestStorage';
import { SavedSecretResourceStoredContentV1Schema } from '@happier-dev/protocol/account/settings/savedSecretResourceContentV1';
import { startHostedGrowthMediaDelivery } from '@/app/growth/hostedGrowthMediaDelivery';
import { runHostedGrowthJob, startGrowthWorker } from '@/app/workers/growthWorker';
import { db } from '@/storage/db';
import { createSignedAccountContentBinding } from '@/testkit/accountEncryption';
import { createAccountTokenForTests, createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';

let harness: LightSqliteHarness;
const app = fastify({ logger: false }).withTypeProvider<ZodTypeProvider>();

beforeAll(async () => {
    harness = await createLightSqliteHarness({
        tempDirPrefix: 'happier-growth-api-', initAuth: true, initEncrypt: true, initFiles: true,
        env: {
            HAPPIER_PUBLIC_SERVER_URL: 'https://worker.example',
            HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES: '4096',
            HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES: '4096',
            HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES: '1',
            HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT: '8',
        },
    });
    await app.register(fastifyRateLimit, resolveApiRateLimitPluginOptions(process.env));
    enableSchemaValidation(app);
    enableAuthentication(app);
    registerApiRoutes(app);
    await app.ready();
}, 120_000);

afterAll(async () => {
    await app.close();
    registerAuthEmailApplicationLinkTarget(null);
    await harness?.close();
});

it('syncs Cloud Search Console through the admitted worker, reads stored rows, and refuses quota and Machine placement', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    const resourceId = randomUUID();
    const privateKey = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    await db.savedSecretResource.create({ data: {
        id: resourceId, ownerAccountId: owner.id, displayName: 'GSC', kind: 'token', revision: 1,
        encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({
            contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
            content: { t: 'plain', v: { v: 1, name: 'GSC', kind: 'token',
                value: JSON.stringify({ client_email: 'search@example.com', private_key: privateKey }),
                hostedWorkerConsents: [{ service: 'always_on', purpose: 'growth_gsc_sync' }],
            } }, contentSchema: SavedSecretResourceStoredContentV1Schema,
        }),
    } });
    const today = new Date().toISOString().slice(0, 10);
    let tokenExchanges = 0;
    const provider = vi.fn<typeof fetch>(async (url, init) => {
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            tokenExchanges += 1;
            return Response.json({ access_token: 'test-gsc-token' });
        }
        expect(String(url)).toContain('/searchAnalytics/query');
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer test-gsc-token');
        const { dimensions } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
        if (tokenExchanges !== 1 && tokenExchanges !== 3 && dimensions[0] === 'date') {
            throw new Error('A repeated property sync must resume after the final day');
        }
        return Response.json({ rows: dimensions[0] === 'date'
            ? [{ keys: [today], clicks: 4, impressions: 10, ctr: 0.4, position: 2 }]
            : [{ keys: [dimensions[0] === 'query' ? `happier-${tokenExchanges}` : `https://example.com/${tokenExchanges}`], clicks: 4,
                impressions: 10, ctr: 0.4, position: 2 }] });
    });
    vi.stubGlobal('fetch', provider);
    const worker = startGrowthWorker({ env: { HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30,
        supporter: null, plans: [{ id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
            pinnedSessions: null, artifactStorageBytes: null, growthGscSyncsPerMonth: 31,
        }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    }) } });
    const body = { gscProperty: 'sc-domain:example.com', secret: { resourceId, revision: 1 } };
    const sync = (target: string, bearer: string, payload = body) => app.inject({ method: 'POST', url: `/v1/growth/sites/${target}/gsc-sync`,
        headers: { authorization: `Bearer ${bearer}` }, payload });
    const read = (bearer: string) => app.inject({ method: 'GET', url: `/v1/growth/sites/${siteId}/gsc-rows?kind=gscDay&take=10`,
        headers: { authorization: `Bearer ${bearer}` } });
    try {
        expect((await sync(siteId, strangerToken)).statusCode).toBe(409);
        const synced = await sync(siteId, token);
        expect(synced.statusCode, synced.body).toBe(200);
        expect((await read(token)).json()).toMatchObject({ rows: [{ kind: 'gscDay', value: { clicks: 4 } }] });
        const dimensions = () => app.inject({ method: 'GET',
            url: `/v1/growth/sites/${siteId}/gsc-rows?kind=gscDimension&take=10`,
            headers: { authorization: `Bearer ${token}` } });
        expect((await dimensions()).json().rows).toHaveLength(2);
        expect((await sync(siteId, token)).statusCode).toBe(200);
        const refreshed = (await dimensions()).json().rows;
        expect(refreshed).toHaveLength(2);
        expect(refreshed).toEqual(expect.arrayContaining([
            expect.objectContaining({ value: expect.objectContaining({ key: 'happier-2' }) }),
        ]));
        expect((await sync(siteId, token, { ...body, gscProperty: 'sc-domain:other.example' })).statusCode).toBe(200);
        expect((await dimensions()).json().rows).toHaveLength(4);
        expect((await sync(siteId, token)).statusCode).toBe(200);
        expect((await dimensions()).json().rows).toHaveLength(4);
        expect((await read(strangerToken)).statusCode).toBe(409);
        const strangerSite = randomUUID();
        await createHostedGrowthStore(stranger.id).createPlacement(strangerSite, { kind: 'cloud' });
        const foreignCredential = await sync(strangerSite, strangerToken);
        expect(foreignCredential.statusCode).toBe(403);
        expect(foreignCredential.json()).toEqual({ ok: false, error: 'binding_not_found' });
        const bucket = await db.hostedUsageBucket.findFirstOrThrow({ where: { ownerId: owner.id, metric: 'growth_gsc_syncs' } });
        expect(bucket).toMatchObject({ reserved: 0, settled: 4 });
        await db.hostedUsageBucket.update({ where: { ownerKind_ownerId_period_metric: {
            ownerKind: bucket.ownerKind, ownerId: bucket.ownerId, period: bucket.period, metric: bucket.metric,
        } }, data: { settled: 31 } });
        const callsBeforeExhaustion = provider.mock.calls.length;
        expect((await sync(siteId, token)).statusCode).toBe(429);
        expect(provider).toHaveBeenCalledTimes(callsBeforeExhaustion);
        const machineId = randomUUID();
        await store.createPlacement(machineId, { kind: 'machine', machineId: 'machine-1' });
        expect((await sync(machineId, token)).statusCode).toBe(409);
    } finally {
        await worker.stop();
        vi.unstubAllGlobals();
    }
});

it('authenticates and completes revision-bound moves in both directions for the site owner', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const tokenOptions = { kind: 'account', authority: 'present_user' } as const;
    const ownerToken = await createAccountTokenForTests(owner.id, tokenOptions);
    const strangerToken = await createAccountTokenForTests(stranger.id, tokenOptions);
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const machine = { kind: 'machine', machineId: 'original' } as const;
    await db.machine.create({ data: { id: machine.machineId, accountId: owner.id, metadata: 'test' } });
    const foreign = await db.machine.create({ data: { id: randomUUID(), accountId: stranger.id, metadata: 'test' } });
    const cloud = { kind: 'cloud' } as const;
    await store.createPlacement(siteId, machine);
    const post = (payload: object, token?: string) => app.inject({
        method: 'POST', url: `/v1/growth/sites/${siteId}/placement`, payload,
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    const toCloud = { revision: 1, destination: cloud };
    expect((await post(toCloud)).statusCode).toBe(401);
    expect((await post(toCloud, strangerToken)).statusCode).toBe(409);
    expect((await post({ ...toCloud, revision: '1' }, ownerToken)).statusCode).toBe(400);
    expect((await post(toCloud, ownerToken)).json()).toMatchObject({
        ok: true, revision: 2, placement: { kind: 'moving', imported: false },
    });
    const rows = [{ kind: 'finding', id: 'check-1', value: { code: 'missing_title' } }];
    const cloudImport = { ...toCloud, transfer: { kind: 'cloud', revision: 2, rows } };
    expect((await post(cloudImport, strangerToken)).statusCode).toBe(409);
    expect((await post(cloudImport, ownerToken)).json()).toEqual({ ok: true, revision: 3, placement: cloud });
    expect(await store.listSiteRows(siteId, 'finding', { take: 10 })).toEqual(rows);

    const toMachine = { revision: 3, destination: machine };
    for (const kind of ['machine', 'cloud']) {
        const refused = await post({ ...toMachine, destination: { kind, machineId: foreign.id } }, ownerToken);
        expect(refused.statusCode).toBe(404);
        expect(refused.json()).toEqual({ ok: false, error: 'machine_not_found' });
    }
    expect(await store.readPlacement(siteId)).toEqual({ revision: 3, placement: cloud });
    expect((await post({ ...toMachine, revision: 2 }, ownerToken)).statusCode).toBe(409);
    expect((await post(toMachine, ownerToken)).json()).toMatchObject({
        ok: true, revision: 4, placement: { kind: 'moving', imported: false },
    });
    expect((await post({ ...toMachine, transfer: { kind: 'machine', revision: 2 } }, ownerToken)).statusCode).toBe(409);
    const machineImport = { ...toMachine, transfer: { kind: 'machine', revision: 4 } };
    const complete = await post(machineImport, ownerToken);
    expect(complete.statusCode).toBe(200);
    expect(complete.json()).toEqual({ ok: true, revision: 5, placement: machine });
    expect((await post(machineImport, ownerToken)).json()).toEqual(complete.json());
    expect((await post({ ...machineImport, transfer: { kind: 'machine', revision: 2 } }, ownerToken)).statusCode).toBe(409);
    expect(await store.readPlacement(siteId)).toEqual({ revision: 5, placement: machine });
});

it('serves a Growth worker’s encrypted media through a separate API instance and refuses revoked or expired capabilities', async () => {
    expect(app.hasRoute({ method: 'GET', url: GROWTH_MEDIA_DELIVERY_PATH })).toBe(true);
    const owner = await db.account.create({ data: { encryptionMode: 'e2ee', ...createSignedAccountContentBinding() } });
    const key = randomBytes(32);
    const plaintext = Buffer.from('scheduled media');
    const ciphertext = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(plaintext, key));
    const artifactId = randomUUID();
    const blobId = randomUUID();
    const sha256 = createHash('sha256').update(plaintext).digest('hex');
    const written = await createArtifact({
        actorUserId: owner.id, artifactId, header: Uint8Array.of(2, 0, 3), body: Uint8Array.of(2, 0, 4),
        dataEncryptionKey: sealEncryptedDataKeyEnvelopeV1({
            dataKey: key, recipientPublicKey: owner.contentPublicKey!, randomBytes,
        }),
        blob: { blobId, content: { t: 'encrypted', c: encodeBase64(ciphertext) } },
    });
    expect(written).toMatchObject({ ok: true });

    const binding = {
        requesterAccountId: owner.id, teamId: null, occurrenceId: randomUUID(), jobId: randomUUID(), attempt: 1,
        artifactId, revision: 1, blobId, recipientKeyId: 'growth-worker', provider: 'instagram',
    } as const;
    const media = { binding, mime: 'image/jpeg', sha256, sizeBytes: plaintext.length, storedSizeBytes: ciphertext.length };
    const worker = startGrowthWorker();
    const separateApi = fastify({ logger: false });
    registerGrowthMediaDeliveryRoute(separateApi, startHostedGrowthMediaDelivery().delivery);
    const attachment = { type: 'image/jpeg', name: 'image.jpg', bytes: plaintext } as const;
    const identity = { id: 'publisher', handle: 'publisher', displayName: 'Publisher', profileUrl: 'https://social.example/publisher' };
    const get = (url: URL) => separateApi.inject({ method: 'GET', url: url.pathname + url.search });
    const occurrence = new AbortController();
    const publish = (
        selected: GrowthMediaBinding,
        occurrenceSignal: AbortSignal,
        fetchMedia: (url: URL) => Promise<void>,
    ) => runHostedGrowthJob({
        kind: 'social_publish',
        provider: 'instagram', grant: JSON.stringify({ identity, token: 'test-token' }),
        parts: [{ text: 'Scheduled post', media: [attachment] }],
        admittedMedia: new Map([[attachment, { media: { ...media, binding: selected }, key }]]),
        signal: new AbortController().signal, occurrenceSignal,
        http: {
            // Replace only the vendor HTTP boundary. The adapter supplies the URL in its real request.
            async request(request) {
                const endpoint = new URL(request.url).pathname.split('/').at(-1);
                let result: object;
                switch (endpoint) {
                    case 'content_publishing_limit':
                        result = { data: [{ quota_usage: 1, config: { quota_total: 100 } }] };
                        break;
                    case 'media': {
                        const url = new URL(new URLSearchParams(String(request.body)).get('image_url')!);
                        expect(url.origin).toBe('https://worker.example');
                        expect(url.pathname).toBe(GROWTH_MEDIA_DELIVERY_PATH);
                        await fetchMedia(url);
                        result = { id: 'container' };
                        break;
                    }
                    case 'container': result = { status_code: 'FINISHED' }; break;
                    case 'media_publish': result = { id: 'post' }; break;
                    case 'post': result = { permalink: 'https://social.example/post' }; break;
                    default: throw new Error('Unplanned vendor request');
                }
                return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(result)), finalUrl: request.url };
            },
        },
    });

    try {
        let issued: URL | undefined;
        const published = await publish(binding, occurrence.signal, async url => {
            issued = url;
            expect((await get(url)).rawPayload).toEqual(plaintext);
        });
        expect(published).toMatchObject({ ok: true, value: { status: 'published' } });
        expect((await get(issued!)).statusCode).toBe(404);
        expect((await publish({ ...binding, attempt: 2 }, occurrence.signal, async () => {
            throw new Error('A retry must not issue a second grant for the same occurrence and blob');
        }))).toEqual({ ok: false, error: 'media_delivery_unavailable' });

        const expiredScope = new AbortController();
        await expect(publish({ ...binding, occurrenceId: randomUUID() }, expiredScope.signal, async url => {
            const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
            try {
                expect((await get(url)).statusCode).toBe(410);
            } finally {
                clock.mockRestore();
            }
        })).resolves.toMatchObject({ ok: true, value: { status: 'published' } });

        let failed: URL | undefined;
        let failedFetchStatus: number | undefined;
        const failedScope = new AbortController();
        await expect(publish({ ...binding, occurrenceId: randomUUID() }, failedScope.signal, async url => {
            failed = url;
            failedFetchStatus = (await get(url)).statusCode;
            throw new Error('Vendor connection closed');
        })).resolves.toMatchObject({ ok: false });
        expect(failedFetchStatus).toBe(200);
        expect((await get(failed!)).statusCode).toBe(404);

        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        for (const substitution of [{ requesterAccountId: stranger.id }, { revision: binding.revision + 1 }]) {
            const scope = new AbortController();
            await expect(publish({ ...binding, ...substitution, occurrenceId: randomUUID() }, scope.signal, async url => {
                expect((await get(url)).statusCode).toBe(404);
            })).resolves.toMatchObject({ ok: true, value: { status: 'published' } });
        }
        expect((await separateApi.inject({
            url: GROWTH_MEDIA_DELIVERY_PATH + '?capability=' + randomBytes(32).toString('base64url'),
        })).statusCode).toBe(404);
    } finally {
        await worker.stop();
        await separateApi.close();
    }
});
