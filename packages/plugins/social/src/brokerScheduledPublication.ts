import type { JsonValue } from '@happier-dev/plugin-sdk';
import { hashBytes } from './postHash.js';
import { asObject } from './providers/contract.js';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { BrokerScheduledPublicationInput } from './brokerSchedule.js';
import { closed, publicationTimeFields, text, timestamp } from './postRecords.js';
import { isHostedSocialProvider } from './providerRegistry.js';
import { openNativeProvider, publishThread, validateParts, type PublishOutcome } from './providers.js';
import { refusal, type Media, type Post, type Transport } from './providers/contract.js';

export type BrokerSocialMediaSource = Pick<Media, 'deliveryUrl' | 'read'>;

export function readHostedSocialMediaDeliveryProvider(provider: string) {
    switch (provider) {
        case 'facebook-pages': return 'facebook';
        case 'instagram':
        case 'threads': return provider;
        default: return undefined;
    }
}
type Receipt = (PublishOutcome & { publishedAt?: number })
    | { status: 'failed'; code: string };
type PriorEffect = 'published' | 'partial' | 'outcome_unknown';
type TargetReceipt = { entryDigest: string; reviewedPartsDigest: string } & (
    { outcome: Receipt } | { retained: PriorEffect }
);
type GroupReceipt = { operationId: string; targets: TargetReceipt[] };

const retainedTarget = defineProtocolObject({
    entryDigest: text,
    reviewedPartsDigest: text,
    outcome: defineProtocolObject({
        status: text,
        publishedAt: timestamp.optional(),
        posts: defineProtocolArray(defineProtocolObject({
            id: text, url: text, cid: text.optional(),
        }, closed)).optional(),
    }, { policy: 'additive-open/drop' }),
}, { policy: 'additive-open/drop' });

export const isDefinitelyUnsentSocialPublication = (code: string) => code === 'rate_limited' || code === 'verified_unsent';

export async function publishBrokerScheduledGroup({ credentials, input, http, signal, publishProgress, operationId, previous, manualResults, matchRetainedEntryPins, media }: Readonly<{
    credentials: readonly { entryDigest: string; ref: QualifiedConnectedAccountRef | { savedSecret: string }; grant: string }[];
    input: BrokerScheduledPublicationInput;
    http: Transport['http'];
    signal: AbortSignal;
    publishProgress(result: JsonValue, entryDigest?: string): Promise<void>;
    operationId: string;
    previous?: unknown;
    manualResults?: readonly unknown[];
    matchRetainedEntryPins?(priorPins: readonly string[]): Promise<ReadonlyMap<string, string>>;
    media?: readonly BrokerSocialMediaSource[];
}>): Promise<GroupReceipt> {
    const byDigest = new Map(credentials.map(credential => [credential.entryDigest, credential]));
    if (input.targets.length !== byDigest.size) throw refusal('invalid_input');
    const retainedTargets = asObject(previous).targets;
    const priorByDigest = new Map<string, ReturnType<typeof retainedTarget.parse>>();
    if (Array.isArray(retainedTargets)) {
        for (const receipt of retainedTargets) {
            const parsed = retainedTarget.safeParse(receipt);
            if (parsed.success && !priorByDigest.has(parsed.data.entryDigest)) {
                priorByDigest.set(parsed.data.entryDigest, parsed.data);
            }
        }
    }
    const unmatchedPins = new Set<string>();
    if (input.targets.some(({ entryDigest }) => !priorByDigest.has(entryDigest))) {
        for (const priorPin of priorByDigest.keys()) {
            if (!byDigest.has(priorPin)) unmatchedPins.add(priorPin);
        }
    }
    const earlyReceipts: { entryDigest: string; reviewedPartsDigest: string; status: PriorEffect }[] = [];
    for (const result of manualResults ?? []) {
        const { operationId: priorOperationId, targets: receipts } = asObject(result);
        if (!Array.isArray(receipts)) continue;
        for (const receipt of receipts) {
            const parsed = retainedTarget.safeParse(receipt);
            if (!parsed.success) continue;
            const { entryDigest, reviewedPartsDigest, outcome: { status } } = parsed.data;
            // An explicit continuation can advance the partial receipt named in the press.
            if (status === 'partial' && input.continuationOperationId && priorOperationId === input.continuationOperationId) continue;
            if (status === 'published' || status === 'partial' || status === 'outcome_unknown') {
                earlyReceipts.push({ entryDigest, reviewedPartsDigest, status });
                if (!byDigest.has(entryDigest)) unmatchedPins.add(entryDigest);
            }
        }
    }
    const matches = unmatchedPins.size ? await matchRetainedEntryPins?.([...unmatchedPins]) : undefined;
    for (const [priorPin, currentPin] of matches ?? []) {
        const prior = priorByDigest.get(priorPin);
        if (prior && !priorByDigest.has(currentPin)) priorByDigest.set(currentPin, prior);
    }
    const earlyEffects = new Map<string, { reviewedPartsDigest: string; status: PriorEffect }>();
    for (const { entryDigest, reviewedPartsDigest, status } of earlyReceipts) {
        earlyEffects.set(matches?.get(entryDigest) ?? entryDigest, { reviewedPartsDigest, status });
    }
    let mediaIndex = 0;
    const targets = input.targets.map(target => {
        const credential = byDigest.get(target.entryDigest);
        if (!credential || !('service' in credential.ref) || !sameQualifiedConnectedAccountRef(credential.ref, target.destination)) throw refusal('invalid_input');
        byDigest.delete(target.entryDigest);
        const provider = credential.ref.service.localId;
        if (!isHostedSocialProvider(provider)) throw refusal('unsupported_by_provider');
        const adapter = openNativeProvider(provider, credential.grant, { http, signal }, true);
        const parts = target.parts.map(part => ({
            ...part,
            media: part.media?.map(descriptor => {
                const source = media?.[mediaIndex++];
                if (!source) throw refusal('media_delivery_unavailable');
                const { sha256, ...fields } = descriptor;
                return { ...fields, ...source, admittedSha256: sha256 };
            }),
        }));
        validateParts(adapter, parts);
        const reviewedPartsDigest = hashBytes(JSON.stringify(target.parts));
        const prior = priorByDigest.get(target.entryDigest);
        if (input.continuationOperationId && (!prior || prior.reviewedPartsDigest !== reviewedPartsDigest
            || !['partial', 'failed', 'published'].includes(prior.outcome.status))) {
            throw refusal('cloud_effect_outcome_unknown');
        }
        const posts = prior && prior.outcome.posts || [];
        if (posts.length > parts.length || (prior && prior.outcome.status === 'published' && posts.length !== parts.length)) {
            throw refusal('cloud_effect_outcome_unknown');
        }
        const early = earlyEffects.get(target.entryDigest);
        return { ...target, parts, adapter, reviewedPartsDigest, posts, priorOutcome: prior?.outcome,
            retained: early?.reviewedPartsDigest === reviewedPartsDigest ? early.status : undefined };
    });
    if (mediaIndex !== (media?.length ?? 0)) throw refusal('media_changed');
    const receipts: TargetReceipt[] = [];
    for (const { entryDigest, adapter, parts, reviewedPartsDigest, posts: retainedPosts, priorOutcome, retained } of targets) {
        signal.throwIfAborted();
        if (retained) {
            receipts.push({ entryDigest, reviewedPartsDigest, retained });
            continue;
        }
        const observedAt = Date.now();
        const saveProgress = async (posts: readonly Post[], container?: Extract<PublishOutcome, { status: 'outcome_unknown' }>['container']) => {
            const outcome: Receipt = posts.length === parts.length
                ? { status: 'published', posts: [...posts] }
                : { status: 'outcome_unknown', posts: [...posts], failedIndex: posts.length, profileUrl: adapter.info.profileUrl,
                    ...(container ? { container } : {}) };
            const receipt = { ...outcome, ...publicationTimeFields(outcome, priorOutcome, observedAt) };
            await publishProgress({ operationId, targets: [...receipts, { entryDigest, reviewedPartsDigest, outcome: receipt }] }, entryDigest);
        };
        await saveProgress(retainedPosts);
        let outcome: Receipt;
        try {
            const publication = await publishThread(async () => adapter, parts.slice(retainedPosts.length), retainedPosts, {
                key: `${operationId}:${entryDigest}`,
                signal,
                checkpoint: (container, posts) => saveProgress(posts, container),
                onPost: posts => saveProgress(posts),
            });
            outcome = { ...publication, ...publicationTimeFields(publication, priorOutcome, observedAt) };
        } catch (error) {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            outcome = { status: 'failed', code: error.code };
        }
        receipts.push({ entryDigest, reviewedPartsDigest, outcome });
        if (outcome.status !== 'published') await publishProgress({ operationId, targets: receipts }, entryDigest);
    }
    const first = receipts[0];
    if (first && 'outcome' in first && first.outcome.status === 'failed' && receipts.every(receipt =>
        'outcome' in receipt && receipt.outcome.status === 'failed' && isDefinitelyUnsentSocialPublication(receipt.outcome.code))) {
        throw refusal(first.outcome.code);
    }
    return { operationId, targets: receipts };
}
