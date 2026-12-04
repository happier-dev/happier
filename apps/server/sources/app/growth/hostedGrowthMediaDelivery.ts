import { SESSION_DATA_KEY_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64 } from 'privacy-kit';

import { readArtifactBlob } from '@/app/artifacts/artifactBlobService';
import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import {
    areGrowthMediaDeliveryLimitsValid,
    createGrowthMediaDelivery,
    type AdmittedGrowthMedia,
    type GrowthMediaDelivery,
} from './growthMediaDelivery';

type AdmittedJobMedia = Readonly<{
    media: AdmittedGrowthMedia;
    key: Uint8Array;
    /** Settled or revoked when this admitted attempt can no longer serve media. */
    signal: AbortSignal;
    /** The occurrence owner shares this scope across attempts. */
    occurrenceSignal: AbortSignal;
}>;
type HostedMedia = AdmittedGrowthMedia & {
    occurrenceSignal: AbortSignal;
    signal: AbortSignal;
    key: Uint8Array | undefined;
};
type ActiveGrant = {
    media: HostedMedia;
    expiresAt: number;
    requests: number;
    dispose: () => void;
};

function createHostedGrowthMediaDelivery(env: NodeJS.ProcessEnv) {
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    const origin = publicUrl ? new URL(publicUrl) : null;
    const limits = {
        maxStoredBytes: Number(env.HAPPIER_GROWTH_MEDIA_MAX_STORED_BYTES),
        maxPlaintextBytes: Number(env.HAPPIER_GROWTH_MEDIA_MAX_PLAINTEXT_BYTES),
        concurrentBodies: Number(env.HAPPIER_GROWTH_MEDIA_CONCURRENT_BODIES),
        requestsPerGrant: Number(env.HAPPIER_GROWTH_MEDIA_REQUESTS_PER_GRANT),
    };
    if (origin?.protocol !== 'https:' || origin.pathname !== '/' || !areGrowthMediaDeliveryLimitsValid(limits)) return null;

    const grants = new Map<string, ActiveGrant>();
    const issued = new WeakMap<AbortSignal, Set<string>>();
    const delivery = createGrowthMediaDelivery<HostedMedia>({
        origin: origin.origin,
        limits,
        async issueOnce({ digest, media, expiresAt, requests }) {
            if (media.signal.aborted) return false;
            const { artifactId, revision, blobId } = media.binding;
            const identity = JSON.stringify([artifactId, revision, blobId]);
            let blobs = issued.get(media.occurrenceSignal);
            if (blobs?.has(identity)) return false;
            if (!blobs) {
                blobs = new Set();
                issued.set(media.occurrenceSignal, blobs);
            }
            blobs.add(identity);

            const releaseKey = () => { media.key = undefined; };
            const dispose = () => {
                clearTimeout(expiry);
                media.signal.removeEventListener('abort', releaseKey);
                releaseKey();
                grants.delete(digest);
            };
            const expiry = setTimeout(dispose, expiresAt - Date.now()).unref();
            media.signal.addEventListener('abort', releaseKey, { once: true });
            grants.set(digest, { media, expiresAt, requests, dispose });
            return true;
        },
        async consume(digest, now) {
            const grant = grants.get(digest);
            if (!grant) return { status: 404 };
            if (grant.expiresAt <= now || grant.media.signal.aborted || grant.requests === 0) return { status: 410 };
            grant.requests--;
            return { status: 200, media: grant.media };
        },
        async open({ binding, key }) {
            if (!key) return null;
            const result = await readArtifactBlob({
                actorAccountId: binding.requesterAccountId,
                artifactId: binding.artifactId,
                blobId: binding.blobId,
                bodyVersion: binding.revision,
            });
            if (!result.ok || result.value.content.t !== 'encrypted') return null;
            return { key, ciphertext: decodeBase64(result.value.content.c) };
        },
    });

    return {
        serve: delivery.serve,
        issue({ media, key, signal, occurrenceSignal }: AdmittedJobMedia) {
            if (key.byteLength !== SESSION_DATA_KEY_BYTES) return Promise.resolve(null);
            return delivery.issue({
                ...media, binding: { ...media.binding }, key: Uint8Array.from(key), occurrenceSignal,
                signal: AbortSignal.any([signal, occurrenceSignal]),
            });
        },
        close() {
            for (const grant of grants.values()) grant.dispose();
        },
    };
}

let hosted: ReturnType<typeof createHostedGrowthMediaDelivery> = null;

/** Mount the capability owner with the API that can serve its in-memory grants. */
export function startHostedGrowthMediaDelivery(env: NodeJS.ProcessEnv = process.env) {
    const service = createHostedGrowthMediaDelivery(env);
    if (service) hosted = service;
    return {
        delivery: {
            serve: service?.serve ?? ((_request, send) => send({ status: 404 })),
        } satisfies Pick<GrowthMediaDelivery, 'serve'>,
        close() {
            service?.close();
            if (hosted === service) hosted = null;
        },
    };
}

/** Issue from the key-holding worker after the occurrence owner has admitted the Artifact tuple. */
export function issueGrowthMediaDeliveryGrant(input: AdmittedJobMedia): Promise<string | null> {
    return hosted?.issue(input) ?? Promise.resolve(null);
}
