import { createHash, randomBytes } from 'node:crypto';

import { readSessionDataKeyBundleV0, SESSION_DATA_KEY_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { openAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';
import { z } from 'zod';

export const GROWTH_MEDIA_DELIVERY_PATH = '/v1/growth/media-delivery';
const grantLifetimeMs = 5 * 60_000;
const tokenDigest = (token: string) => createHash('sha256').update(token).digest('hex');
const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;
let activeBodies = 0;
const bodyWaiters = new Set<() => void>();

/** The worker and vendor ingress share one process memory allowance. */
export function acquireGrowthMediaBody(concurrentBodies: number): (() => void) | null {
    if (activeBodies >= concurrentBodies) return null;
    activeBodies++;
    let released = false;
    return () => {
        if (released) return;
        released = true;
        activeBodies--;
        for (const wake of bodyWaiters) wake();
    };
}

/** Scheduled uploads wait for a body slot instead of failing when another post is uploading. */
export async function waitForGrowthMediaBody(concurrentBodies: number, signal: AbortSignal): Promise<() => void> {
    for (;;) {
        signal.throwIfAborted();
        const release = acquireGrowthMediaBody(concurrentBodies);
        if (release) return release;
        await new Promise<void>((resolve, reject) => {
            const wake = () => { bodyWaiters.delete(wake); signal.removeEventListener('abort', onAbort); resolve(); };
            const onAbort = () => { bodyWaiters.delete(wake); reject(signal.reason); };
            bodyWaiters.add(wake);
            signal.addEventListener('abort', onAbort, { once: true });
        });
    }
}

const growthMediaBindingSchema = z.object({
    requesterAccountId: z.string(),
    ownerAccountId: z.string(),
    teamId: z.string().nullable(),
    occurrenceId: z.string(),
    jobId: z.string(),
    attempt: z.int(),
    artifactId: z.string(),
    revision: z.int(),
    blobId: z.string(),
    recipientKeyId: z.string().nullable(),
    provider: z.enum(['instagram', 'facebook', 'threads']),
}).readonly();

export const admittedGrowthMediaSchema = z.object({
    binding: growthMediaBindingSchema,
    mime: z.string(),
    sha256: z.string(),
    sizeBytes: z.int(),
    storedSizeBytes: z.int(),
}).readonly();

export type GrowthMediaBinding = z.infer<typeof growthMediaBindingSchema>;
export type AdmittedGrowthMedia = z.infer<typeof admittedGrowthMediaSchema>;

type GrantRead<Media extends AdmittedGrowthMedia> =
    | Readonly<{ status: 200; media: Media }>
    | Readonly<{ status: 404 | 410 }>;

type GrowthMediaDeliveryLimits = Readonly<{
    maxStoredBytes: number;
    maxPlaintextBytes: number;
    concurrentBodies: number;
    requestsPerGrant: number;
}>;

export function areGrowthMediaDeliveryLimitsValid(limits: GrowthMediaDeliveryLimits): boolean {
    const { maxStoredBytes, maxPlaintextBytes, concurrentBodies, requestsPerGrant } = limits;
    return [maxStoredBytes, maxPlaintextBytes, concurrentBodies, requestsPerGrant].every(positiveInteger);
}

/** One configured media budget shared by schedule admission and the byte ingress. */
export function readConfiguredGrowthMediaDeliveryLimits(env: NodeJS.ProcessEnv): GrowthMediaDeliveryLimits | null {
    const limits = {
        maxStoredBytes: Number(env.HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES),
        maxPlaintextBytes: Number(env.HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES),
        concurrentBodies: Number(env.HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES),
        requestsPerGrant: Number(env.HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT),
    };
    return areGrowthMediaDeliveryLimitsValid(limits) ? limits : null;
}

interface GrowthMediaDeliveryOptions<Media extends AdmittedGrowthMedia> {
    origin: string;
    now?: () => number;
    limits: GrowthMediaDeliveryLimits;
    storeGrant(input: Readonly<{ media: Media; digest: string; expiresAt: number; requests: number }>): Promise<boolean>;
    /** One active-job lookup and atomic request debit. The occurrence owner checks expiry and attempt here. */
    consume(digest: string, now: number): Promise<GrantRead<Media>>;
    /** Return the admitted worker key and the immutable ciphertext for the tuple. */
    open(media: Media): Promise<Readonly<{ key: Uint8Array; ciphertext: Uint8Array }> | Readonly<{ plaintext: Uint8Array }> | null>;
}

/** One authenticated Artifact frame decoder for vendor ingress and direct provider uploads. */
export async function openAdmittedGrowthMediaBytes(
    media: Pick<AdmittedGrowthMedia, 'sizeBytes' | 'storedSizeBytes' | 'sha256'>,
    opened: Readonly<{ key: Uint8Array; ciphertext: Uint8Array }> | Readonly<{ plaintext: Uint8Array }> | null,
): Promise<Buffer | null> {
    if (!opened) return null;
    let bytes: Uint8Array;
    if ('plaintext' in opened) {
        bytes = opened.plaintext;
    } else {
        if (opened.key.byteLength !== SESSION_DATA_KEY_BYTES
            || opened.ciphertext.byteLength !== media.storedSizeBytes) return null;
        const bundle = readSessionDataKeyBundleV0(opened.ciphertext);
        if (bundle.status !== 'ready') return null;
        bytes = await openAesGcmPayloadWebCrypto(bundle.payload, opened.key);
    }
    if (bytes.byteLength !== media.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== media.sha256) return null;
    return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

type DeliveryResponse = Readonly<{
    status: number;
    headers?: Record<string, string>;
    body?: Buffer;
}>;

function readRange(range: string, size: number) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (!match || (!match[1] && !match[2])) return null;
    const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
    const end = match[1] && match[2] ? Math.min(Number(match[2]), size - 1) : size - 1;
    return start <= end ? { start, end } : null;
}

/**
 * Compose only on the key-holding worker ingress. The occurrence owner supplies
 * the admitted tuple and grant lifecycle, and Artifact custody supplies the key
 * and bytes for that tuple.
 */
export function createGrowthMediaDelivery<Media extends AdmittedGrowthMedia = AdmittedGrowthMedia>(options: GrowthMediaDeliveryOptions<Media>) {
    const origin = new URL(options.origin);
    if (origin.protocol !== 'https:' || origin.href !== origin.origin + '/') {
        throw new Error('Growth media delivery requires a public HTTPS origin');
    }
    const { limits } = options;
    if (!areGrowthMediaDeliveryLimitsValid(limits)) {
        throw new Error('Growth media delivery limits are invalid');
    }
    const now = options.now ?? (() => Date.now());
    return {
        async issue(media: Media): Promise<{ url: string; digest: string } | null> {
            if (!positiveInteger(media.sizeBytes) || media.sizeBytes > limits.maxPlaintextBytes
                || !positiveInteger(media.storedSizeBytes) || media.storedSizeBytes > limits.maxStoredBytes
                || !/^(?:image|video)\/[a-z\d][a-z\d.+-]*$/.test(media.mime)
                || !/^[a-f0-9]{64}$/.test(media.sha256)) return null;
            const token = randomBytes(32).toString('base64url');
            const digest = tokenDigest(token);
            const accepted = await options.storeGrant({
                digest, media, expiresAt: now() + grantLifetimeMs, requests: limits.requestsPerGrant,
            });
            if (!accepted) return null;
            const url = new URL(GROWTH_MEDIA_DELIVERY_PATH, origin);
            url.searchParams.set('capability', token);
            return { url: url.href, digest };
        },
        async serve(
            request: Readonly<{ token: string; method: 'HEAD' | 'GET'; range?: string }>,
            send: (response: DeliveryResponse) => Promise<void>,
        ): Promise<void> {
            const grant = await options.consume(tokenDigest(request.token), now()).catch(() => ({ status: 404 as const }));
            if (grant.status !== 200) return send({ status: grant.status });
            const { media } = grant;
            const range = request.method === 'GET' && request.range !== undefined
                ? readRange(request.range, media.sizeBytes) : undefined;
            if (range === null) return send({ status: 416, headers: { 'content-range': `bytes */${media.sizeBytes}` } });
            const headers = {
                'accept-ranges': 'bytes',
                'content-type': media.mime,
                'content-disposition': 'attachment; filename="media"',
                'content-length': String(range ? range.end - range.start + 1 : media.sizeBytes),
                ...(range ? { 'content-range': `bytes ${range.start}-${range.end}/${media.sizeBytes}` } : {}),
            };
            if (request.method === 'HEAD') return send({ status: 200, headers });
            const releaseBody = acquireGrowthMediaBody(limits.concurrentBodies);
            if (!releaseBody) return send({ status: 503 });
            try {
                const bytes = await options.open(media).then(opened => openAdmittedGrowthMediaBytes(media, opened)).catch(() => null);
                if (!bytes) return await send({ status: 404 });
                await send({ status: range ? 206 : 200, headers, body: range ? bytes.subarray(range.start, range.end + 1) : bytes });
            } finally {
                releaseBody();
            }
        },
    };
}

export type GrowthMediaDelivery = ReturnType<typeof createGrowthMediaDelivery>;
