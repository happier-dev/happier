import type { QualifiedConnectedAccountRef } from '@happier-dev/plugin-sdk/connected-accounts';
import { defineProtocolArray, defineProtocolObject } from '@happier-dev/plugin-sdk/protocol';
import { connectedAccounts } from './accounts.js';
import { SOCIAL_ACTIONS, socialActionId } from './actionIds.js';
import { closed, text } from './postRecords.js';
import { isHostedSocialProvider, nativeProvider, nativeProviders, type HostedSocialProvider } from './providerRegistry.js';
import { openNativeProvider, publishThread } from './providers.js';
import { refusal, type Media, type Part, type Transport } from './providers/contract.js';

export { hostedProviderForSecretPurpose, hostedSecretPurpose, isHostedSocialProvider } from './providerRegistry.js';
export { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from './actionIds.js';
export {
    connectedAccounts, invokeHostedSocialCredential, readHostedSocialCredentialLifecycle,
    readHostedSocialOAuthAuthorizationOrigin, socialHostedOAuth,
} from './accounts.js';
export { historyError, retainedScheduledPublication, scheduledPosts, selectedScheduledDraft, selectedScheduledOutcome, withScheduledOutcome } from './postRecords.js';
export { detectSocialMediaType } from './media.js';
export { readHostedSocialGrantFreshness, readHostedSocialGrantAccountId } from './providers.js';
export type { HostedSocialProvider } from './providerRegistry.js';
export { canEditFailedScheduledPost, canReconcileScheduledPostOutcome, executeHostedScheduledPost } from './scheduled.js';
export type { ScheduledOccurrence, ScheduledPostStore, ScheduledPublishExecution } from './scheduled.js';

export type HostedSocialMedia = Readonly<Pick<Media, 'type' | 'name' | 'altText' | 'deliveryUrl' | 'read' | 'release'> & {
    size: number; admittedSha256?: string; mediaDeliveryUrl?: string;
}>;
export type HostedSocialPart = Readonly<Pick<Part, 'text' | 'article'> & { media?: readonly HostedSocialMedia[] }>;

export function openHostedSocialProvider(provider: HostedSocialProvider, grant: string, transport: Transport) {
    return openNativeProvider(provider, grant, transport, true);
}

const publishTextInput = defineProtocolObject({
    parts: defineProtocolArray(defineProtocolObject({ text }, closed), { minItems: 1 }),
}, closed);

type HostedSocialOperationCredential = Readonly<{
    entryDigest: string;
    ref: QualifiedConnectedAccountRef | { savedSecret: string };
    grant: string;
}>;

const publishAuthenticationModes: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
    nativeProviders
        .filter(provider => provider.cloudEligible)
        .map(provider => [provider.id, [connectedAccounts[provider.id].declaration.authentication.defaultModeId]]),
);


export const socialHostedOperations = [{
    id: 'publish-text',
    actionId: socialActionId(SOCIAL_ACTIONS.publish),
    inputSchema: publishTextInput,
    effect: 'write',
    authenticationModeIds: publishAuthenticationModes,
    async run({ credentials, input, http, signal }: Readonly<{
        credentials: readonly HostedSocialOperationCredential[];
        input: ReturnType<typeof publishTextInput.parse>;
        http: Transport['http'];
        signal: AbortSignal;
    }>) {
        // The signed operation selects its destination with the admitted entry pin.
        const credential = credentials[0];
        if (!credential || !('service' in credential.ref) || credentials.length !== 1) throw refusal('invalid_input');
        const provider = credential.ref.service.localId;
        const descriptor = nativeProvider(provider);
        if (!isHostedSocialProvider(provider) || !descriptor || descriptor.requiresMedia || descriptor.requiresArticleTitle) {
            throw refusal('unsupported_by_provider');
        }
        const outcome = await publishThread(
            async () => openHostedSocialProvider(provider, credential.grant, { http, signal }),
            input.parts, [], { signal },
        );
        if (outcome.status === 'outcome_unknown') throw refusal('outcome_unknown');
        return outcome;
    },
}] as const;

/** Prepare admitted Artifact operands through the one hosted media adapter. */
export function prepareHostedSocialParts(parts: readonly HostedSocialPart[], options: {
    signal: AbortSignal;
    growthMediaDelivery?(media: HostedSocialMedia, options: { signal: AbortSignal }): Promise<string | undefined>;
}): Part[] {
    const { signal, growthMediaDelivery } = options;
    return parts.map(part => ({
        ...part,
        media: part.media?.map(media => {
            const { mediaDeliveryUrl, ...metadata } = media;
            return {
                ...metadata, deliveryUrl: mediaDeliveryUrl ?? metadata.deliveryUrl,
                ...(growthMediaDelivery ? { resolveDeliveryUrl: () => growthMediaDelivery(media, { signal }) } : {}),
            };
        }),
    }));
}

export { creatorWorkflows, readProviderFeedback, readWeeklyLearningDocument, SOCIAL_WEEKLY_LEARNING } from './workflows.js';
export { readAdmittedPublicPostMetrics, readPostSiteVisits } from './posting.js';
