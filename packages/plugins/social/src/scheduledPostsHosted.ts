import type { HostedSocialProvider } from './providerRegistry.js';
import { openNativeProvider } from './providers.js';
import type { Media, Part, Transport } from './providers/contract.js';

export {
    brokerScheduledPublicationInput, describeBrokerSocialPart, SOCIAL_BROKER_PUBLISH_ACTION_ID, type BrokerScheduledPublicationInput,
} from './brokerSchedule.js';
export type { BrokerSocialMediaSource } from './brokerScheduledPublication.js';
export { hostedProviderForSecretPurpose, hostedSecretPurpose, isHostedSocialProvider } from './providerRegistry.js';
export { SOCIAL_ACTIONS, SOCIAL_PLUGIN_ID } from './actionIds.js';
export {
    connectedAccounts, invokeHostedSocialCredential, readHostedSocialCredentialLifecycle,
    readHostedSocialOAuthAuthorizationOrigin, socialHostedOAuth,
} from './accounts.js';
export {
    historyError, publicationTimeFields, recordedPublicationTime, retainedScheduledPublication,
    scheduledPosts, selectedScheduledDraft, selectedScheduledOutcome, withScheduledOutcome,
} from './postRecords.js';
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
