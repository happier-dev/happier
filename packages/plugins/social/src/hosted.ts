import { publishThread } from './providers.js';
import { openNativeProvider } from './providerRegistry.js';
import type { Media, Part, Provider, PublicationOptions, Transport } from './providers/contract.js';

// The existing Home job input is narrower than the provider registry.
export type HostedSocialProvider = 'x' | 'linkedin' | 'bluesky';
export type HostedSocialMedia = Readonly<Pick<Media, 'type' | 'name' | 'altText' | 'deliveryUrl'> & { bytes: Uint8Array }>;
export type HostedSocialPart = Readonly<Pick<Part, 'text' | 'article'> & { media?: readonly HostedSocialMedia[] }>;

/** Consume only material from the requester's admitted grant and resolved Artifact bytes. */
export async function publishHostedSocial(input: {
    provider: Provider; grant: string; parts: readonly HostedSocialPart[];
    previous?: Parameters<typeof publishThread>[2]; publication?: PublicationOptions;
} & Transport) {
    const { provider, grant, http, signal } = input;
    const parts: Part[] = input.parts.map(part => ({
        ...part,
        media: part.media?.map(({ bytes, ...metadata }) => ({
            ...metadata, size: bytes.byteLength, read: async (start, end) => bytes.subarray(start, end),
        })),
    }));
    return publishThread(async () => openNativeProvider(provider, grant, { http, signal }, true), parts, input.previous, input.publication);
}
