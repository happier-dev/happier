import { isDeepStrictEqual } from 'node:util';
import { Readable } from 'node:stream';
import { z } from 'zod/mini';
import { isJsonObject, StrictJsonValueSchema, type JsonValue } from '@happier-dev/protocol/json/strictJsonValue';
import { BrokerJobSuccessV1Schema, BROKER_JOBS_PATH_V1 } from '@happier-dev/protocol/broker/brokerJobV1';
import { BrokerScheduledJobV1Schema } from '@happier-dev/protocol/broker/brokerPermissionV1';
import { createFetchPluginHttpRuntime } from '@happier-dev/cli-common/plugins/http';
import { PluginError } from '@happier-dev/cli-common/plugins/errors';
import { SOCIAL_PLUGIN_ID } from '@happier-dev/plugins-social/action-ids';
import { hostedBrokerPluginImports } from '@/app/plugins/hostedBrokerPluginImports';
import type { BrokerScheduledPublicationInput, HostedSocialMedia, HostedSocialPart, ScheduledPublishExecution } from '@happier-dev/plugins-social/scheduled-posts';

import type { CloudAutomationClaim } from '@/app/automations/automationCloudClaimService';
import { openScheduledArtifactKey, readAdmittedScheduledArtifactBlob } from '@/app/artifacts/scheduledArtifactBlobCustody';
import { createHostedGrowthStore, type CloudScheduledSocialPost, type CloudScheduledSocialPostRow } from '@/app/growth/growthStore';
import { openAdmittedGrowthMediaBytes, type AdmittedGrowthMedia } from '@/app/growth/growthMediaDelivery';
import { ENCRYPTED_DATA_KEY_LEGACY_TAG, ENCRYPTED_DATA_KEY_OTHER_TAG } from '@happier-dev/protocol/crypto/encryptedDataKeyEnvelopeFormatV1';
import type { ScheduledMediaWorkerRecipientTag } from '@happier-dev/protocol/artifacts/scheduledMediaKeyHandoff';
import { readConfiguredGrowthWorkerRecipientSecret } from '@/app/growth/growthWorkerRecipient';
import { readCurrentServerIdentityId } from '@/app/serverIdentity/serverIdentity';
import { submitPrivateBrokerRequest, submitPrivateBrokerStreamBody } from '@/app/deployments/privateBroker/submitPrivateBrokerOperation';
import { BROKER_SOCIAL_MEDIA_PATH, encodeBrokerSocialMediaRequest } from '@/app/deployments/privateBroker/privateBrokerSocialMedia';
import type { AdmittedJobMedia } from '@/app/growth/hostedGrowthMediaDelivery';

type AcquireGrant = (row: CloudScheduledSocialPost, purpose: string, signal: AbortSignal) => Promise<string>;
type ScheduledSocialJob = Readonly<{
    claim: Extract<CloudAutomationClaim, { jobKind: 'social_publish' }>;
    env: NodeJS.ProcessEnv;
    signal: AbortSignal;
    occurrenceSignal: AbortSignal;
    issueGrowthMediaDeliveryGrant(input: AdmittedJobMedia): Promise<string | null>;
    acquireMediaBody(signal: AbortSignal): Promise<(() => void) | null>;
}>;

const refusal = (code: string) => new PluginError({ code });

function prepareScheduledSocialMedia(input: ScheduledSocialJob, detectSocialMediaType: Awaited<
    ReturnType<typeof hostedBrokerPluginImports[typeof SOCIAL_PLUGIN_ID]['load']>
>['detectSocialMediaType']) {
    const { claim, signal } = input;
    let xWingWorker: ReturnType<typeof readConfiguredGrowthWorkerRecipientSecret> | undefined;
    const readWorkerRecipient = (tag: ScheduledMediaWorkerRecipientTag) => tag === ENCRYPTED_DATA_KEY_OTHER_TAG
        ? (xWingWorker ??= readConfiguredGrowthWorkerRecipientSecret(tag, input.env))
        : Promise.resolve(null);
    return async (scheduledPostId: string, providerId: string | undefined, parts: readonly CloudScheduledSocialPost['parts'][number][]) => {
        const resolved: HostedSocialPart[] = [];
        for (const part of parts) {
            const media: HostedSocialMedia[] = [];
            for (const attachment of part.media ?? []) {
                signal.throwIfAborted();
                const admitted = claim.mediaHandoffs.find(row => row.handoff.binding.scheduledPostId === scheduledPostId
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
                    mediaDeliveryUrl = await input.issueGrowthMediaDeliveryGrant({ media: admittedMedia, key,
                        signal, occurrenceSignal: input.occurrenceSignal }) ?? undefined;
                    if (!mediaDeliveryUrl) throw refusal('media_delivery_unavailable');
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
        return resolved;
    };
}

/** Execute one frozen Cloud occurrence through Social's canonical post claim and receipt. */
export async function executeClaimedScheduledSocial(input: ScheduledSocialJob & Readonly<{
    acquireGrant: AcquireGrant;
    saved?: CloudScheduledSocialPostRow;
}>) {
    const { claim, signal } = input;
    const scheduledPostId = claim.jobKind === 'social_publish' ? claim.scheduledPostId : null;
    if (!scheduledPostId) throw refusal('scheduled_occurrence_mismatch');
    const { detectSocialMediaType, executeHostedScheduledPost, hostedSecretPurpose, isHostedSocialProvider,
        openHostedSocialProvider, prepareHostedSocialParts } = await hostedBrokerPluginImports[SOCIAL_PLUGIN_ID].load();
    const store = createHostedGrowthStore(claim.requesterAccountId);
    const prepareMedia = prepareScheduledSocialMedia(input, detectSocialMediaType);
    const providerHttp = createFetchPluginHttpRuntime(globalThis.fetch);
    let providerId: string | undefined;
    let saved = input.saved;
    const occurrence = { scheduledPostId, automationId: claim.automationId,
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
                const row = saved ?? await store.readScheduledSocialPost(id, { siteId: claim.siteId, teamId: claim.teamId });
                saved = undefined;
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
            const resolved = await prepareMedia(scheduledPostId, providerId, parts);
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
    return executeHostedScheduledPost(occurrence, execution);
}


const brokerGroupReceipt = z.object({
    operationId: z.string(),
    targets: z.array(z.union([z.object({
        entryDigest: z.string(),
        retained: z.enum(['published', 'partial', 'outcome_unknown']),
    }), z.object({
        entryDigest: z.string(),
        outcome: z.union([
            z.looseObject({ status: z.enum(['published', 'partial', 'outcome_unknown']), publishedAt: z.optional(z.number()),
                posts: z.array(z.object({ id: z.string(), url: z.string(), cid: z.optional(z.string()) })) }),
            z.looseObject({ status: z.literal('failed'), code: z.string() }),
        ]),
    })])),
});

async function* readMediaBody(media: HostedSocialMedia) {
    try {
        yield await media.read(0, media.size);
    } finally {
        media.release?.();
    }
}

/** Broker admission owns the pinned entries and the durable result. Home projects receipts into History. */
export async function executeBrokerScheduledSocialIfPinned(input: ScheduledSocialJob & Readonly<{
    postIds: readonly string[];
    posts: ReadonlyMap<string, CloudScheduledSocialPostRow>;
    workerSignal?: AbortSignal;
    reportScheduledPublication?(published: boolean): void;
    retainReceipt(postId: string, publication: unknown): Promise<boolean>;
}>) {
    const { detectSocialMediaType, selectedScheduledDraft, selectedScheduledOutcome,
        withScheduledOutcome, brokerScheduledPublicationInput, historyError, recordedPublicationTime, SOCIAL_BROKER_PUBLISH_ACTION_ID,
    } = await hostedBrokerPluginImports[SOCIAL_PLUGIN_ID].load();
    const { claim, signal, postIds, posts } = input;
    const draftOf = (value: CloudScheduledSocialPost) =>
        claim.triggerRevision === undefined ? value : selectedScheduledDraft(value, claim.triggerRevision);
    let targets = postIds.map(id => {
        const saved = posts.get(id);
        const draft = saved && draftOf(saved.value);
        return { id, saved, draft };
    });
    let pin = targets.find(target => target.draft?.brokerPublication)?.draft?.brokerPublication;
    if (!pin) return undefined;
    if (claim.manual && !claim.socialBrokerPress) throw refusal('cloud_credential_missing');
    if (!claim.manual && claim.triggerRevision !== undefined && targets.length > 1) {
        const nextRevision = claim.triggerRevision + 1;
        const isCancelled = (outcome: JsonValue | undefined) => isJsonObject(outcome) && outcome.status === 'cancelled';
        const nextDraft = ({ saved }: typeof targets[number]) =>
            saved?.value.approvedDrafts?.find(draft => draft.triggerRevision === nextRevision);
        // A confirmed Stop can leave the old trigger in place. The Broker admits the staged replacement for the same occurrence.
        if (targets.some(target => isCancelled(target.saved?.value.outcome) && isCancelled(nextDraft(target)?.outcome))) {
            targets = targets.filter(target => !isCancelled(target.saved?.value.outcome)).map(target => ({ ...target, draft: nextDraft(target) }));
            if (targets.length === 0) return [];
            pin = targets[0]?.draft?.brokerPublication;
            if (!pin) throw refusal('scheduled_occurrence_mismatch');
        }
    }
    const homeId = await readCurrentServerIdentityId(input.env);
    if (!homeId) throw refusal('broker_operation_unavailable');
    const prepareMedia = prepareScheduledSocialMedia(input, detectSocialMediaType);
    const delivery: ({ deliveryUrl: string } | { bytes: AsyncIterable<Uint8Array> })[] = [];
    const prepared: BrokerScheduledPublicationInput['targets'][number][] = [];
    for (const { id, saved, draft } of targets) {
        const binding = draft?.brokerPublication;
        if (!saved || !draft || !binding || binding.brokerId !== pin.brokerId
            || !isDeepStrictEqual(binding.permission, pin.permission)
            || saved.value.automationId !== claim.automationId || draft.scheduledAt !== claim.causeScheduledFor) {
            throw refusal('scheduled_occurrence_mismatch');
        }
        const parts = await prepareMedia(id, saved.value.account.service.localId, draft.parts);
        prepared.push({ entryDigest: binding.entryDigest, destination: saved.value.account, parts: parts.map(part => ({
            text: part.text, ...(part.article ? { article: part.article } : {}),
            ...(part.media?.length ? { media: part.media.map(media => {
                if (!media.admittedSha256) throw refusal('media_changed');
                delivery.push(media.mediaDeliveryUrl ? { deliveryUrl: media.mediaDeliveryUrl } : { bytes: readMediaBody(media) });
                return { sha256: media.admittedSha256, type: media.type, name: media.name, size: media.size,
                    ...(media.altText === undefined ? {} : { altText: media.altText }) };
            }) } : {}),
        })) });
    }
    const previous = claim.manual && targets[0]?.saved
        ? selectedScheduledOutcome(targets[0].saved.value, claim.triggerRevision) : null;
    const continuationOperationId = previous && typeof previous === 'object' && 'brokerOperationId' in previous
        && typeof previous.brokerOperationId === 'string' ? previous.brokerOperationId : undefined;
    const operand = brokerScheduledPublicationInput.parse({
        targets: prepared, ...(continuationOperationId ? { continuationOperationId } : {}),
    });
    const job = claim.socialBrokerPress ? { press: claim.socialBrokerPress, input: operand } : BrokerScheduledJobV1Schema.parse({
        occurrence: { v: 1, brokerId: pin.brokerId, homeId, kind: 'schedule', permission: pin.permission,
            ownerAccountId: claim.requesterAccountId, actionId: SOCIAL_BROKER_PUBLISH_ACTION_ID, scheduledFor: claim.causeScheduledFor },
        input: operand,
    });
    signal.throwIfAborted();
    // A due job handed off to the Broker settles there even when Home stops the Run.
    const receiptSignal = claim.manual ? signal : input.workerSignal ?? signal;
    const response = delivery.length
        ? await submitPrivateBrokerStreamBody(BROKER_SOCIAL_MEDIA_PATH,
            Readable.toWeb(Readable.from(encodeBrokerSocialMediaRequest(job, delivery))), BrokerJobSuccessV1Schema, receiptSignal, input.env)
        : await submitPrivateBrokerRequest(BROKER_JOBS_PATH_V1, job, BrokerJobSuccessV1Schema, receiptSignal, input.env);
    const receipt = response.ok ? brokerGroupReceipt.safeParse(response.result) : undefined;
    if (response.ok && !receipt?.success) throw refusal('cloud_effect_outcome_unknown');
    if (!response.ok && (claim.manual || (response.errorCode !== 'broker_credential_withdrawn'
        && response.errorCode !== 'broker_credential_replaced'))) throw refusal(response.errorCode);
    const operationId = receipt?.data?.operationId;
    const receipts = response.ok ? receipt?.data?.targets ?? [] : prepared.map(({ entryDigest }) => ({
        entryDigest, outcome: { status: 'failed' as const, code: response.errorCode },
    }));
    if (receipts.length > prepared.length || receipts.some((receipt, index) => receipt.entryDigest !== prepared[index]?.entryDigest)) {
        throw refusal('cloud_effect_outcome_unknown');
    }
    if (!claim.manual) input.reportScheduledPublication?.(receipts.some(target =>
        'outcome' in target && recordedPublicationTime(target.outcome) !== undefined));
    const results: ({ status: 'published' | 'partial' | 'outcome_unknown'; retained?: true } | { status: 'failed'; code: string })[] = [];
    const store = createHostedGrowthStore(claim.requesterAccountId);
    for (const [index, receipt] of receipts.entries()) {
        if ('retained' in receipt) {
            results.push({ status: receipt.retained, retained: true });
            continue;
        }
        const outcome = operationId ? { ...receipt.outcome, brokerOperationId: operationId } : receipt.outcome;
        const target = targets[index]!;
        const saved = target.saved!;
        const previous = selectedScheduledOutcome(saved.value, claim.triggerRevision);
        // A pre-send credential refusal does not replace an earlier publication receipt.
        if ((response.ok || previous == null) && !isDeepStrictEqual(previous, outcome)) {
            try {
                const value = StrictJsonValueSchema.parse(outcome);
                const result = await store.putScheduledSocialPost(
                    withScheduledOutcome(saved.value, value, claim.triggerRevision), saved.revision);
                if (!result.ok) throw refusal(result.error);
            } catch (error) {
                if (outcome.status === 'failed') throw error;
                if (!await input.retainReceipt(target.id, { ...outcome, historyError: historyError(error) })) {
                    throw refusal('cloud_effect_outcome_unknown');
                }
            }
        }
        results.push(outcome);
    }
    if (receipts.length < targets.length) results.push({ status: 'outcome_unknown' });
    return results;
}
