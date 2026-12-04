import { setTimeout as delay } from 'node:timers/promises';
import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { refusal, type Adapter, type Part, type Post, type PublicationAttempt, type PublicationOptions, type Container, asPost } from './providers/contract.js';

export { xAdapter } from './providers/x.js';
export { linkedinAdapter } from './providers/linkedin.js';
export { BlueskySessions, blueskyAdapter } from './providers/bluesky.js';

export type PublishOutcome =
    | { status: 'published'; posts: Post[] }
    | { status: 'outcome_unknown'; posts: Post[]; failedIndex: number; profileUrl: string }
    | { status: 'partial'; posts: Post[]; failedIndex: number; cause: { code: string; details?: JsonValue } };

export function validateParts(adapter: Adapter, parts: readonly Part[]) {
    const constraints = adapter.info.constraints;
    if (parts.length === 0) throw refusal('invalid_input');
    if (parts.length > 1 && !constraints.threadSupported) throw refusal('unsupported_by_provider');
    for (const part of parts) {
        adapter.validatePart?.(part);
        if (adapter.countLength(part.text) > constraints.maxLength) throw refusal('too_long');
        const media = part.media ?? [];
        if (!part.text.trim() && !media.length) throw refusal('invalid_input');
        if (media.length > constraints.maxImages) throw refusal('media_invalid');
        for (const attachment of media) {
            const video = attachment.type === 'video/mp4';
            const limit = video ? constraints.maxVideoSizeBytes : constraints.maxImageSizeBytes;
            if (video && limit === 0) throw refusal('unsupported_by_provider');
            if (attachment.size <= 0 || (limit !== null && attachment.size > limit) || (video && media.length > 1)) {
                throw refusal('media_invalid');
            }
        }
    }
}

export async function publishThread(acquire: () => Promise<Adapter>, parts: readonly Part[], previous: readonly Post[] = [], options: PublicationOptions = {}): Promise<PublishOutcome> {
    const adapter = await acquire();
    validateParts(adapter, parts);
    const posts = [...previous];
    const { checkpoint, ...attempt } = options;
    for (const [index, part] of parts.entries()) {
        try {
            const parent = posts.at(-1);
            const key = options.key === undefined ? undefined : `${options.key}:${previous.length + index}`;
            posts.push(asPost(await adapter.createPublication(part, parent ? { parent, root: posts[0]! } : undefined, {
                ...attempt, key, resume: index === 0 ? attempt.resume : undefined,
                checkpoint: checkpoint && (container => checkpoint(container, posts)),
            })));
        } catch (error) {
            if (isPluginError(error) && error.code === 'outcome_unknown') {
                return { status: 'outcome_unknown', posts, failedIndex: previous.length + index, profileUrl: adapter.info.profileUrl };
            }
            if (!posts.length) throw error;
            const cause = isPluginError(error) ? { code: error.code, ...(error.details !== undefined ? { details: error.details } : {}) }
                : { code: 'provider_unavailable' };
            return { status: 'partial', posts, failedIndex: previous.length + index, cause };
        }
    }
    return { status: 'published', posts };
}

export async function finishContainer(
    { signal }: { signal: AbortSignal }, container: Container, options: PublicationAttempt,
    inspect: NonNullable<Adapter['inspectPublication']>, finalize: NonNullable<Adapter['finalizePublication']>,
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
        if (result.status === 'ready') {
            await options.checkpoint?.({ ...container, finalizing: true });
            return finalize(container);
        }
        await sleep(result.retryAfterMs);
    }
}
