import { blueskyAdapter } from './providers/bluesky.js';
import { linkedinAdapter } from './providers/linkedin.js';
import { xAdapter } from './providers/x.js';
import { mastodonProvider } from './providers/mastodon.js';
import { devtoProvider } from './providers/devto.js';
import { facebookProvider, instagramProvider, threadsProvider } from './providers/meta.js';
import { hostedProviderForSecretPurpose, hostedSecretPurpose, nativeProvider, type NativeSocialProvider } from './providerRegistry.js';
import { asObject, field, type Transport } from './providers/contract.js';
import { hasPostContent } from './providers/partRequirements.js';
import { setTimeout as delay } from 'node:timers/promises';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { refusal, type Adapter, type Part, type Post, type PublicationAttempt, type PublicationOptions, type PublicationResult, type Container, type UnconfirmedPublication, asPost, unconfirmedPublication } from './providers/contract.js';

export { xAdapter } from './providers/x.js';
export { linkedinAdapter } from './providers/linkedin.js';
export { BlueskySessions, blueskyAdapter } from './providers/bluesky.js';

export type PublishOutcome =
    | { status: 'published'; posts: Post[] }
    | (UnconfirmedPublication & { posts: Post[]; failedIndex: number; profileUrl: string; container?: Container })
    | { status: 'partial'; posts: Post[]; failedIndex: number; cause: { code: string; details?: JsonValue } };

export function validateParts(adapter: Adapter, parts: readonly Part[]) {
    const constraints = adapter.info.constraints;
    if (parts.length === 0) throw refusal('invalid_input');
    if (parts.length > 1 && !constraints.threadSupported) throw refusal('unsupported_by_provider');
    for (const part of parts) {
        adapter.validatePart?.(part);
        if (adapter.countLength(part.text) > constraints.maxLength) throw refusal('too_long');
        const media = part.media ?? [];
        if (!hasPostContent(part)) throw refusal('invalid_input');
        if (media.length > constraints.maxImages) throw refusal('media_invalid');
        for (const attachment of media) {
            const video = attachment.type === 'video/mp4';
            const limit = video ? constraints.maxVideoSizeBytes : constraints.maxImageSizeBytes;
            if (video && limit === 0) throw refusal('unsupported_by_provider');
            if (attachment.size <= 0 || (limit !== null && attachment.size > limit) ||
                (video && media.length > 1 && !constraints.mixedMediaSupported)) {
                throw refusal('media_invalid');
            }
        }
    }
}

/** Provider observations can close an attempt. Transport failures leave it uncertain. */
export async function lookupPublicationOutcome(adapter: Adapter, container: Container, signal?: AbortSignal) {
    signal?.throwIfAborted();
    try {
        if (adapter.lookupOutcome) return await adapter.lookupOutcome(container);
        const inspection = await adapter.inspectPublication?.(container);
        if (inspection?.status === 'completed') return { status: 'published', post: inspection.post } as const;
        return inspection?.status === 'outcome_unknown' ? inspection : { status: 'outcome_unknown' } as const;
    } catch (error) {
        return unconfirmedPublication(error, signal);
    }
}

/** Continue a checkpoint before finalize; an already-started finalize remains lookup-only. */
export async function resumeRetainedPublication(adapter: Adapter, container: Container, signal: AbortSignal,
    checkpoint: (container: Container) => Promise<void>) {
    if (container.finalizing || adapter.lookupOutcome || !adapter.inspectPublication || !adapter.finalizePublication) {
        return lookupPublicationOutcome(adapter, container, signal);
    }
    const result = await finishContainer({ signal }, container, { checkpoint },
        adapter.inspectPublication, adapter.finalizePublication).catch((error: unknown) => {
        const outcome = unconfirmedPublication(error, signal);
        if (outcome.code) return outcome;
        throw error;
    });
    return result.status === 'completed' ? { status: 'published' as const, post: result.post }
        : result.status === 'failed' ? { status: 'not_published' as const }
        : result;
}

export async function publishThread(acquire: () => Promise<Adapter>, parts: readonly Part[], previous: readonly Post[] = [], options: PublicationOptions = {}): Promise<PublishOutcome> {
    const adapter = await acquire();
    validateParts(adapter, parts);
    const posts = [...previous];
    const { checkpoint, onPost, signal, ...attempt } = options;
    for (const [index, part] of parts.entries()) {
        const countBefore = posts.length;
        let container = index === 0 ? attempt.resume : undefined;
        try {
            const parent = posts.at(-1);
            const key = options.key === undefined ? undefined : `${options.key}:${previous.length + index}`;
            const result: PublicationResult = container && (container.finalizing || adapter.lookupOutcome) ? { status: 'outcome_unknown' }
                : await adapter.createPublication(part, parent ? { parent, root: posts[0]! } : undefined, {
                    ...attempt, key, resume: container,
                    async checkpoint(next) {
                        container = next;
                        await checkpoint?.(next, posts);
                    },
                });
            if (result.status === 'outcome_unknown') {
                const lookup = !result.code && container && (container.finalizing || adapter.lookupOutcome)
                    ? await lookupPublicationOutcome(adapter, container, signal) : result;
                if (lookup.status === 'published') {
                    posts.push(lookup.post);
                    continue;
                }
                if (lookup.status === 'not_published') throw refusal('verified_unsent');
                return { ...lookup, posts, failedIndex: previous.length + index,
                    profileUrl: adapter.info.profileUrl, ...(container ? { container } : {}) };
            }
            posts.push(asPost(result));
        } catch (error) {
            if (!posts.length) signal?.throwIfAborted();
            if (signal?.aborted || (isPluginError(error) && error.code === 'outcome_unknown')) {
                return { status: 'outcome_unknown', posts, failedIndex: previous.length + index, profileUrl: adapter.info.profileUrl,
                    ...(container ? { container } : {}) };
            }
            if (!posts.length) throw error;
            const cause = isPluginError(error) ? { code: error.code, ...(error.details !== undefined ? { details: error.details } : {}) }
                : { code: 'provider_unavailable' };
            return { status: 'partial', posts, failedIndex: previous.length + index, cause };
        } finally {
            part.media?.forEach(media => media.release?.());
            if (onPost && posts.length > countBefore) await onPost(posts);
        }
    }
    return { status: 'published', posts };
}

export async function waitForContainer(
    { signal }: { signal: AbortSignal }, container: Container, options: PublicationAttempt,
    inspect: NonNullable<Adapter['inspectPublication']>,
) {
    const sleep = options.sleep ?? ((ms: number) => delay(ms, undefined, { signal }));
    for (;;) {
        signal.throwIfAborted();
        const result = await inspect(container);
        if (result.status !== 'ready' && result.status !== 'processing') return result;
        if (container.finalizing) return { status: 'outcome_unknown' } as const;
        if (container.expiresAt !== undefined && Date.now() >= container.expiresAt) {
            return { status: 'failed', cause: { code: 'provider_container_expired' } } as const;
        }
        if (result.status === 'ready') return result;
        await sleep(result.retryAfterMs);
    }
}

export async function finishContainer(
    io: { signal: AbortSignal }, container: Container, options: PublicationAttempt,
    inspect: NonNullable<Adapter['inspectPublication']>, finalize: NonNullable<Adapter['finalizePublication']>,
) {
    const result = await waitForContainer(io, container, options, inspect);
    if (result.status !== 'ready') return result;
    await options.checkpoint?.({ ...container, finalizing: true });
    return finalize(container);
}

const required = (value: unknown) => field(value, 'reconnect_required');
function tokenGrant(grant: Record<string, unknown>) {
    const identity = asObject(grant.identity);
    return { token: required(grant.token), identity: {
        id: required(identity.id), handle: required(identity.handle), displayName: required(identity.displayName),
        profileUrl: typeof identity.profileUrl === 'string' ? identity.profileUrl : '',
    }, scopes: Array.isArray(grant.scopes) ? grant.scopes.filter(value => typeof value === 'string') : [] };
}
type Open = (io: Transport, grant: Record<string, unknown>) => Adapter;
const open = {
    x: (io, grant) => xAdapter(io, tokenGrant(grant)),
    linkedin: (io, grant) => linkedinAdapter(io, tokenGrant(grant)),
    bluesky: (io, grant) => {
        const session = asObject(grant.session);
        return blueskyAdapter(io, required(grant.serviceUrl), {
            did: required(session.did), handle: required(session.handle),
            accessJwt: required(session.accessJwt), refreshJwt: required(session.refreshJwt),
            ...(typeof session.pdsHost === 'string' ? { pdsHost: session.pdsHost } : {}),
        });
    },
    mastodon: (io, grant) => mastodonProvider(io, {
        ...tokenGrant(grant), origin: required(grant.origin), configuration: asObject(grant.configuration),
    }),
    devto: (io, grant) => devtoProvider(io, tokenGrant(grant)),
    instagram: (io, grant) => instagramProvider(io, tokenGrant(grant)),
    'facebook-pages': (io, grant) => facebookProvider(io, tokenGrant(grant)),
    threads: (io, grant) => threadsProvider(io, tokenGrant(grant)),
} satisfies Record<NativeSocialProvider, Open>;

export function openNativeProvider(id: string, material: string, io: Transport, hosted = false) {
    const descriptor = nativeProvider(id);
    if (!descriptor) throw refusal('unsupported_by_provider');
    let grant: Record<string, unknown>;
    try { grant = asObject(JSON.parse(material)); }
    catch { throw refusal('reconnect_required'); }
    if (hosted && !hostedSecretPurpose(id, grant)) throw refusal('unsupported_by_provider');
    return open[descriptor.id](io, grant);
}

/** Classify retained Social material before a Home worker spends its one admitted provider effect. */
export function readHostedSocialGrantFreshness(input: Readonly<{
    purpose: string; grant: string; nowMs?: number;
}>): 'valid' | 'expired' | 'invalid' {
    const provider = hostedProviderForSecretPurpose(input.purpose);
    if (!provider) return 'invalid';
    let grant: Record<string, unknown>;
    try { grant = asObject(JSON.parse(input.grant)); }
    catch { return 'invalid'; }
    if (grant.expiresAtMs !== undefined && (typeof grant.expiresAtMs !== 'number' || !Number.isFinite(grant.expiresAtMs))) return 'invalid';
    if (typeof grant.expiresAtMs === 'number' && grant.expiresAtMs <= (input.nowMs ?? Date.now())) return 'expired';
    if (provider === 'bluesky') return grant.session && typeof grant.session === 'object' ? 'valid' : 'invalid';
    if (typeof grant.token === 'string' && grant.token.length > 0) return 'valid';
    return 'invalid';
}

/** Bind a standalone Home credential to the exact selected Social account. */
export function readHostedSocialGrantAccountId(input: Readonly<{ purpose: string; grant: string }>): string | null {
    const provider = hostedProviderForSecretPurpose(input.purpose);
    if (!provider) return null;
    let grant: Record<string, unknown>;
    try { grant = asObject(JSON.parse(input.grant)); }
    catch { return null; }
    const identity = provider === 'bluesky' ? asObject(grant.session) : asObject(grant.identity);
    const accountId = provider === 'bluesky' ? identity.did : identity.id;
    return typeof accountId === 'string' && accountId.length > 0 ? accountId : null;
}
