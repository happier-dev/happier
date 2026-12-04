import { finishContainer } from '../providers.js';
import { missingPostRequirement } from './partRequirements.js';
import {
    asObject, field, jsonBody, list, publication, refusal, request,
    type Adapter, type Container, type Grant, type Inspection, type Part, type Transport,
} from './contract.js';

export const INSTAGRAM_GRAPH = 'https://graph.instagram.com';
export const FACEBOOK_GRAPH = 'https://graph.facebook.com';
export const FACEBOOK_VIDEO = 'https://graph-video.facebook.com';
export const THREADS_GRAPH = 'https://graph.threads.net';
export const META_GRAPH_VERSION = '/v24.0';
const containerLifetime = 24 * 60 * 60 * 1000;
const metaConstraints = { lengthUnit: 'chars', threadSupported: false, replyReadSupported: false,
    maxImageSizeBytes: null, maxVideoSizeBytes: null, maxImages: 1 } as const;
export const instagramConstraints = { ...metaConstraints, maxLength: 2200 } as const;
export const facebookConstraints = { ...metaConstraints, maxLength: 63_206 } as const;
export const threadsConstraints = { ...metaConstraints, maxLength: 500 } as const;

function graph(io: Transport, token: string) {
    return async (url: string, values?: Record<string, string>, effect = false) => {
        const result = jsonBody(await request(io, { url, ...(values ? {
            method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
            body: Buffer.from(new URLSearchParams(values).toString()),
        } : {}) }, { token, publication: effect }));
        return result;
    };
}

function mediaUrl(part: Part) {
    const media = part.media?.[0];
    const url = media?.deliveryUrl && URL.parse(media.deliveryUrl);
    if (!media || !url || url.protocol !== 'https:' || url.username || url.password) throw refusal('media_delivery_unavailable');
    return { url: url.href, video: media.type === 'video/mp4' };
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
        const media = part.media?.length ? mediaUrl(part) : undefined;
        const quotaPath = ig ? '/content_publishing_limit' : '/threads_publishing_limit';
        const quota = list((await requestGraph(owner + quotaPath + '?fields=quota_usage,config')).data)[0];
        const limit = asObject(quota?.config).quota_total;
        if (typeof quota?.quota_usage !== 'number' || typeof limit !== 'number') throw refusal('provider_unavailable');
        if (quota.quota_usage >= limit) throw refusal('rate_limited');
        const result = await requestGraph(owner + (ig ? '/media' : '/threads'), {
            ...(ig ? { caption: part.text } : { text: part.text }),
            ...(!media ? { media_type: 'TEXT' } : media.video
                ? { media_type: ig ? 'REELS' : 'VIDEO', video_url: media.url }
                : { ...(ig ? {} : { media_type: 'IMAGE' }), image_url: media.url }),
            ...(!media?.video && part.media?.[0]?.altText ? { alt_text: part.media[0].altText } : {}),
        });
        const createdAt = Date.now();
        const container = { id: field(result.id), createdAt, expiresAt: createdAt + containerLifetime };
        await options.checkpoint?.(container);
        return finishContainer(io, container, options, inspectPublication, finalizePublication);
    };
    return {
        info: { ...identity, provider: network, constraints: ig ? instagramConstraints : threadsConstraints },
        countLength: text => [...text].length,
        validatePart: part => {
            const missing = missingPostRequirement(network, part);
            if (missing) throw refusal(missing);
        },
        createPublication, inspectPublication, finalizePublication,
    };
}

export function instagramProvider(io: Transport, grant: Grant) { return containerProvider(io, grant, 'instagram'); }
export function threadsProvider(io: Transport, grant: Grant) { return containerProvider(io, grant, 'threads'); }

export function facebookProvider(io: Transport, { identity, token }: Grant): Adapter {
    const owner = META_GRAPH_VERSION + '/' + encodeURIComponent(identity.id);
    const call = graph(io, token);
    return {
        info: { ...identity, provider: 'facebook-pages', constraints: facebookConstraints },
        countLength: text => [...text].length,
        createPublication: part => publication(async () => {
            const media = part.media?.length ? mediaUrl(part) : undefined;
            const link = part.text.match(/https?:\/\/[^\s<>()]+/u)?.[0];
            const result = media?.video
                ? await call(FACEBOOK_VIDEO + owner + '/videos', { file_url: media.url, description: part.text }, true)
                : media
                    ? await call(FACEBOOK_GRAPH + owner + '/photos', { url: media.url, caption: part.text,
                        ...(part.media?.[0]?.altText ? { alt_text_custom: part.media[0].altText } : {}) }, true)
                    : await call(FACEBOOK_GRAPH + owner + '/feed', { message: part.text, ...(link ? { link } : {}) }, true);
            const id = field(result.post_id ?? result.id, 'outcome_unknown');
            return { id, url: 'https://www.facebook.com/' + encodeURIComponent(id) };
        }),
    };
}
