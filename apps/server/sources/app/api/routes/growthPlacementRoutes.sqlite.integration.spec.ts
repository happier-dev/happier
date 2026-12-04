import { createHash, randomBytes, randomUUID } from 'node:crypto';
import fastifyRateLimit from '@fastify/rate-limit';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { encodeBase64 } from 'privacy-kit';
import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { sealEncryptedDataKeyEnvelopeV1 } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeV1';

import { registerApiRoutes } from '@/app/api/api';
import { enableAuthentication } from '@/app/api/utils/enableAuthentication';
import { resolveApiRateLimitPluginOptions } from '@/app/api/utils/apiRateLimitPolicy';
import { enableSchemaValidation } from '@/app/api/utils/enableSchemaValidation';
import { createArtifact } from '@/app/artifacts/artifactWriteService';
import { registerAuthEmailApplicationLinkTarget } from '@/app/auth/email/resolveAuthEmailDelivery';
import { GROWTH_MEDIA_DELIVERY_PATH } from '@/app/growth/growthMediaDelivery';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { issueGrowthMediaDeliveryGrant } from '@/app/workers/growthWorker';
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

it('authenticates and completes revision-bound moves in both directions for the site owner', async () => {
    const owner = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain' } });
    const tokenOptions = { kind: 'account', authority: 'present_user' } as const;
    const ownerToken = await createAccountTokenForTests(owner.id, tokenOptions);
    const strangerToken = await createAccountTokenForTests(stranger.id, tokenOptions);
    const store = createHostedGrowthStore(owner.id);
    const siteId = randomUUID();
    const machine = { kind: 'machine', machineId: 'original' } as const;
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

it('reads an encrypted Artifact through the production media route and refuses inactive capabilities', async () => {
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
    const active = new AbortController();
    const occurrence = new AbortController();
    const issued = await issueGrowthMediaDeliveryGrant({ media, key, signal: active.signal, occurrenceSignal: occurrence.signal });
    expect(issued).toMatch(/^https:\/\/worker\.example\/v1\/growth\/media-delivery\?/);
    const { pathname, search } = new URL(issued!);
    const get = () => app.inject({ method: 'GET', url: pathname + search });
    expect((await get()).rawPayload).toEqual(plaintext);
    active.abort();
    expect((await get()).statusCode).toBe(410);
    await expect(issueGrowthMediaDeliveryGrant({
        media: { ...media, binding: { ...binding, attempt: 2 } }, key,
        signal: occurrence.signal, occurrenceSignal: occurrence.signal,
    })).resolves.toBeNull();
    occurrence.abort();

    const expiry = new AbortController();
    const expiring = new URL((await issueGrowthMediaDeliveryGrant({
        media: { ...media, binding: { ...binding, occurrenceId: randomUUID() } }, key,
        signal: expiry.signal, occurrenceSignal: expiry.signal,
    }))!);
    const now = Date.now();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(now + 5 * 60_000);
    try {
        expect((await app.inject({ url: expiring.pathname + expiring.search })).statusCode).toBe(410);
    } finally {
        clock.mockRestore();
        expiry.abort();
    }
    expect((await app.inject({ url: pathname + '?capability=' + randomBytes(32).toString('base64url') })).statusCode).toBe(404);

    const stranger = await db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'e2ee' } });
    for (const substitution of [{ requesterAccountId: stranger.id }, { revision: binding.revision + 1 }]) {
        const scope = new AbortController();
        try {
            const url = new URL((await issueGrowthMediaDeliveryGrant({
                media: { ...media, binding: { ...binding, ...substitution, occurrenceId: randomUUID() } },
                key, signal: scope.signal, occurrenceSignal: scope.signal,
            }))!);
            expect((await app.inject({ url: url.pathname + url.search })).statusCode).toBe(404);
        } finally {
            scope.abort();
        }
    }
});
