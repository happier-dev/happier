import { instagramConstraints, facebookConstraints, threadsConstraints } from '../providerRegistry.js';
import { finishContainer, waitForContainer } from '../providers.js';
import { missingPostRequirement } from './partRequirements.js';
import {
    asObject, field, jsonBody, list, publication, refusal, request,
    type Adapter, type Container, type Grant, type Inspection, type Media, type Transport,
} from './contract.js';

export const INSTAGRAM_GRAPH = 'https://graph.instagram.com';
export const FACEBOOK_GRAPH = 'https://graph.facebook.com';
export const FACEBOOK_VIDEO = 'https://graph-video.facebook.com';
export const THREADS_GRAPH = 'https://graph.threads.net';
export const META_GRAPH_VERSION = '/v24.0';
const containerLifetime = 24 * 60 * 60 * 1000;
const MAX_CAROUSEL_CONCURRENCY = 6;

function newContainer(id: unknown): Container {
    const createdAt = Date.now();
    return { id: field(id), createdAt, expiresAt: createdAt + containerLifetime };
}

function graph(io: Transport, token: string) {
    return async (url: string, values?: Record<string, string>, effect = false) => {
        const result = jsonBody(await request(io, { url, ...(values ? {
            method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: Buffer.from(new URLSearchParams(values).toString()),
        } : {}) }, { token, publication: effect }));
        return result;
    };
}

async function mediaUrl(media: Media) {
    const delivery = media.deliveryUrl ?? await media.resolveDeliveryUrl?.();
    const url = delivery && URL.parse(delivery);
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.hash) throw refusal('media_delivery_unavailable');
    return url.href;
}

function mediaFields(media: Media, url: string, ig: boolean, carousel: boolean): Record<string, string> {
    if (media.type === 'video/mp4') return { media_type: ig && !carousel ? 'REELS' : 'VIDEO', video_url: url };
    return {
        ...(ig ? {} : { media_type: 'IMAGE' }), image_url: url,
        ...(media.altText ? { alt_text: media.altText } : {}),
    };
}

function containerProvider(io: Transport, { identity, token }: Grant, network: 'instagram' | 'threads'): Adapter {
    const ig = network === 'instagram';
    const root = ig ? INSTAGRAM_GRAPH + META_GRAPH_VERSION : THREADS_GRAPH + '/v1.0';
    const owner = root + '/' + encodeURIComponent(identity.id);
    const requestGraph = graph(io, token);
    const inspectPublication = async ({ id }: Container): Promise<Inspection> => {
        const status = await requestGraph(root + '/' + encodeURIComponent(id) + (ig ? '?fields=status_code' : '?fields=status,error_message'));
        switch (ig ? status.status_code : status.status) {
            case 'FINISHED': return { status: 'ready' };
            case 'IN_PROGRESS': return { status: 'processing', retryAfterMs: 60_000 };
            case 'ERROR': return { status: 'failed', cause: { code: 'media_invalid' } };
            case 'EXPIRED': return { status: 'failed', cause: { code: 'provider_container_expired' } };
            default: return { status: 'outcome_unknown' };
        }
    };
    const finalizePublication: NonNullable<Adapter['finalizePublication']> = ({ id }) => publication(async () => {
        const result = await requestGraph(owner + (ig ? '/media_publish' : '/threads_publish'), { creation_id: id }, true);
        const postId = field(result.id, 'outcome_unknown');
        let url = identity.profileUrl;
        try {
            const media = await requestGraph(root + '/' + encodeURIComponent(postId) + '?fields=permalink');
            if (typeof media.permalink === 'string') url = media.permalink;
        } catch { /* The provider already confirmed the publication ID. */ }
        return { id: postId, url };
    });
    const createPublication: Adapter['createPublication'] = async (part, _reply, options = {}) => {
        if (options.resume) return finishContainer(io, options.resume, options, inspectPublication, finalizePublication);
        const media = part.media ?? [];
        const urls = await Promise.all(media.map(mediaUrl));
        const quotaPath = ig ? '/content_publishing_limit' : '/threads_publishing_limit';
        const quota = list((await requestGraph(owner + quotaPath + '?fields=quota_usage,config')).data)[0];
        const limit = asObject(quota?.config).quota_total;
        if (typeof quota?.quota_usage !== 'number' || typeof limit !== 'number') throw refusal('provider_unavailable');
        if (quota.quota_usage >= limit) throw refusal('rate_limited');
        const edge = owner + (ig ? '/media' : '/threads');
        const first = media[0];
        let fields: Record<string, string>;
        if (ig && media.length > 1) {
            const children = new Array<string>(media.length);
            const inspections = new Array<Exclude<Awaited<ReturnType<typeof waitForContainer>>, { status: 'ready' }> | undefined>(media.length);
            const concurrency = Math.min(MAX_CAROUSEL_CONCURRENCY, media.length);
            let nextIndex = 0;
            let failed = false;
            await Promise.all(Array.from({ length: concurrency }, async () => {
                while (!failed) {
                    io.signal.throwIfAborted();
                    const index = nextIndex++;
                    if (index >= media.length) return;
                    const attachment = media[index]!;
                    try {
                        const child = newContainer((await requestGraph(edge, {
                            ...mediaFields(attachment, urls[index]!, ig, true), is_carousel_item: 'true',
                        })).id);
                        if (attachment.type === 'video/mp4') {
                            const inspection = await waitForContainer(io, child, options, inspectPublication);
                            if (inspection.status !== 'ready') {
                                inspections[index] = inspection;
                                failed = true;
                                return;
                            }
                        }
                        children[index] = child.id;
                    } catch (error) {
                        failed = true;
                        throw error;
                    }
                }
            }));
            const nonReady = inspections.find(inspection => inspection !== undefined);
            if (nonReady) return nonReady;
            fields = { media_type: 'CAROUSEL', children: children.join(',') };
        } else {
            fields = first ? mediaFields(first, urls[0]!, ig, false) : { media_type: 'TEXT' };
        }
        const result = await requestGraph(edge, {
            ...(ig ? { caption: part.text } : { text: part.text }),
            ...fields,
        });
        const container = newContainer(result.id);
        await options.checkpoint?.(container);
        return finishContainer(io, container, options, inspectPublication, finalizePublication);
    };
    return {
        info: { ...identity, provider: network, constraints: ig ? instagramConstraints : threadsConstraints },
        countLength: text => [...text].length,
        validatePart: part => {
            const missing = missingPostRequirement(network, part);
            if (missing) throw refusal(missing);
            if (ig && part.media?.some(media => media.type === 'image/png')) throw refusal('media_invalid');
        },
        createPublication, inspectPublication, finalizePublication,
    };
}

export function instagramProvider(io: Transport, grant: Grant) { return containerProvider(io, grant, 'instagram'); }
export function threadsProvider(io: Transport, grant: Grant) { return containerProvider(io, grant, 'threads'); }

export function facebookProvider(io: Transport, { identity, token }: Grant): Adapter {
    const owner = META_GRAPH_VERSION + '/' + encodeURIComponent(identity.id);
    const call = graph(io, token);
    const observeVideo = async (id: string) => {
        const video = await call(FACEBOOK_GRAPH + META_GRAPH_VERSION + '/' + encodeURIComponent(id) + '?fields=published,status,permalink_url');
        const state = asObject(video.status).video_status;
        if (video.published === true && state === 'ready') return { status: 'published', post: {
            id, url: typeof video.permalink_url === 'string'
                ? new URL(video.permalink_url, 'https://www.facebook.com').href : 'https://www.facebook.com/' + encodeURIComponent(id),
        } } as const;
        if (video.published === false && state === 'error') return { status: 'not_published' } as const;
        if (state === 'processing') return { status: 'processing' } as const;
        return { status: 'outcome_unknown' } as const;
    };
    const lookupOutcome: NonNullable<Adapter['lookupOutcome']> = async ({ id }) => {
        const observed = await observeVideo(id);
        return observed.status === 'processing' ? { status: 'outcome_unknown' } : observed;
    };
    const inspectPublication = async ({ id }: Container): Promise<Inspection> => {
        const observed = await observeVideo(id);
        if (observed.status === 'published') return { status: 'completed', post: observed.post };
        if (observed.status === 'not_published') return { status: 'failed', cause: { code: 'media_invalid' } };
        if (observed.status === 'processing') return { status: 'processing', retryAfterMs: 60_000 };
        return observed;
    };
    const watchVideo = async (container: Container, options: Parameters<Adapter['createPublication']>[2] = {}) => {
        try {
            const result = await waitForContainer(io, container, options, inspectPublication);
            return result.status === 'ready' ? { status: 'outcome_unknown' } as const : result;
        } catch {
            // The upload already requested publication, so a failed observation cannot authorize a retry.
            io.signal.throwIfAborted();
            return { status: 'outcome_unknown' } as const;
        }
    };
    return {
        info: { ...identity, provider: 'facebook-pages', constraints: facebookConstraints },
        countLength: text => [...text].length,
        inspectPublication, lookupOutcome,
        async createPublication(part, _reply, options = {}) {
            if (options.resume) return watchVideo(options.resume, options);
            const media = part.media?.[0];
            const url = media ? await mediaUrl(media) : undefined;
            if (media?.type === 'video/mp4' && url) {
                // The video upload also requests publication. Wait for the provider's encoding result.
                const result = await call(FACEBOOK_VIDEO + owner + '/videos', { file_url: url, description: part.text, published: 'true' }, true);
                const container = { id: field(result.id, 'outcome_unknown'), createdAt: Date.now() };
                try { await options.checkpoint?.({ ...container, finalizing: true }); }
                catch { return { status: 'outcome_unknown' }; }
                return watchVideo(container, options);
            }
            return publication(async () => {
                const link = part.text.match(/https?:\/\/[^\s<>()]+/u)?.[0];
                const result = url
                    ? await call(FACEBOOK_GRAPH + owner + '/photos', { url, caption: part.text,
                        ...(media?.altText ? { alt_text_custom: media.altText } : {}) }, true)
                    : await call(FACEBOOK_GRAPH + owner + '/feed', { message: part.text, ...(link ? { link } : {}) }, true);
                const id = field(result.post_id ?? result.id, 'outcome_unknown');
                return { id, url: 'https://www.facebook.com/' + encodeURIComponent(id) };
            });
        },
    };
}
