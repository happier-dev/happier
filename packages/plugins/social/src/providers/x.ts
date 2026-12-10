import { xConstraints } from '../providerRegistry.js';
import { setTimeout as delay } from 'node:timers/promises';
import { measureApprovalPostLength } from '@happier-dev/plugin-sdk/actions';
import { publication, asObject, field, json, jsonBody, list, refusal, request, type Adapter, type Grant, type Media, type Part, type ReplyTarget, type Transport } from './contract.js';

export const X_API = 'https://api.x.com';
const uploadUrl = X_API + '/2/media/upload';

export async function xIdentity(transport: Transport, token: string) {
    const response = await request(transport, { url: X_API + '/2/users/me' }, { token });
    const data = asObject(jsonBody(response).data);
    const handle = field(data.username);
    return { id: field(data.id), handle, displayName: field(data.name), profileUrl: 'https://x.com/' + encodeURIComponent(handle) };
}

async function upload(transport: Transport, token: string, media: Media) {
    const call = async (url: string, input: unknown) =>
        asObject(jsonBody(await request(transport, { url, method: 'POST', ...json(input) }, { token })).data);
    if (media.type !== 'video/mp4') {
        const id = field((await call(uploadUrl, {
            media: Buffer.from(await media.read(0, media.size)).toString('base64'),
            media_category: 'tweet_image', media_type: media.type,
        })).id);
        if (media.altText) await call(X_API + '/2/media/metadata', { id, metadata: { alt_text: { text: media.altText } } });
        return id;
    }
    const id = field((await call(uploadUrl + '/initialize', {
        media_type: media.type, media_category: 'tweet_video', total_bytes: media.size,
    })).id);
    const target = uploadUrl + '/' + encodeURIComponent(id);
    const chunkSize = 4 * 1024 * 1024;
    for (let start = 0, index = 0; start < media.size; start += chunkSize, index++) {
        const data = await media.read(start, Math.min(start + chunkSize, media.size));
        await call(target + '/append', { media: Buffer.from(data).toString('base64'), segment_index: index });
    }
    let processing = asObject((await call(target + '/finalize', {})).processing_info);
    while (processing.state === 'pending' || processing.state === 'in_progress') {
        const seconds = processing.check_after_secs;
        if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) throw refusal('provider_unavailable');
        await delay(seconds * 1000, undefined, { signal: transport.signal });
        const statusUrl = new URL(uploadUrl);
        statusUrl.search = new URLSearchParams({ command: 'STATUS', media_id: id }).toString();
        processing = asObject(asObject(jsonBody(await request(transport, { url: statusUrl.href }, { token })).data).processing_info);
    }
    if (processing.state && processing.state !== 'succeeded') throw refusal('media_invalid');
    if (media.altText) await call(X_API + '/2/media/metadata', { id, metadata: { alt_text: { text: media.altText } } });
    return id;
}


export function xAdapter(transport: Transport, { token, identity }: Grant) {
    const postUrl = (id: string) => 'https://x.com/i/web/status/' + encodeURIComponent(id);
    async function publish(part: Part, reply?: ReplyTarget) {
        const attachments = part.media ?? [];
        const uploadOne = async (media: Media) => {
            try { return await upload(transport, token, media); }
            finally { media.release?.(); }
        };
        const mediaIds: string[] = [];
        if (attachments.some(media => media.release)) {
            for (const media of attachments) mediaIds.push(await uploadOne(media));
        } else if (attachments.length > 0) {
            mediaIds.push(...await Promise.all(attachments.map(uploadOne)));
        }
        const response = await request(transport, { url: X_API + '/2/tweets', method: 'POST', ...json({
            ...(part.text ? { text: part.text } : {}),
            ...(mediaIds.length ? { media: { media_ids: mediaIds } } : {}),
            ...(reply ? { reply: { in_reply_to_tweet_id: reply.parent.id } } : {}),
        }) }, { token, publication: true });
        const id = field(asObject(jsonBody(response).data).id, 'outcome_unknown');
        return { id, url: postUrl(id) };
    }
    return {
        info: { ...identity, provider: 'x', constraints: xConstraints },
        countLength: text => measureApprovalPostLength(text, 'weighted'), publish,
        createPublication: (part, target) => publication(() => publish(part, target)),
        reply: (id, part) => publish(part, { root: { id, url: postUrl(id) }, parent: { id, url: postUrl(id) } }),
        async listReplies(postId, cursor) {
            if (!/^\d+$/u.test(postId)) throw refusal('invalid_input');
            const url = new URL(X_API + '/2/tweets/search/recent');
            url.search = new URLSearchParams({ query: `conversation_id:${postId} is:reply`, 'tweet.fields': 'author_id',
                ...(cursor ? { next_token: cursor } : {}) }).toString();
            const data = jsonBody(await request(transport, { url: url.href }, { token, forbidden: 'provider_plan_required' }));
            const next = asObject(data.meta).next_token;
            return { items: list(data.data).map(item => {
                const id = field(item.id);
                return { id, text: field(item.text), author: field(item.author_id), url: postUrl(id) };
            }), nextCursor: typeof next === 'string' ? next : null };
        },
    } satisfies Adapter & { publish: typeof publish };
}
