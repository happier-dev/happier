import { linkedinConstraints } from '../providerRegistry.js';
import { measureApprovalPostLength } from '@happier-dev/plugin-sdk/actions';
import { publication, asObject, field, header, json, jsonBody, list, refusal, request, type Adapter, type Grant, type Media, type Part, type Transport } from './contract.js';

export const LINKEDIN_API = 'https://api.linkedin.com';
const apiHeaders = { 'linkedin-version': '202610', 'x-restli-protocol-version': '2.0.0' };
const MAX_LINKEDIN_MEDIA_CONCURRENCY = 6;

export async function linkedInIdentity(transport: Transport, token: string) {
    const data = jsonBody(await request(transport, { url: LINKEDIN_API + '/v2/userinfo' }, { token }));
    const id = field(data.sub);
    const vanity = typeof data.vanityName === 'string' ? data.vanityName : null;
    return {
        id, handle: vanity ?? id, displayName: field(data.name),
        profileUrl: vanity ? 'https://www.linkedin.com/in/' + encodeURIComponent(vanity)
            : 'https://www.linkedin.com/feed/?shareActive=true',
    };
}


export function linkedinAdapter(transport: Transport, { token, identity, scopes = [] }: Grant & { scopes?: readonly string[] }) {
    const canReadReplies = scopes.includes('r_member_social_feed');
    const canReply = scopes.includes('w_member_social') || scopes.includes('w_member_social_feed');
    const actor = 'urn:li:person:' + identity.id;
    const postUrl = (id: string) => 'https://www.linkedin.com/feed/update/' + encodeURIComponent(id) + '/';
    const commentsUrl = (id: string) => LINKEDIN_API + '/rest/socialActions/' + encodeURIComponent(id) + '/comments';
    const create = (url: string, value: unknown, publication = false) => {
        const payload = json(value);
        return request(transport, { url, method: 'POST', ...payload, headers: { ...apiHeaders, ...payload.headers } }, { token, publication });
    };
    function upload(url: unknown, bytes: Uint8Array, contentType: string) {
        const target = new URL(field(url));
        if (target.protocol !== 'https:' || target.username || target.password) throw refusal('provider_unavailable');
        return request(transport, {
            url: target.href, method: 'PUT', headers: { 'content-type': contentType }, body: bytes,
        }, { token: target.origin === 'https://www.linkedin.com' ? token : undefined });
    }
    async function uploadImage(media: Media) {
        const value = asObject(jsonBody(await create(LINKEDIN_API + '/rest/images?action=initializeUpload',
            { initializeUploadRequest: { owner: actor } })).value);
        await upload(value.uploadUrl, await media.read(0, media.size), media.type);
        return { id: field(value.image), ...(media.altText ? { altText: media.altText } : {}) };
    }
    async function uploadVideo(media: Media) {
        const endpoint = LINKEDIN_API + '/rest/videos?action=';
        const value = asObject(jsonBody(await create(endpoint + 'initializeUpload', {
            initializeUploadRequest: { owner: actor, fileSizeBytes: media.size, uploadCaptions: false, uploadThumbnail: false },
        })).value);
        const video = field(value.video);
        const uploadedPartIds: string[] = [];
        let nextByte = 0;
        for (const { firstByte, lastByte, uploadUrl } of list(value.uploadInstructions)) {
            if (firstByte !== nextByte || typeof lastByte !== 'number' || !Number.isSafeInteger(lastByte)
                || lastByte < nextByte || lastByte >= media.size) throw refusal('provider_unavailable');
            const response = await upload(uploadUrl, await media.read(nextByte, lastByte + 1), 'application/octet-stream');
            const etag = field(header(response, 'etag')).replace(/^"(.*)"$/u, '$1');
            uploadedPartIds.push(etag);
            nextByte = lastByte + 1;
        }
        if (nextByte !== media.size) throw refusal('provider_unavailable');
        await create(endpoint + 'finalizeUpload', {
            finalizeUploadRequest: { video, uploadToken: value.uploadToken ?? '', uploadedPartIds },
        });
        return { id: video };
    }
    return {
        info: { ...identity, provider: 'linkedin', constraints: { ...linkedinConstraints, replyReadSupported: canReadReplies, replyWriteSupported: canReply } },
        countLength: text => measureApprovalPostLength(text, 'chars'),
        createPublication(part) { return publication(() => this.publish(part)); },
        async publish(part) {
            const attachments = part.media ?? [];
            const uploaded = new Array<{ id: string; altText?: string }>(attachments.length);
            if (attachments.length > 0) {
                const concurrency = attachments.some(media => media.release) ? 1
                    : Math.min(MAX_LINKEDIN_MEDIA_CONCURRENCY, attachments.length);
                let nextIndex = 0;
                let failed = false;
                await Promise.all(Array.from({ length: concurrency }, async () => {
                    while (!failed) {
                        transport.signal.throwIfAborted();
                        const index = nextIndex++;
                        if (index >= attachments.length) return;
                        const media = attachments[index]!;
                        try {
                            uploaded[index] = media.type === 'video/mp4' ? await uploadVideo(media) : await uploadImage(media);
                        } catch (error) {
                            failed = true;
                            throw error;
                        } finally {
                            media.release?.();
                        }
                    }
                }));
            }
            const content = uploaded.length === 0 ? undefined : uploaded.length === 1
                ? { media: uploaded[0] } : { multiImage: { images: uploaded } };
            const response = await create(LINKEDIN_API + '/rest/posts', {
                author: actor, commentary: part.text, visibility: 'PUBLIC', lifecycleState: 'PUBLISHED',
                distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
                ...(content ? { content } : {}),
            }, true);
            const id = field(header(response, 'x-restli-id'), 'outcome_unknown');
            return { id, url: postUrl(id) };
        },
        async reply(targetId: string, part: Part, rootPostId?: string) {
            if (!canReply) throw refusal('unsupported_by_provider');
            if ((part.media?.length ?? 0) > 1 || part.media?.[0]?.type === 'video/mp4') throw refusal('unsupported_by_provider');
            const image = part.media?.[0] ? await uploadImage(part.media[0]) : undefined;
            const postId = rootPostId ?? targetId;
            const response = await create(commentsUrl(targetId), {
                actor, object: postId, message: { text: part.text }, ...(rootPostId === undefined ? {} : { parentComment: targetId }),
                ...(image ? { content: [{ entity: { image: image.id }, altText: image.altText }] } : {}),
            }, true);
            const id = field(header(response, 'x-restli-id') ?? jsonBody(response).id, 'outcome_unknown');
            return { id, url: postUrl(postId) + '?commentUrn=' + encodeURIComponent(id) };
        },
        async listReplies(postId, cursor) {
            if (!canReadReplies) throw refusal('unsupported_by_provider');
            const url = new URL(commentsUrl(postId));
            if (cursor) {
                if (!/^\d+$/u.test(cursor)) throw refusal('invalid_input');
                url.searchParams.set('start', cursor);
            }
            const data = jsonBody(await request(transport, { url: url.href, headers: apiHeaders }, { token }));
            const next = list(asObject(data.paging).links).find(link => link.rel === 'next')?.href;
            return {
                items: list(data.elements).map(item => ({
                    id: field(item.commentUrn ?? item.id), author: field(item.actor), text: field(asObject(item.message).text),
                })),
                nextCursor: typeof next === 'string' ? new URL(next, url).searchParams.get('start') : null,
            };
        },
    } satisfies Adapter & { publish(part: Part): Promise<import("./contract.js").Post> };
}
