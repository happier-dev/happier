import type { JsonValue } from '@happier-dev/plugin-sdk';
import { hashBytes } from './postHash.js';
import { asObject } from './providers/contract.js';
import { sameQualifiedConnectedAccountRef, type QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { defineProtocolArray, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import type { BrokerScheduledPublicationInput } from './brokerSchedule.js';
import { closed, text } from './postRecords.js';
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
type Receipt = (PublishOutcome & { publishedAt: number })
    | { status: 'failed'; code: string };
type TargetReceipt = { entryDigest: string; reviewedPartsDigest: string; outcome: Receipt };

const retainedTarget = defineProtocolObject({
    entryDigest: text,
    reviewedPartsDigest: text,
    outcome: defineProtocolObject({
        status: text,
        posts: defineProtocolArray(defineProtocolObject({
            id: text, url: text, cid: text.optional(),
        }, closed)).optional(),
    }, { policy: 'additive-open/drop' }),
}, { policy: 'additive-open/drop' });

export const isDefinitelyUnsentSocialPublication = (code: string) => code === 'rate_limited' || code === 'verified_unsent';

export async function publishBrokerScheduledGroup({ credentials, input, http, signal, publishProgress, operationId, previous, media }: Readonly<{
    credentials: readonly { entryDigest: string; ref: QualifiedConnectedAccountRef | { savedSecret: string }; grant: string }[];
    input: BrokerScheduledPublicationInput;
    http: Transport['http'];
    signal: AbortSignal;
    publishProgress(result: JsonValue): Promise<void>;
    operationId: string;
    previous?: unknown;
    media?: readonly BrokerSocialMediaSource[];
}>) {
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
        return { ...target, parts, adapter, reviewedPartsDigest, posts };
    });
    if (mediaIndex !== (media?.length ?? 0)) throw refusal('media_changed');
    const receipts: TargetReceipt[] = [];
    for (const { entryDigest, adapter, parts, reviewedPartsDigest, posts: retainedPosts } of targets) {
        signal.throwIfAborted();
        const publishedAt = Date.now();
        const saveProgress = async (posts: readonly Post[], container?: Extract<PublishOutcome, { status: 'outcome_unknown' }>['container']) => {
            const outcome: Receipt = posts.length === parts.length
                ? { status: 'published', posts: [...posts], publishedAt }
                : { status: 'outcome_unknown', posts: [...posts], failedIndex: posts.length, profileUrl: adapter.info.profileUrl,
                    publishedAt, ...(container ? { container } : {}) };
            await publishProgress({ operationId, targets: [...receipts, { entryDigest, reviewedPartsDigest, outcome }] });
        };
        await saveProgress(retainedPosts);
        let outcome: Receipt;
        try {
            outcome = { ...await publishThread(async () => adapter, parts.slice(retainedPosts.length), retainedPosts, {
                key: `${operationId}:${entryDigest}`,
                signal,
                checkpoint: (container, posts) => saveProgress(posts, container),
                onPost: posts => saveProgress(posts),
            }), publishedAt };
        } catch (error) {
            signal.throwIfAborted();
            if (!isPluginError(error)) throw error;
            outcome = { status: 'failed', code: error.code };
        }
        receipts.push({ entryDigest, reviewedPartsDigest, outcome });
        if (outcome.status !== 'published') await publishProgress({ operationId, targets: receipts });
    }
    const first = receipts[0]?.outcome;
    if (first?.status === 'failed' && receipts.every(({ outcome }) => outcome.status === 'failed'
        && isDefinitelyUnsentSocialPublication(outcome.code))) {
        throw refusal(first.code);
    }
    return { operationId, targets: receipts };
}
