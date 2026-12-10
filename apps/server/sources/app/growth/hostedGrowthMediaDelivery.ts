import { SESSION_DATA_KEY_BYTES } from '@happier-dev/protocol/crypto/sessionDataKeyBundleV0';
import { decodeBase64, encodeBase64 } from 'privacy-kit';
import { z } from 'zod';

import { readAdmittedScheduledArtifactBlob } from '@/app/artifacts/scheduledArtifactBlobCustody';
import { activeScheduledAutomationOccurrenceWhere } from '@/app/automations/automationRunClaimEligibility';
import { resolveConfiguredPublicServerUrl } from '@/app/serverUrls/effectiveServerUrls';
import { decryptString, encryptString } from '@/modules/encrypt';
import { db } from '@/storage/db';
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

    const issued = new WeakMap<AbortSignal, Set<string>>();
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
            const active = await db.automationRun.findFirst({
                where: activeScheduledAutomationOccurrenceWhere(media.binding, new Date()),
                select: { id: true },
            });
            if (!active) return null;
            const { artifactId, revision, blobId } = media.binding;
            const identity = JSON.stringify([artifactId, revision, blobId]);
            const blobs = issued.get(occurrenceSignal) ?? new Set<string>();
            if (blobs.has(identity)) return null;
            issued.set(occurrenceSignal, blobs);
            blobs.add(identity);

            const grant = await delivery.issue({ ...media, key }).catch(error => {
                blobs.delete(identity);
                throw error;
            });
            if (!grant) {
                blobs.delete(identity);
                return null;
            }
            const storageKey = growthMediaGrantKey(grant.digest);
            if (lifetime.aborted) {
                await revokeGrant(storageKey);
                return null;
            }
            let revocation: Promise<void> | undefined;
            const revoke = () => {
                lifetime.removeEventListener('abort', onAbort);
                return revocation ??= revokeGrant(storageKey);
            };
            const onAbort = () => {
                // The worker's finalizer awaits the same revocation and reports any failure.
                void revoke().catch(() => undefined);
            };
            lifetime.addEventListener('abort', onAbort, { once: true });
            return { url: grant.url, revoke };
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
        acquireMediaBody: (signal: AbortSignal) => limits
            ? waitForGrowthMediaBody(limits.concurrentBodies, signal) : Promise.resolve(null),
    };
}
