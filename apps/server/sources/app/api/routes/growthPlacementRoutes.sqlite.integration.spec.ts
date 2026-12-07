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
import { GROWTH_MEDIA_DELIVERY_PATH } from '@/app/growth/growthMediaDelivery';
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
        expect(foreignCredential.statusCode, foreignCredential.body).toBe(403);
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

it('exchanges Google OAuth on Home and refreshes a consented Cloud Search Console secret', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
    const token = await createAccountTokenForTests(owner.id, { kind: 'account', authority: 'present_user' });
    const strangerToken = await createAccountTokenForTests(stranger.id, { kind: 'account', authority: 'present_user' });
    const client = { clientId: 'home-gsc-web', clientSecret: 'home-only-gsc-secret' };
    harness.resetEnv({ HAPPIER_GSC_OAUTH_WEB_CLIENT: JSON.stringify(client) });
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    await store.createPlacement(siteId, { kind: 'cloud' });
    async function saveSecret(consented: boolean) {
        const resourceId = randomUUID();
        await db.savedSecretResource.create({ data: {
            id: resourceId, ownerAccountId: owner.id, displayName: 'Google Search Console', kind: 'token', revision: 1,
            encryptionMode: 'plain', storedContent: encodeSensitiveContentForAtRestStorage({
                contentMode: 'plain', keyPath: ['storage', 'saved_secret_resource', resourceId, 'v1'],
                content: { t: 'plain', v: { v: 1, name: 'Google Search Console', kind: 'token',
                    value: JSON.stringify({ type: 'oauth', clientId: client.clientId, refreshToken: 'refresh-gsc' }),
                    hostedWorkerConsents: consented ? [{ service: 'always_on', purpose: 'growth_gsc_sync' }] : [],
                } }, contentSchema: SavedSecretResourceStoredContentV1Schema,
            }),
        } });
        return { resourceId, revision: 1 };
    }
    const secret = await saveSecret(true);
    const unconsented = await saveSecret(false);
    const today = new Date().toISOString().slice(0, 10);
    const provider = vi.fn<typeof fetch>(async (url, init) => {
        if (String(url) === 'https://oauth2.googleapis.com/token') {
            const form = Object.fromEntries(new URLSearchParams(init?.body as string));
            expect(form.client_secret).toBe(client.clientSecret);
            if (form.grant_type === 'authorization_code') return Response.json({ access_token: 'code-access',
                refresh_token: 'refresh-gsc', token_type: 'Bearer', expires_in: 3600,
                scope: 'https://www.googleapis.com/auth/webmasters.readonly' });
            expect(form).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'refresh-gsc' });
            return Response.json({ access_token: 'hosted-access', token_type: 'Bearer', expires_in: 3600 });
        }
        expect(new Headers(init?.headers).get('authorization')).toBe('Bearer hosted-access');
        const { dimensions } = JSON.parse(new TextDecoder().decode(init?.body as Uint8Array));
        return Response.json({ rows: [{ keys: [dimensions[0] === 'date' ? today : 'growth'],
            clicks: 1, impressions: 2, ctr: 0.5, position: 1 }] });
    });
    vi.stubGlobal('fetch', provider);
    const worker = startGrowthWorker({ env: { HAPPIER_PLANS__CONFIG: JSON.stringify({ v: 1, graceDays: 30,
        supporter: null, plans: [{ id: 'pro', name: 'Pro', limits: { sessionRetentionDays: null,
            subagentRetentionDays: null, toolOutputRetentionDays: null, pinnedSessions: null,
            artifactStorageBytes: null, growthGscSyncsPerMonth: 31 },
            prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [] },
    }) } });
    const bearer = (value: string) => ({ authorization: `Bearer ${value}` });
    const exchange = (value: string, clientId = client.clientId) => app.inject({ method: 'POST',
        url: '/v1/connect/qualified/oauth/token', headers: bearer(value), payload: { service: {
            pluginId: 'happier.seo', localId: 'gsc' }, modeId: 'oauth', clientId,
            grant: { kind: 'authorizationCode', code: 'code', verifier: 'verifier',
                redirectUri: 'https://worker.example/oauth/connected-account/callback' } } });
    const sync = (value: string, selected = secret) => app.inject({ method: 'POST',
        url: `/v1/growth/sites/${siteId}/gsc-sync`, headers: bearer(value),
        payload: { gscProperty: 'sc-domain:example.com', secret: selected } });
    try {
        expect((await exchange('')).statusCode).toBe(401);
        expect((await exchange(token, 'other-client')).statusCode).toBe(403);
        expect((await exchange(token)).json()).toMatchObject({ accessToken: 'code-access', refreshToken: 'refresh-gsc' });
        expect((await sync(strangerToken)).statusCode).toBe(409);
        expect((await sync(token, unconsented)).json()).toEqual({ ok: false, error: 'hosted_worker_use_not_allowed' });
        const synced = await sync(token);
        expect(synced.statusCode, synced.body).toBe(200);
        expect(synced.json()).toMatchObject({ ok: true, dailyRows: 1 });
    } finally {
        await worker.stop();
        vi.unstubAllGlobals();
        harness.resetEnv();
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
    const read = (token?: string) => app.inject({
        method: 'GET', url: `/v1/growth/sites/${siteId}/placement`,
        headers: token ? { authorization: `Bearer ${token}` } : undefined,
    });
    expect((await read()).statusCode).toBe(401);
    expect((await read(strangerToken)).json()).toEqual({ placement: null });
    expect((await read(ownerToken)).json()).toEqual({ placement: { revision: 1, placement: machine } });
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
    expect((await read(ownerToken)).json()).toEqual({ placement: { revision: 3, placement: cloud } });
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

it('serves admitted encrypted media through the DB-backed ingress and refuses revoked or expired capabilities', async () => {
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
            purpose: 'artifact',
            suite: 'legacy',
            dataKey: key, recipientPublicKey: owner.contentPublicKey!, randomBytes,
        }),
        blob: { blobId, content: { t: 'encrypted', c: encodeBase64(ciphertext) } },
    });
    expect(written).toMatchObject({ ok: true });

    const automation = await db.automation.create({ data: {
        accountId: owner.id, name: 'Scheduled Social post', templateCiphertext: 'sealed',
    } });
    const trigger = await db.automationTrigger.create({ data: {
        automationId: automation.id, kind: 'schedule', scheduleKind: 'once', revision: 1,
        nextRunAt: new Date(), scheduledAt: new Date(),
    } });
    const admittedBinding = async (accountId = owner.id) => {
        const dueAt = new Date();
        const occurrenceKey = randomUUID();
        const run = await db.automationRun.create({ data: {
            accountId, automationId: automation.id, state: 'claimed', attempt: 1, revision: 1,
            triggerId: trigger.id, causeKind: 'trigger', causeTriggerKind: 'schedule', causeTriggerRevision: 1,
            causeOccurredAt: dueAt, causeScheduledFor: dueAt, occurrenceKey,
            scheduledAt: dueAt, dueAt, claimedAt: dueAt, leaseExpiresAt: new Date(Date.now() + 60_000),
        } });
        return { requesterAccountId: accountId, ownerAccountId: owner.id, teamId: null, occurrenceId: occurrenceKey,
            jobId: run.id, attempt: 1, artifactId, revision: 1, blobId,
            recipientKeyId: 'growth-worker', provider: 'instagram' } as const;
    };
    const binding = await admittedBinding();
    const media = { binding, mime: 'image/jpeg', sha256, sizeBytes: plaintext.length, storedSizeBytes: ciphertext.length };
    const service = startHostedGrowthMediaDelivery();
    const separateApi = fastify({ logger: false });
    registerGrowthMediaDeliveryRoute(separateApi, startHostedGrowthMediaDelivery().delivery);
    const get = (url: URL) => separateApi.inject({ method: 'GET', url: url.pathname + url.search });
    const signal = new AbortController().signal;
    try {
        const occurrence = new AbortController();
        const grant = await service.issueGrowthMediaDeliveryGrant({ media, key, signal,
            occurrenceSignal: occurrence.signal });
        expect(grant).not.toBeNull();
        const url = new URL(grant!.url);
        expect(url.origin).toBe('https://worker.example');
        expect(url.pathname).toBe(GROWTH_MEDIA_DELIVERY_PATH);
        const fetched = await get(url);
        expect(fetched.statusCode).toBe(200);
        expect(fetched.rawPayload).toEqual(plaintext);
        await grant!.revoke();
        expect((await get(url)).statusCode).toBe(404);

        const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
        expect(await service.issueGrowthMediaDeliveryGrant({ media: { ...media,
            binding: { ...binding, requesterAccountId: stranger.id } }, key, signal,
            occurrenceSignal: new AbortController().signal })).toBeNull();

        const revised = await service.issueGrowthMediaDeliveryGrant({ media: { ...media,
            binding: { ...binding, revision: binding.revision + 1 } }, key, signal,
            occurrenceSignal: new AbortController().signal });
        expect(revised).not.toBeNull();
        expect((await get(new URL(revised!.url))).statusCode).toBe(404);
        await revised!.revoke();

        const expiring = await service.issueGrowthMediaDeliveryGrant({ media, key, signal,
            occurrenceSignal: new AbortController().signal });
        expect(expiring).not.toBeNull();
        const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 5 * 60_000);
        try { expect((await get(new URL(expiring!.url))).statusCode).toBe(410); }
        finally { clock.mockRestore(); }
        await expiring!.revoke();
        expect((await separateApi.inject({
            url: GROWTH_MEDIA_DELIVERY_PATH + '?capability=' + randomBytes(32).toString('base64url'),
        })).statusCode).toBe(404);
    } finally { await separateApi.close(); }
});
