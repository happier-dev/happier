import { createHash, randomBytes } from 'node:crypto';

import { readSessionDataKeyBundleV0, SESSION_DATA_KEY_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { openAesGcmPayloadWebCrypto } from '@happier-dev/protocol/crypto/sessionDataKeyBundleWebCrypto';

export const GROWTH_MEDIA_DELIVERY_PATH = '/v1/growth/media-delivery';
const grantLifetimeMs = 5 * 60_000;
const tokenDigest = (token: string) => createHash('sha256').update(token).digest('hex');
const positiveInteger = (value: number) => Number.isSafeInteger(value) && value > 0;

export type GrowthMediaBinding = Readonly<{
    requesterAccountId: string;
    teamId: string | null;
    occurrenceId: string;
    jobId: string;
    attempt: number;
    artifactId: string;
    revision: number;
    blobId: string;
    recipientKeyId: string;
    provider: 'instagram' | 'facebook' | 'threads';
}>;

export type AdmittedGrowthMedia = Readonly<{
    binding: GrowthMediaBinding;
    mime: string;
    sha256: string;
    sizeBytes: number;
    storedSizeBytes: number;
}>;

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

interface GrowthMediaDeliveryOptions<Media extends AdmittedGrowthMedia> {
    origin: string;
    now?: () => number;
    limits: GrowthMediaDeliveryLimits;
    /** The occurrence owner atomically inserts once for the admitted blob, including across attempts. */
    issueOnce(input: Readonly<{ media: Media; digest: string; expiresAt: number; requests: number }>): Promise<boolean>;
    /** One active-job lookup and atomic request debit. The occurrence owner checks expiry and attempt here. */
    consume(digest: string, now: number): Promise<GrantRead<Media>>;
    /** Return the admitted worker key and the immutable ciphertext for the tuple. */
    open(media: Media): Promise<Readonly<{ key: Uint8Array; ciphertext: Uint8Array }> | null>;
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
    let activeBodies = 0;

    async function openBody(media: Media) {
        const opened = await options.open(media);
        if (!opened || opened.key.byteLength !== SESSION_DATA_KEY_BYTES
            || opened.ciphertext.byteLength !== media.storedSizeBytes) return null;
        const bundle = readSessionDataKeyBundleV0(opened.ciphertext);
        if (bundle.status !== 'ready') return null;
        const bytes = await openAesGcmPayloadWebCrypto(bundle.payload, opened.key);
        if (bytes.byteLength !== media.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== media.sha256) return null;
        return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    }

    return {
        async issue(media: Media): Promise<string | null> {
            if (!positiveInteger(media.sizeBytes) || media.sizeBytes > limits.maxPlaintextBytes
                || !positiveInteger(media.storedSizeBytes) || media.storedSizeBytes > limits.maxStoredBytes
                || !/^(?:image|video)\/[a-z\d][a-z\d.+-]*$/.test(media.mime)
                || !/^[a-f0-9]{64}$/.test(media.sha256)) return null;
            const token = randomBytes(32).toString('base64url');
            const accepted = await options.issueOnce({
                digest: tokenDigest(token), media, expiresAt: now() + grantLifetimeMs, requests: limits.requestsPerGrant,
            });
            if (!accepted) return null;
            const url = new URL(GROWTH_MEDIA_DELIVERY_PATH, origin);
            url.searchParams.set('capability', token);
            return url.href;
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
            if (activeBodies === limits.concurrentBodies) return send({ status: 503 });
            activeBodies++;
            try {
                const bytes = await openBody(media).catch(() => null);
                if (!bytes) return await send({ status: 404 });
                await send({ status: range ? 206 : 200, headers, body: range ? bytes.subarray(range.start, range.end + 1) : bytes });
            } finally {
                activeBodies--;
            }
        },
    };
}

export type GrowthMediaDelivery = ReturnType<typeof createGrowthMediaDelivery>;
