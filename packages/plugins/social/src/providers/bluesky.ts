import { blueskyConstraints } from '../providerRegistry.js';
import { setTimeout as delay } from 'node:timers/promises';
import { measureApprovalPostLength } from '@happier-dev/plugin-sdk/actions';
import { publication, asObject, field, json, jsonBody, list, refusal, request, type Adapter, type Media, type Part, type Post, type ReplyTarget, type Transport } from './contract.js';

import { xrpc, type BlueskySession } from './blueskySession.js';

export const BSKY_VIDEO_SERVICE = 'https://video.bsky.app';
function postAddress(uri: string) {
    const match = /^at:\/\/([^/]+)\/app\.bsky\.feed\.post\/([^/]+)$/u.exec(uri);
    if (!match) throw refusal('invalid_input');
    return { author: match[1]!, key: match[2]! };
}

function postUrl(uri: string) {
    const { author, key } = postAddress(uri);
    return 'https://bsky.app/profile/' + encodeURIComponent(author) + '/post/' + encodeURIComponent(key);
}

export async function readBlueskyPostMetrics(postId: string, accountId: string, transport: Transport) {
    if (postAddress(postId).author !== accountId) throw refusal('invalid_input');
    const data = jsonBody(await request(transport, {
        url: xrpc('https://public.api.bsky.app', 'app.bsky.feed.getPosts', { uris: postId }),
    }));
    const post = list(data.posts).find(candidate => candidate.uri === postId);
    if (!post) throw refusal('provider_unavailable');
    const counts: Record<string, number> = {};
    for (const [label, value] of Object.entries({
        likes: post.likeCount, replies: post.replyCount, reposts: post.repostCount, quotes: post.quoteCount,
    })) {
        if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) counts[label] = value;
    }
    if (Object.keys(counts).length === 0) throw refusal('provider_unavailable');
    return { asOf: Date.now(), counts };
}

function linkFacets(text: string) {
    const facets = [];
    for (const match of text.matchAll(/\bhttps?:\/\/[^\s<>"\u201C\u201D]+/giu)) {
        let link = match[0].replace(/[,.!?;:]+$/u, '');
        if (link.endsWith(')') && !link.includes('(')) link = link.slice(0, -1);
        if (link.endsWith(']') && !link.includes('[')) link = link.slice(0, -1);
        const url = URL.parse(link);
        if (!url || url.username || url.password) continue;
        const byteStart = Buffer.byteLength(text.slice(0, match.index));
        facets.push({ index: { byteStart, byteEnd: byteStart + Buffer.byteLength(link) },
            features: [{ $type: 'app.bsky.richtext.facet#link', uri: url.href }] });
    }
    return facets;
}

async function videoBlob(transport: Transport, origin: string, session: BlueskySession, media: Media) {
    const service = xrpc(origin, 'com.atproto.server.getServiceAuth', {
        aud: 'did:web:' + (session.pdsHost ?? new URL(origin).host), lxm: 'com.atproto.repo.uploadBlob',
        exp: String(Math.floor(Date.now() / 1000) + 30 * 60),
    });
    const auth = jsonBody(await request(transport, { url: service }, { token: session.accessJwt }));
    const response = await request(transport, {
        url: xrpc(BSKY_VIDEO_SERVICE, 'app.bsky.video.uploadVideo', { did: session.did, name: media.name }),
        method: 'POST', headers: { 'content-type': media.type }, body: await media.read(0, media.size),
    }, { token: field(auth.token) });
    const upload = jsonBody(response);
    let job = asObject(upload.jobStatus ?? upload);
    const jobId = field(job.jobId);
    while (!job.blob && (job.state === 'JOB_STATE_CREATED' || job.state === 'JOB_STATE_RUNNING')) {
        // Use the video service's documented one-second processing cadence.
        await delay(1000, undefined, { signal: transport.signal });
        job = asObject(jsonBody(await request(transport, {
            url: xrpc(BSKY_VIDEO_SERVICE, 'app.bsky.video.getJobStatus', { jobId }),
        })).jobStatus);
    }
    if (!job.blob) throw refusal('media_invalid');
    return job.blob;
}


export function blueskyAdapter(transport: Transport, origin: string, session: BlueskySession) {
    const { did, handle, accessJwt: token } = session;
    async function embed(media: readonly Media[]) {
        const first = media[0];
        if (!first) return undefined;
        if (first.type === 'video/mp4') {
            try { return { $type: 'app.bsky.embed.video',
                video: await videoBlob(transport, origin, session, first), ...(first.altText ? { alt: first.altText } : {}) }; }
            finally { first.release?.(); }
        }
        const uploadImage = async (entry: Media) => {
            try {
                const result = jsonBody(await request(transport, { url: xrpc(origin, 'com.atproto.repo.uploadBlob'),
                    method: 'POST', headers: { 'content-type': entry.type }, body: await entry.read(0, entry.size) }, { token }));
                if (!result.blob) throw refusal('media_invalid');
                return { image: result.blob, alt: entry.altText ?? '' };
            } finally { entry.release?.(); }
        };
        const images = [];
        if (media.some(entry => entry.release)) {
            for (const entry of media) images.push(await uploadImage(entry));
        } else {
            images.push(...await Promise.all(media.map(uploadImage)));
        }
        return { $type: 'app.bsky.embed.images', images };
    }
    async function publish(part: Part, reply?: ReplyTarget) {
        const attachments = await embed(part.media ?? []);
        const facets = linkFacets(part.text);
        const ref = (post: Post) => ({ uri: post.id, cid: post.cid });
        const data = jsonBody(await request(transport, {
            url: xrpc(origin, 'com.atproto.repo.createRecord'), method: 'POST', ...json({
                repo: did, collection: 'app.bsky.feed.post', record: {
                    $type: 'app.bsky.feed.post', text: part.text, createdAt: new Date().toISOString(),
                    ...(facets.length ? { facets } : {}),
                    ...(attachments ? { embed: attachments } : {}),
                    ...(reply ? { reply: { root: ref(reply.root), parent: ref(reply.parent) } } : {}),
                },
            }),
        }, { token, publication: true }));
        const id = field(data.uri, 'outcome_unknown');
        const cid = field(data.cid, 'outcome_unknown');
        return { id, cid, url: postUrl(id) };
    }
    return {
        info: { id: did, provider: 'bluesky', handle, displayName: handle, profileUrl: 'https://bsky.app/profile/' + encodeURIComponent(did),
            constraints: blueskyConstraints },
        countLength: text => measureApprovalPostLength(text, 'graphemes'),
        publish,
        createPublication: (part, target) => publication(() => publish(part, target)),
        async reply(id, part) {
            const url = postUrl(id);
            const data = jsonBody(await request(transport, { url: xrpc(origin, 'app.bsky.feed.getPostThread', { uri: id, depth: '0' }) }, { token }));
            const post = asObject(asObject(data.thread).post);
            const parent = { id, url, cid: field(post.cid) };
            const rootRef = asObject(asObject(asObject(post.record).reply).root);
            const root = typeof rootRef.uri === 'string'
                ? { id: rootRef.uri, url: postUrl(rootRef.uri), cid: field(rootRef.cid) } : parent;
            return publish(part, { parent, root });
        },
        async listReplies(postId, cursor) {
            if (cursor) throw refusal('invalid_input');
            const data = jsonBody(await request(transport, { url: xrpc(origin, 'app.bsky.feed.getPostThread', {
                uri: postId, depth: '1', parentHeight: '0',
            }) }, { token }));
            const items = list(asObject(data.thread).replies).flatMap(reply => {
                if (reply.$type !== 'app.bsky.feed.defs#threadViewPost') return [];
                const post = asObject(reply.post);
                const id = field(post.uri);
                return [{ id, url: postUrl(id), text: field(asObject(post.record).text), author: field(asObject(post.author).handle) }];
            });
            return { items, nextCursor: null };
        },
    } satisfies Adapter & { publish: typeof publish };
}

export { BlueskySessions, type BlueskyLogin, type BlueskySession } from './blueskySession.js';
export { BSKY_DEFAULT_SERVICE } from '../providerRegistry.js';
