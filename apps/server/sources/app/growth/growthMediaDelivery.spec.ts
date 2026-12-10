import { createHash, randomBytes } from 'node:crypto';
import fastify from 'fastify';
import pino from 'pino';
import { expect, it, vi } from 'vitest';

import { frameSessionDataKeyBundleV0 } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { sealAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';

import { serializeHttpRequestForLog } from '@/utils/logging/log';

function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>(accept => { resolve = accept; });
    return { promise, resolve };
}

it('serves repeated HEAD and Range requests for one active encrypted occurrence and refuses substituted or spent grants', async () => {
    const { acquireGrowthMediaBody, waitForGrowthMediaBody, createGrowthMediaDelivery } = await import('./growthMediaDelivery');
    const { registerGrowthMediaDeliveryRoute } = await import('@/app/api/routes/growthMediaDelivery');
    const plaintext = Buffer.from('scheduled media');
    const key = randomBytes(32);
    const ciphertext = frameSessionDataKeyBundleV0(await sealAesGcmPayloadWebCrypto(plaintext, key));
    const binding = {
        requesterAccountId: 'publisher', ownerAccountId: 'media-owner', teamId: 'team-one', occurrenceId: 'post-at-noon', jobId: 'run-one', attempt: 1,
        artifactId: 'artifact-one', revision: 3, blobId: 'blob-one', recipientKeyId: 'worker-key', provider: 'instagram',
    } as const;
    const metadata = {
        binding, mime: 'image/jpeg', sha256: createHash('sha256').update(plaintext).digest('hex'),
        sizeBytes: plaintext.length, storedSizeBytes: ciphertext.length,
    };
    let now = 1000;
    let state: 'active' | 'finished' | 'revoked' = 'active';
    let remaining = 0;
    let issued: { digest: string; expiresAt: number } | undefined;
    const consume = vi.fn(async (digest: string, time: number) => {
        if (issued?.digest !== digest) return { status: 404 } as const;
        if (issued.expiresAt <= time || state !== 'active' || remaining === 0) return { status: 410 } as const;
        remaining--;
        return { status: 200, media: metadata } as const;
    });
    const open = vi.fn(async () => ({ key, ciphertext }));
    const delivery = createGrowthMediaDelivery({
        origin: 'https://worker.example', now: () => now,
        limits: { maxStoredBytes: ciphertext.length, maxPlaintextBytes: plaintext.length, concurrentBodies: 1, requestsPerGrant: 10 },
        async storeGrant(input) {
            if (JSON.stringify(input.media.binding) !== JSON.stringify(binding) || issued) return false;
            issued = { digest: input.digest, expiresAt: input.expiresAt };
            remaining = input.requests;
            return true;
        },
        consume,
        open,
    });
    const logs: string[] = [];
    const app = fastify({
        loggerInstance: pino({ serializers: { req: serializeHttpRequestForLog } }, { write: line => logs.push(line) }),
    });
    registerGrowthMediaDeliveryRoute(app, delivery);

    try {
        for (const substitution of [
            { requesterAccountId: 'machine-custodian' }, { teamId: 'other-team' }, { occurrenceId: 'other-schedule' },
            { jobId: 'other-run' }, { attempt: 2 }, { revision: 4 }, { recipientKeyId: 'other-worker' },
        ]) {
            await expect(delivery.issue({ ...metadata, binding: { ...binding, ...substitution } })).resolves.toBeNull();
        }
        await expect(delivery.issue({ ...metadata, storedSizeBytes: ciphertext.length + 1 })).resolves.toBeNull();
        const url = new URL((await delivery.issue(metadata))!.url);
        const token = url.searchParams.get('capability')!;
        expect(Buffer.from(token, 'base64url')).toHaveLength(32);
        const request = (method: 'GET' | 'HEAD', range?: string) =>
            app.inject({ method, url: url.pathname + url.search, headers: range ? { range } : undefined });

        expect((await app.inject({ url: url.pathname + url.search + '&teamId=other-team' })).statusCode).toBe(404);
        expect(consume).not.toHaveBeenCalled();
        const head = await request('HEAD');
        expect(head.statusCode).toBe(200);
        expect(head.body).toBe('');
        expect(head.headers).toMatchObject({
            'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'content-type': 'image/jpeg',
            'content-length': String(plaintext.length), 'content-disposition': 'attachment; filename="media"',
        });
        expect(open).not.toHaveBeenCalled();
        const releaseWorkerBody = acquireGrowthMediaBody(1);
        expect(releaseWorkerBody).not.toBeNull();
        expect((await request('GET')).statusCode).toBe(503);
        expect(open).not.toHaveBeenCalled();
        const nextWorkerBody = waitForGrowthMediaBody(1, new AbortController().signal);
        releaseWorkerBody?.();
        (await nextWorkerBody)();
        expect((await request('GET')).rawPayload).toEqual(plaintext);
        const partial = await request('GET', 'bytes=1-3');
        expect(partial.statusCode).toBe(206);
        expect(partial.headers['content-range']).toBe(`bytes 1-3/${plaintext.length}`);
        expect(partial.rawPayload).toEqual(plaintext.subarray(1, 4));
        expect((await request('GET', 'bytes=-2')).rawPayload).toEqual(plaintext.subarray(-2));
        const invalid = await request('GET', 'bytes=100-');
        expect(invalid.statusCode).toBe(416);
        expect(invalid.headers['content-range']).toBe(`bytes */${plaintext.length}`);
        expect(consume).toHaveBeenCalledTimes(6);
        expect(open).toHaveBeenCalledTimes(3);
        expect(open).toHaveBeenLastCalledWith(metadata);

        const opening = deferred<void>();
        const opened = deferred<{ key: typeof key; ciphertext: typeof ciphertext }>();
        open.mockImplementationOnce(() => {
            opening.resolve();
            return opened.promise;
        });
        const pending = request('GET');
        await opening.promise;
        try {
            expect((await request('GET', 'bytes=0-')).statusCode).toBe(503);
        } finally {
            opened.resolve({ key, ciphertext });
        }
        expect((await pending).rawPayload).toEqual(plaintext);

        const tampered = Uint8Array.from(ciphertext);
        tampered[tampered.length - 1] ^= 1;
        open.mockResolvedValueOnce({ ciphertext: tampered, key });
        expect((await request('GET')).statusCode).toBe(404);
        open.mockRejectedValueOnce(new Error(url.href));
        const failed = await request('GET');
        expect(failed.statusCode).toBe(404);
        expect(failed.body).not.toContain(token);
        state = 'revoked';
        expect((await request('GET')).statusCode).toBe(410);
        state = 'finished';
        expect((await request('HEAD')).statusCode).toBe(410);
        state = 'active';
        expect((await request('GET')).statusCode).toBe(410);
        remaining = 1;
        now += 5 * 60_000;
        expect((await request('GET')).statusCode).toBe(410);
        await expect(delivery.issue(metadata)).resolves.toBeNull();

        const unknown = await app.inject({ url: url.pathname + '?capability=' + randomBytes(32).toString('base64url') });
        expect(unknown.statusCode).toBe(404);
        expect(open).toHaveBeenCalledTimes(6);
        expect(logs.join('')).toContain(url.pathname);
        expect(logs.join('')).not.toContain(token);
    } finally {
        await app.close();
    }
});
