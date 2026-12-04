import type { JsonValue } from '@happier-dev/plugin-sdk';
import { isPluginError } from '@happier-dev/plugin-sdk/errors';
import { refusal, type Adapter, type Part, type Post } from './providers/contract.js';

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

export async function publishThread(acquire: () => Promise<Adapter>, parts: readonly Part[], previous: readonly Post[] = []): Promise<PublishOutcome> {
    const adapter = await acquire();
    validateParts(adapter, parts);
    const posts = [...previous];
    for (const [index, part] of parts.entries()) {
        try {
            const parent = posts.at(-1);
            posts.push(await adapter.publish(part, parent ? { parent, root: posts[0]! } : undefined));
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
