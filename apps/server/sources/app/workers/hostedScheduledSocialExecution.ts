import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { detectSocialMediaType, executeHostedScheduledPost, hostedSecretPurpose, isHostedSocialProvider,
    openHostedSocialProvider, prepareHostedSocialParts,
    type HostedSocialMedia, type HostedSocialPart, type ScheduledPublishExecution,
} from '@happier-dev/plugins-social/scheduled-posts';

import type { CloudAutomationClaim } from '@/app/automations/automationCloudClaimService';
import { openScheduledArtifactKey, readAdmittedScheduledArtifactBlob } from '@/app/artifacts/scheduledArtifactBlobCustody';
import { createHostedGrowthStore, type CloudScheduledSocialPost } from '@/app/growth/growthStore';
import { openAdmittedGrowthMediaBytes, type AdmittedGrowthMedia } from '@/app/growth/growthMediaDelivery';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { ScheduledMediaWorkerRecipientTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { readConfiguredGrowthWorkerRecipientSecret } from '@/app/growth/growthWorkerRecipient';
import type { AdmittedJobMedia } from '@/app/growth/hostedGrowthMediaDelivery';
import { warn } from '@/utils/logging/log';

type DeliveryGrant = Readonly<{ url: string; revoke(): Promise<void> }>;
type AcquireGrant = (row: CloudScheduledSocialPost, purpose: string, signal: AbortSignal) => Promise<string>;

const refusal = (code: string) => new PluginError({ code });

/** Execute one frozen Cloud occurrence through Social's canonical post claim and receipt. */
export async function executeClaimedScheduledSocial(input: Readonly<{
    claim: CloudAutomationClaim;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    occurrenceSignal: AbortSignal;
    acquireGrant: AcquireGrant;
    issueGrowthMediaDeliveryGrant(input: AdmittedJobMedia): Promise<DeliveryGrant | null>;
    acquireMediaBody(signal: AbortSignal): Promise<(() => void) | null>;
}>) {
    const { claim, signal } = input;
    if (claim.jobKind !== 'social_publish' || !claim.scheduledPostId) throw refusal('scheduled_occurrence_mismatch');
    const store = createHostedGrowthStore(claim.requesterAccountId);
    let legacyWorker: ReturnType<typeof readConfiguredGrowthWorkerRecipientSecret> | undefined;
    let xWingWorker: ReturnType<typeof readConfiguredGrowthWorkerRecipientSecret> | undefined;
    const readWorkerRecipient = (tag: ScheduledMediaWorkerRecipientTag) => tag === ENCRYPTED_DATA_KEY_LEGACY_TAG
        ? (legacyWorker ??= readConfiguredGrowthWorkerRecipientSecret(tag, input.env))
        : (xWingWorker ??= readConfiguredGrowthWorkerRecipientSecret(tag, input.env));
    const grants: DeliveryGrant[] = [];
    const providerHttp = createFetchPluginHttpRuntime(globalThis.fetch);
    let providerId: string | undefined;
    const occurrence = { scheduledPostId: claim.scheduledPostId, automationId: claim.automationId,
        siteId: claim.siteId, scheduledFor: claim.causeScheduledFor,
        occurrenceKey: claim.occurrenceKey, teamId: claim.teamId,
        ...(claim.triggerRevision !== undefined ? { triggerRevision: claim.triggerRevision } : {}),
        ...(claim.manual ? { manual: true as const } : {}),
        ...(claim.additionalScheduledPostIds ? { readSettledOutcome: true as const } : {}),
        ...(claim.recoveryOnly ? { recoveryOnly: true as const } : {}) };
    const execution: ScheduledPublishExecution = {
        signal, invokedAtMs: Date.now(),
        store: {
            async read(id) {
                const row = await store.readScheduledSocialPost(id, { siteId: claim.siteId, teamId: claim.teamId });
                providerId = row?.value.account.service.localId;
                return row && { rowId: id, ...row };
            },
            async put(value, expectedRevision) {
                const result = await store.putScheduledSocialPost(value, expectedRevision);
                if (!result.ok) throw refusal(result.error);
                return { revision: result.revision };
            },
        },
        async prepareParts(parts) {
            const resolved: HostedSocialPart[] = [];
            for (const part of parts) {
                const media: HostedSocialMedia[] = [];
                for (const attachment of part.media ?? []) {
                    signal.throwIfAborted();
                    const admitted = claim.mediaHandoffs.find(row => row.handoff.binding.scheduledPostId === claim.scheduledPostId
                        && row.handoff.binding.artifactId === attachment.artifactId
                        && row.handoff.binding.revision === attachment.artifactRevision?.bodyVersion);
                    if (!admitted || !attachment.sha256 || !attachment.size || !attachment.mimeType
                        || admitted.handoff.binding.requesterAccountId !== claim.requesterAccountId
                        || admitted.handoff.binding.teamId !== claim.teamId
                        || admitted.handoff.binding.scheduledAt !== claim.causeScheduledFor
                        || admitted.handoff.binding.provider !== providerId) {
                        throw refusal('artifact_content_unavailable');
                    }
                    const { handoff, ownerAccountId, storedSizeBytes } = admitted;
                    const plain = 'custody' in handoff;
                    const key = plain ? null : await openScheduledArtifactKey({ handoff, expectedBinding: handoff.binding, readWorkerRecipient });
                    signal.throwIfAborted();
                    if (!plain && !key) throw refusal('artifact_content_unavailable');
                    const mediaDescriptor = { mime: attachment.mimeType, sha256: attachment.sha256,
                        sizeBytes: attachment.size, storedSizeBytes };
                    let mediaDeliveryUrl: string | undefined;
                    const deliveryProvider = handoff.binding.provider === 'facebook-pages' ? 'facebook'
                        : handoff.binding.provider;
                    if (deliveryProvider === 'instagram' || deliveryProvider === 'facebook' || deliveryProvider === 'threads') {
                        const admittedMedia: AdmittedGrowthMedia = { ...mediaDescriptor,
                            binding: { requesterAccountId: claim.requesterAccountId, ownerAccountId,
                                teamId: claim.teamId, occurrenceId: claim.occurrenceKey, jobId: claim.runId,
                                attempt: claim.attempt, artifactId: handoff.binding.artifactId,
                                revision: handoff.binding.revision, blobId: handoff.binding.blobId,
                                recipientKeyId: handoff.binding.recipientKeyId, provider: deliveryProvider } };
                        const grant = await input.issueGrowthMediaDeliveryGrant({ media: admittedMedia, key,
                            signal, occurrenceSignal: input.occurrenceSignal });
                        if (!grant) throw refusal('media_delivery_unavailable');
                        grants.push(grant);
                        mediaDeliveryUrl = grant.url;
                    }
                    let body: Buffer | undefined;
                    let releaseBody: (() => void) | undefined;
                    const read = async (start: number, end: number) => {
                        if (body) return body.subarray(start, end);
                        releaseBody = await input.acquireMediaBody(signal) ?? undefined;
                        if (!releaseBody) throw refusal('media_delivery_unavailable');
                        try {
                            const opened = await readAdmittedScheduledArtifactBlob({ ownerAccountId,
                                artifactId: handoff.binding.artifactId, blobId: handoff.binding.blobId,
                                revision: handoff.binding.revision, encryptionMode: plain ? 'plain' : 'e2ee' });
                            const bytes = await openAdmittedGrowthMediaBytes(mediaDescriptor, opened.ok
                                ? 'plaintext' in opened ? { plaintext: opened.plaintext }
                                    : key ? { key, ciphertext: opened.ciphertext } : null
                                : null);
                            if (!bytes || detectSocialMediaType(bytes) !== attachment.mimeType) throw refusal('media_changed');
                            body = bytes;
                            return body.subarray(start, end);
                        } catch (error) {
                            releaseBody();
                            releaseBody = undefined;
                            throw error;
                        }
                    };
                    media.push({ type: attachment.mimeType,
                        name: attachment.path.split(/[\\/]/).at(-1) ?? attachment.path,
                        altText: attachment.altText, size: attachment.size, read,
                        admittedSha256: attachment.sha256,
                        release: () => { body = undefined; releaseBody?.(); releaseBody = undefined; },
                        ...(mediaDeliveryUrl ? { mediaDeliveryUrl } : {}) });
                }
                resolved.push({ text: part.text, article: part.article, media });
            }
            return prepareHostedSocialParts(resolved, { signal });
        },
        async acquireProvider(account, acquisitionSignal, row) {
            const provider = account.service.localId;
            if (!isHostedSocialProvider(provider)) throw refusal('unsupported_by_provider');
            const purpose = hostedSecretPurpose(provider);
            if (!purpose || !row.cloudCredential) throw refusal('cloud_credential_missing');
            const grant = await input.acquireGrant(row, purpose, acquisitionSignal);
            return openHostedSocialProvider(provider, grant, { http: providerHttp, signal: acquisitionSignal });
        },
    };
    try { return await executeHostedScheduledPost(occurrence, execution); }
    finally {
        const revoked = await Promise.allSettled(grants.map(grant => grant.revoke()));
        if (revoked.some(result => result.status === 'rejected')) {
            warn({ module: 'growth-worker' }, 'Failed to revoke a scheduled Social media grant');
        }
    }
}
