import type { Constraints } from './providers/contract.js';
import type { HostedWorkerSecretPurposeV1 } from '@happier-dev/plugin-sdk/secrets';
import { SOCIAL_PURPOSE } from './actionIds.js';

export const xConstraints = { maxLength: 280, lengthUnit: 'weighted', threadSupported: true,
            replyReadSupported: true, maxImages: 4, maxImageSizeBytes: 5_000_000, maxVideoSizeBytes: 8_000_000_000 } as const;
export const linkedinConstraints = { maxLength: 3000, lengthUnit: 'chars', threadSupported: false,
            replyReadSupported: true, maxImages: 20, maxImageSizeBytes: null, maxVideoSizeBytes: 5_000_000_000 } as const;
export const BSKY_DEFAULT_SERVICE = 'https://bsky.social';
export const blueskyConstraints = { maxLength: 300, lengthUnit: 'graphemes', threadSupported: true, replyReadSupported: true,
                maxImages: 4, maxImageSizeBytes: 1_000_000, maxVideoSizeBytes: 100_000_000 } as const;
export const mastodonConstraints = {
    maxLength: 500, lengthUnit: 'chars', threadSupported: true, replyReadSupported: true,
    maxImages: 4, maxImageSizeBytes: null, maxVideoSizeBytes: null,
} as const;
export const devtoConstraints = {
    maxLength: Number.MAX_SAFE_INTEGER, lengthUnit: 'chars', threadSupported: false, replyReadSupported: false,
    maxImages: 0, maxImageSizeBytes: null, maxVideoSizeBytes: 0,
} as const;
const metaConstraints = { lengthUnit: 'chars', threadSupported: false, replyReadSupported: false,
    maxImageSizeBytes: null, maxVideoSizeBytes: null, maxImages: 1 } as const;
export const facebookConstraints = { ...metaConstraints, maxLength: 63_206 } as const;
export const threadsConstraints = { ...metaConstraints, maxLength: 500 } as const;
// Instagram Graph API v24.0 supports carousel media containers.
export const instagramConstraints = { ...metaConstraints, maxLength: 2200, maxImages: 10, mixedMediaSupported: true } as const;

type Auth = 'oauth' | 'token' | 'app-password';

function entry<const Id extends string, const Mode extends Auth, const Cloud extends boolean>(
    id: Id, displayName: string, auth: Mode, cloudEligible: Cloud, constraints: Constraints, connectGuide: string,
    options: { requiresMedia?: boolean; requiresArticleTitle?: boolean; supportsMetrics?: boolean; requiresPublicMediaUrl?: boolean;
        hostedGrantEligible?: (grant: Record<string, unknown>) => boolean } = {},
) {
    return {
        id, auth, displayName, cloudEligible, secretPurpose: cloudEligible ? SOCIAL_PURPOSE : null, connectGuide,
        requiresMedia: options.requiresMedia ?? false, requiresArticleTitle: options.requiresArticleTitle ?? false,
        requiresPublicMediaUrl: options.requiresPublicMediaUrl ?? false,
        supportsMetrics: options.supportsMetrics ?? false,
        supportsThreads: constraints.threadSupported, supportsVideo: constraints.maxVideoSizeBytes !== 0,
        supportsReplies: constraints.replyReadSupported, maxLength: constraints.maxLength, lengthUnit: constraints.lengthUnit,
        hostedGrantEligible: options.hostedGrantEligible,
    };
}

const catalog = [
    entry('x', 'X', 'oauth', true, xConstraints, 'Connect an OAuth application with post and media permissions.'),
    entry('linkedin', 'LinkedIn', 'oauth', true, linkedinConstraints, 'Connect an OAuth application with member publishing permission.'),
    entry('bluesky', 'Bluesky', 'app-password', true, blueskyConstraints, 'Create an app password and enter it with your handle.', {
        supportsMetrics: true, hostedGrantEligible: grant => grant.serviceUrl === BSKY_DEFAULT_SERVICE,
    }),
    entry('instagram', 'Instagram Business or Creator', 'oauth', true, instagramConstraints, 'Connect a professional account with content publishing permission.', { requiresMedia: true, requiresPublicMediaUrl: true }),
    entry('facebook-pages', 'Facebook Pages', 'oauth', true, facebookConstraints, 'Connect the account that manages the Page and enter the Page ID.', { requiresPublicMediaUrl: true }),
    entry('threads', 'Threads', 'oauth', true, threadsConstraints, 'Connect an OAuth application with content publishing permission.', { requiresPublicMediaUrl: true }),
    entry('mastodon', 'Mastodon', 'oauth', false, mastodonConstraints, 'Enter your instance URL and sign in in your browser, or paste an access token.', { supportsMetrics: true }),
    entry('devto', 'Dev.to', 'token', true, devtoConstraints, 'Create a personal API key and enter it to publish articles.', { requiresArticleTitle: true }),
] as const;
type CatalogEntry = typeof catalog[number];

export type NativeSocialProvider = CatalogEntry['id'];
export type HostedSocialProvider = Extract<CatalogEntry, { cloudEligible: true }>['id'];

export const nativeProviders = catalog.map(({ hostedGrantEligible: _eligible, ...descriptor }) => descriptor);
const byId = new Map<string, CatalogEntry>(catalog.map(provider => [provider.id, provider]));

export function nativeProvider(id: string) {
    return byId.get(id);
}

export function isHostedSocialProvider(id: string): id is HostedSocialProvider {
    return nativeProvider(id)?.cloudEligible === true;
}

export function hostedSecretPurpose(id: string, material?: Record<string, unknown>): HostedWorkerSecretPurposeV1 | null {
    const provider = nativeProvider(id);
    if (!provider?.cloudEligible || (material && provider.hostedGrantEligible && !provider.hostedGrantEligible(material))) return null;
    return `growth_${provider.id.replace('-', '_')}_publish` as HostedWorkerSecretPurposeV1;
}

export function hostedProviderForSecretPurpose(purpose: string): HostedSocialProvider | null {
    const provider = nativeProviders.find(candidate => candidate.cloudEligible && hostedSecretPurpose(candidate.id) === purpose);
    return provider && isHostedSocialProvider(provider.id) ? provider.id : null;
}
