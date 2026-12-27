import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import { measureApprovalPostLength } from '@happier-dev/plugin-sdk/actions';
import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import type { plugin } from './manifest.js';
import type { ProviderDescriptor } from './providerProtocol.js';
import { refusal, type Adapter, type Part } from './providers/contract.js';
import { finishContainer } from './providers.js';

type SocialProviderPoint = (typeof plugin)['contributionPoints']['providers'];
let registeredProviderPoint: SocialProviderPoint | undefined;

export function registerSocialProviderPoint(point: SocialProviderPoint): void {
    registeredProviderPoint = point;
}

async function admittedProviders({ services, signal }: PluginInvocationContext) {
    if (!registeredProviderPoint || services.availability?.('targetedContributions').status !== 'available') return [];
    const observation = services.targetedContributions.observeForSelf(registeredProviderPoint, { onInvalidated() {} });
    try {
        return (await observation.readCurrent({ signal })).contributions;
    } finally {
        observation.dispose();
    }
}

export async function contributedDescriptors(
    context: PluginInvocationContext,
): Promise<(ProviderDescriptor & { service: QualifiedConnectedAccountRef['service'] })[]> {
    return (await admittedProviders(context)).map(entry => ({
        ...entry.descriptor, service: { pluginId: entry.contributor.pluginId, localId: entry.descriptor.id },
    }));
}

function toProviderPart({ text, article, media }: Part) {
    return { text, ...(article ? { article } : {}), ...(media?.length ? {
        media: media.map(({ artifact, altText }) => {
            if (!artifact) throw refusal('media_delivery_unavailable');
            return { ...artifact, ...(altText ? { altText } : {}) };
        }),
    } : {}) };
}

async function admittedProvider(context: PluginInvocationContext, account: QualifiedConnectedAccountRef) {
    const matches = (await admittedProviders(context)).filter(entry =>
        entry.contributor.pluginId === account.service.pluginId && entry.descriptor.id === account.service.localId);
    if (matches.length !== 1) throw refusal('unsupported_by_provider');
    return matches[0]!;
}

export async function readContributedPostMetrics(context: PluginInvocationContext, account: QualifiedConnectedAccountRef, postId: string) {
    const { operations: { readPostMetrics } } = await admittedProvider(context, account);
    if (!readPostMetrics) return { status: 'unsupported' } as const;
    const { asOf, counts } = await context.services.actions.executeAdmittedTargetedOperation(readPostMetrics,
        { account, postId }, { signal: context.signal });
    return { status: 'available', asOf, counts: Object.fromEntries(counts.map(({ name, value }) => [name, value])) } as const;
}

export async function openContributedProvider(context: PluginInvocationContext, account: QualifiedConnectedAccountRef): Promise<Adapter> {
    const { services, signal } = context;
    const { descriptor, operations } = await admittedProvider(context, account);
    const execute = services.actions.executeAdmittedTargetedOperation;
    const details = await execute(operations.accountInfo, { account }, { signal });
    const inspect = operations.inspectPublication;
    const finalize = operations.finalizePublication;
    const lookup = operations.lookupOutcome;
    const replies = operations.listReplies;
    const reply = operations.reply;
    const inspectPublication = inspect ? (container: Parameters<NonNullable<Adapter['inspectPublication']>>[0]) =>
        execute(inspect, { account, container }, { signal }) : undefined;
    const finalizePublication = finalize ? (container: Parameters<NonNullable<Adapter['finalizePublication']>>[0]) =>
        execute(finalize, { account, container }, { signal }) : undefined;
    return {
        info: { ...details, provider: descriptor.id },
        countLength: text => measureApprovalPostLength(text, details.constraints.lengthUnit),
        async createPublication(part, target, options = {}) {
            const result = options.resume ? { status: 'outcome_unknown' as const, container: options.resume } :
                await execute(operations.createPublication, {
                    account, part: toProviderPart(part), ...(target ? { target } : {}), ...(options.key ? { key: options.key } : {}),
                }, { signal });
            if (result.status === 'outcome_unknown' && result.container) {
                if (!options.resume) await options.checkpoint?.(result.container);
                if (inspectPublication && finalizePublication) {
                    return finishContainer(context, result.container, options, inspectPublication, finalizePublication);
                }
            }
            return result;
        },
        inspectPublication, finalizePublication,
        ...(lookup ? { lookupOutcome: (container: Parameters<NonNullable<Adapter['lookupOutcome']>>[0]) =>
            execute(lookup, { account, container }, { signal }) } : {}),
        ...(replies ? { listReplies: (postId, cursor) =>
            execute(replies, { account, postId, ...(cursor ? { cursor } : {}) }, { signal }) } : {}),
        ...(reply ? { reply: (postId, part, rootPostId, key) =>
            execute(reply, { account, postId, part: toProviderPart(part), ...(rootPostId ? { rootPostId } : {}), ...(key ? { key } : {}) }, { signal }) } : {}),
    };
}
