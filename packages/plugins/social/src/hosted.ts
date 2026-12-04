import { openNativeProvider, publishThread } from './providers.js';
import type { HostedSocialProvider } from './providerRegistry.js';
import type { Media, Part, PublicationOptions, Transport } from './providers/contract.js';

export { hostedSecretPurpose } from './providerRegistry.js';
export type { HostedSocialProvider } from './providerRegistry.js';
export type HostedSocialMedia = Readonly<Pick<Media, 'type' | 'name' | 'altText' | 'deliveryUrl'> & {
    bytes: Uint8Array; mediaDeliveryUrl?: string;
}>;
export type HostedSocialPart = Readonly<Pick<Part, 'text' | 'article'> & { media?: readonly HostedSocialMedia[] }>;

/** Consume only material from the requester's admitted grant and resolved Artifact bytes. */
export async function publishHostedSocial(input: {
    provider: HostedSocialProvider; grant: string; parts: readonly HostedSocialPart[];
    growthMediaDelivery?(media: HostedSocialMedia, options: { signal: AbortSignal }): Promise<string | undefined>;
    previous?: Parameters<typeof publishThread>[2]; publication?: PublicationOptions;
} & Transport) {
    const { provider, grant, http, signal, growthMediaDelivery } = input;
    const parts: Part[] = input.parts.map(part => ({
        ...part,
        media: part.media?.map(media => {
            const { bytes, mediaDeliveryUrl, ...metadata } = media;
            return {
                ...metadata, deliveryUrl: mediaDeliveryUrl ?? metadata.deliveryUrl, size: bytes.byteLength,
                read: async (start, end) => bytes.subarray(start, end),
                ...(growthMediaDelivery ? { resolveDeliveryUrl: () => growthMediaDelivery(media, { signal }) } : {}),
            };
        }),
    }));
    return publishThread(async () => openNativeProvider(provider, grant, { http, signal }, true), parts, input.previous, input.publication);
}
