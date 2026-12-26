import { isDeepStrictEqual } from 'node:util';
import { SESSION_DATA_KEY_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { z } from 'zod';

import { readAdmittedScheduledArtifactBlob } from '@/app/artifacts/scheduledArtifactBlobCustody';
import { activeScheduledAutomationOccurrenceWhere } from '@/app/automations/automationRunClaimEligibility';
import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { decryptString, encryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
import { warn } from '@/utils/logging/log';
import { growthMediaGrantKey } from './growthMediaGrantKey';
import {
    admittedGrowthMediaSchema,
    acquireGrowthMediaBody,
    createGrowthMediaDelivery,
    readConfiguredGrowthMediaDeliveryLimits,
    waitForGrowthMediaBody,
    type AdmittedGrowthMedia,
    type GrowthMediaDelivery,
} from './growthMediaDelivery';

export type AdmittedJobMedia = Readonly<{
    media: AdmittedGrowthMedia;
    key: Uint8Array | null;
    /** Settled or revoked when this admitted attempt can no longer serve media. */
    signal: AbortSignal;
    /** The occurrence owner shares this scope across attempts. */
    occurrenceSignal: AbortSignal;
}>;
type HostedMedia = AdmittedGrowthMedia & { key: Uint8Array | null };

const grantKeyPath = (key: string) => ['storage', 'growth-media-grants', key];
const storedGrantSchema = z.object({ sealed: z.string(), requests: z.int().positive() });
const sealedMediaSchema = admittedGrowthMediaSchema.unwrap().extend({ key: z.string().nullable() });

async function revokeGrant(key: string): Promise<void> {
    await db.repeatKey.updateMany({ where: { key, value: { not: '' } }, data: { value: '' } });
}

function createHostedGrowthMediaDelivery(env: NodeJS.ProcessEnv) {
    const publicUrl = resolveConfiguredPublicServerUrl(env);
    const origin = publicUrl ? new URL(publicUrl) : null;
    const limits = readConfiguredGrowthMediaDeliveryLimits(env);
    if (origin?.protocol !== 'https:' || origin.pathname !== '/' || !limits) return null;

    type Grant = Readonly<{ media: AdmittedGrowthMedia; url: string; revoke(): Promise<void> }>;
    const issued = new WeakMap<AbortSignal, Map<string, Grant>>();
    const delivery = createGrowthMediaDelivery<HostedMedia>({
        origin: origin.origin,
        limits,
        async storeGrant({ digest, media, expiresAt, requests }) {
            const key = growthMediaGrantKey(digest);
            const sealed = encodeBase64(encryptString(grantKeyPath(key), JSON.stringify({
                ...media, key: media.key ? encodeBase64(media.key) : null,
            })));
            await db.repeatKey.create({
                data: { key, expiresAt: new Date(expiresAt), value: JSON.stringify({ sealed, requests }) },
            });
            return true;
        },
        async consume(digest, requestedAt) {
            const key = growthMediaGrantKey(digest);
            for (;;) {
                const row = await db.repeatKey.findUnique({ where: { key }, select: { expiresAt: true, value: true } });
                if (!row) return { status: 404 };
                const now = new Date(Math.max(requestedAt, Date.now()));
                if (!row.value) return { status: 404 };
                if (row.expiresAt <= now) return { status: 410 };
                const { sealed, requests } = storedGrantSchema.parse(JSON.parse(row.value));
                const updated = await db.repeatKey.updateMany({
                    where: { key, value: row.value, expiresAt: { gt: now } },
                    data: { value: requests === 1 ? '' : JSON.stringify({ sealed, requests: requests - 1 }) },
                });
                // A concurrent fetch spent a request, or the worker revoked the grant.
                if (!updated.count) continue;
                const decrypted = decryptString(grantKeyPath(key), decodeBase64(sealed));
                if (!decrypted) return { status: 404 };
                const media = sealedMediaSchema.parse(JSON.parse(decrypted));
                const active = await db.automationRun.findFirst({
                    where: activeScheduledAutomationOccurrenceWhere(media.binding, now),
                    select: { id: true },
                });
                if (!active) return { status: 404 };
                return { status: 200, media: { ...media, key: media.key ? decodeBase64(media.key) : null } };
            }
        },
        async open({ binding, key }) {
            const result = await readAdmittedScheduledArtifactBlob({
                ownerAccountId: binding.ownerAccountId,
                artifactId: binding.artifactId,
                blobId: binding.blobId,
                revision: binding.revision,
                encryptionMode: binding.recipientKeyId === null ? 'plain' : 'e2ee',
            });
            if (!result.ok) return null;
            return key === null && 'plaintext' in result ? { plaintext: result.plaintext }
                : key !== null && 'ciphertext' in result ? { key, ciphertext: result.ciphertext } : null;
        },
    });

    return {
        delivery,
        async issueGrowthMediaDeliveryGrant({ media, key, signal, occurrenceSignal }: AdmittedJobMedia) {
            const lifetime = AbortSignal.any([signal, occurrenceSignal]);
            if ((key === null ? media.binding.recipientKeyId !== null
                : key.byteLength !== SESSION_DATA_KEY_BYTES || media.binding.recipientKeyId === null) || lifetime.aborted) return null;
            const { artifactId, revision, blobId } = media.binding;
            const identity = JSON.stringify([artifactId, revision, blobId]);
            const blobs = issued.get(occurrenceSignal) ?? new Map<string, Grant>();
            const existing = blobs.get(identity);
            if (existing) {
                // Each target has already admitted its provider. The URL serves the same
                // bytes under the same occurrence and Artifact custody for all Meta targets.
                const comparable = { ...media, binding: { ...media.binding, provider: existing.media.binding.provider } };
                return isDeepStrictEqual(existing.media, comparable) ? existing.url : null;
            }

            // The occurrence worker prepares and publishes its targets in sequence.
            const grant = await delivery.issue({ ...media, key });
            if (!grant) return null;
            const storageKey = growthMediaGrantKey(grant.digest);
            let revocation: Promise<void> | undefined;
            const revoke = () => {
                lifetime.removeEventListener('abort', onAbort);
                return revocation ??= revokeGrant(storageKey);
            };
            const onAbort = () => {
                // The occurrence finalizer awaits the same revocation and reports failures.
                void revoke().catch(() => undefined);
            };
            blobs.set(identity, { media, url: grant.url, revoke });
            issued.set(occurrenceSignal, blobs);
            if (lifetime.aborted) {
                onAbort();
                return null;
            }
            lifetime.addEventListener('abort', onAbort, { once: true });
            return grant.url;
        },
        async revokeOccurrenceMediaDeliveryGrants(occurrenceSignal: AbortSignal) {
            const blobs = issued.get(occurrenceSignal);
            if (!blobs) return;
            issued.delete(occurrenceSignal);
            const revocations = await Promise.allSettled(Array.from(blobs.values(), grant => grant.revoke()));
            if (revocations.some(result => result.status === 'rejected')) {
                warn({ module: 'growth-worker' }, 'Failed to revoke a scheduled Social media grant');
            }
        },
    };
}

/** The API and Growth worker use independent instances backed by the same expiring grant records. */
export function startHostedGrowthMediaDelivery(env: NodeJS.ProcessEnv = process.env) {
    const service = createHostedGrowthMediaDelivery(env);
    const limits = readConfiguredGrowthMediaDeliveryLimits(env);
    return {
        delivery: {
            serve: service?.delivery.serve ?? ((_request, send) => send({ status: 404 })),
        } satisfies Pick<GrowthMediaDelivery, 'serve'>,
        issueGrowthMediaDeliveryGrant: service?.issueGrowthMediaDeliveryGrant ?? (async () => null),
        revokeOccurrenceMediaDeliveryGrants: service?.revokeOccurrenceMediaDeliveryGrants ?? (async () => {}),
        acquireMediaBody: (signal: AbortSignal) => limits
            ? waitForGrowthMediaBody(limits.concurrentBodies, signal) : Promise.resolve(null),
    };
}
