import { describe, expect, it } from 'vitest';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import type { HttpRequest, HttpService } from '@happier-dev/plugin-sdk/http';
import { HostedWorkerSecretPurposeV1Schema } from '@happier-dev/plugin-sdk/secrets';
import { hostedSecretPurpose, nativeProviders } from './providerRegistry.js';
import * as social from './providers.js';

const signal = new AbortController().signal;
const identity = { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' };
const grant = { identity, token: 'access' };
const textParts = [{ text: 'First' }, { text: 'Second' }];

function fixture(respond: (request: HttpRequest) => { body?: unknown; status?: number; headers?: Record<string, string> }) {
    const calls: HttpRequest[] = [];
    const http = { async request(request: HttpRequest) {
        calls.push(request);
        const { body, status = 200, headers = {} } = respond(request);
        return { status, headers, finalUrl: request.url, body: Buffer.from(JSON.stringify(body ?? {})) };
    } } satisfies Pick<HttpService, 'request'>;
    return { calls, http };
}

function body(request: HttpRequest) {
    return JSON.parse(Buffer.from(request.body as Uint8Array).toString('utf8'));
}

describe('social provider publication', () => {
    it('looks up a retained Facebook video without another publication request', async () => {
        const responses = [
            { published: true, status: { video_status: 'ready' }, permalink_url: 'https://www.facebook.com/watch/?v=video-1' },
            { published: false, status: { video_status: 'error' } },
            { published: false, status: { video_status: 'processing' } },
        ];
        const { calls, http } = fixture(() => ({ body: responses.shift() }));
        const adapter = social.openNativeProvider('facebook-pages', JSON.stringify(grant), { http, signal });
        const container = { id: 'video-1', createdAt: 1000 };
        await expect(adapter.lookupOutcome?.(container)).resolves.toEqual({
            status: 'published', post: { id: 'video-1', url: 'https://www.facebook.com/watch/?v=video-1' },
        });
        await expect(adapter.lookupOutcome?.(container)).resolves.toEqual({ status: 'not_published' });
        await expect(adapter.lookupOutcome?.(container)).resolves.toEqual({ status: 'outcome_unknown' });
        expect(calls).toHaveLength(3);
        expect(calls.every(call => call.method === undefined && call.url.includes('/video-1?fields='))).toBe(true);
    });
    it('does not look up or resend a Facebook video when the upload response lost its ID', async () => {
        const { calls, http } = fixture(() => { throw new Error('upload response lost'); });
        const part = { text: 'Clip', media: [{ type: 'video/mp4' as const, name: 'clip.mp4', size: 3,
            deliveryUrl: 'https://example.com/clip.mp4', read: async () => Uint8Array.of(1, 2, 3) }] };
        await expect(social.publishThread(async () => social.openNativeProvider('facebook-pages', JSON.stringify(grant), { http, signal }),
            [part])).resolves.toMatchObject({ status: 'outcome_unknown', failedIndex: 0 });
        expect(calls).toHaveLength(1);
        expect(calls[0]?.method).toBe('POST');
    });
    it('classifies a consented hosted grant before the provider effect', () => {
        for (const candidate of nativeProviders.filter(provider => provider.cloudEligible)) {
            expect(HostedWorkerSecretPurposeV1Schema.safeParse(hostedSecretPurpose(candidate.id)).success).toBe(true);
        }
        const purpose = 'growth_x_publish' as const;
        expect(social.readHostedSocialGrantFreshness({ purpose, grant: JSON.stringify({ ...grant, expiresAtMs: 2000 }), nowMs: 1000 })).toBe('valid');
        expect(social.readHostedSocialGrantFreshness({ purpose, grant: JSON.stringify({ ...grant, expiresAtMs: 2000 }), nowMs: 2000 })).toBe('expired');
        expect(social.readHostedSocialGrantFreshness({ purpose: 'growth_mastodon_publish', grant: JSON.stringify(grant) })).toBe('invalid');
        expect(social.readHostedSocialGrantFreshness({ purpose, grant: '{broken' })).toBe('invalid');
        expect(social.readHostedSocialGrantAccountId({ purpose, grant: JSON.stringify(grant) })).toBe('alice');
        expect(social.readHostedSocialGrantAccountId({ purpose: 'growth_bluesky_publish',
            grant: JSON.stringify({ session: { did: 'did:plc:alice', handle: 'alice.bsky.social' } }) })).toBe('did:plc:alice');
        expect(social.readHostedSocialGrantAccountId({ purpose, grant: '{broken' })).toBeNull();
        expect(social.readHostedSocialGrantAccountId({ purpose, grant: JSON.stringify({ token: 'access' }) })).toBeNull();
    });
    it('sends clickable Bluesky links using byte offsets in the original text', async () => {
        const { calls, http } = fixture(() => ({ body: { uri: 'at://did:plc:alice/app.bsky.feed.post/1', cid: 'cid' } }));
        const adapter = social.blueskyAdapter({ http, signal }, 'https://bsky.social', {
            did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'access', refreshJwt: 'refresh',
        });
        const text = '🌱 Read (https://example.test/bed_(red)?lang=en#plant), then https://example.org/b. Search https://example.test/search?q=family(other';
        await adapter.publish({ text });
        const { record } = body(calls[0]!);
        expect(record.facets).toHaveLength(3);
        expect(record.facets.map(({ index, features }: { index: { byteStart: number; byteEnd: number }; features: unknown }) => ({
            text: Buffer.from(text).subarray(index.byteStart, index.byteEnd).toString(), features,
        }))).toEqual(['https://example.test/bed_(red)?lang=en#plant', 'https://example.org/b', 'https://example.test/search?q=family(other'].map(uri => ({
            text: uri, features: [{ $type: 'app.bsky.richtext.facet#link', uri }],
        })));
    });

    it('uses one credential acquisition for a thread and sends one publish per part', async () => {
        expect(social).toHaveProperty('publishThread');
        let acquisitions = 0;
        let post = 0;
        const { calls, http } = fixture(() => ({ body: { data: { id: String(++post) } } }));
        const acquire = async () => { acquisitions++; return social.xAdapter({ http, signal }, grant); };
        await expect(social.publishThread(acquire, textParts)).resolves.toMatchObject({ status: 'published', posts: [{ id: '1' }, { id: '2' }] });
        expect(acquisitions).toBe(1);
        expect(calls.map(body)).toEqual([{ text: 'First' }, { text: 'Second', reply: { in_reply_to_tweet_id: '1' } }]);
    });

    it('preserves confirmed posts and makes zero resends after a lost response', async () => {
        let post = 0;
        const { calls, http } = fixture(() => {
            if (++post === 1) return { body: { data: { id: '1' } } };
            throw new Error('transport disconnected');
        });
        await expect(social.publishThread(async () => social.xAdapter({ http, signal }, grant), [...textParts, { text: 'Third' }]))
            .resolves.toMatchObject({ status: 'outcome_unknown', failedIndex: 1, posts: [{ id: '1' }], profileUrl: identity.profileUrl });
        expect(calls).toHaveLength(2);
    });

    it('returns the confirmed prefix when the caller disconnects during a thread', async () => {
        const caller = new AbortController();
        let post = 0;
        const { calls, http } = fixture(() => ({ body: { data: { id: String(++post) } } }));
        await expect(social.publishThread(async () => social.xAdapter({ http, signal: caller.signal }, grant),
            [...textParts, { text: 'Third' }], [], {
                signal: caller.signal,
                onPost: async posts => { if (posts.length === 2) caller.abort(); },
            })).resolves.toMatchObject({
                status: 'outcome_unknown', failedIndex: 2, posts: [{ id: '1' }, { id: '2' }],
            });
        await expect(social.publishThread(async () => social.xAdapter({ http, signal: caller.signal }, grant),
            textParts, [], { signal: caller.signal })).rejects.toBe(caller.signal.reason);
        expect(calls).toHaveLength(2);
    });

    it('preserves a typed refusal from the HTTP boundary', async () => {
        const refusal = new PluginError({ code: 'permission_revoked' });
        const { calls, http } = fixture(() => { throw refusal; });
        await expect(social.publishThread(async () => social.xAdapter({ http, signal }, grant), textParts))
            .rejects.toBe(refusal);
        expect(calls).toHaveLength(1);
    });

    it('uploads X images and videos before the corresponding thread posts', async () => {
        let post = 0;
        let retainedBodies = 0;
        let peakRetainedBodies = 0;
        const { calls, http } = fixture(request => {
            if (request.url.endsWith('/tweets')) return { body: { data: { id: String(++post) } } };
            if (request.url.endsWith('/initialize')) return { body: { data: { id: 'video' } } };
            if (request.url.endsWith('/finalize')) return { body: { data: { processing_info: { state: 'succeeded' } } } };
            return { body: { data: { id: 'image' } } };
        });
        const media = (type: 'image/png' | 'video/mp4') => {
            let retained = false;
            return ({
            type, name: type.replace('/', '.'), size: 3, read: async (start: number, end: number) => {
                if (!retained) { retainedBodies++; peakRetainedBodies = Math.max(peakRetainedBodies, retainedBodies); retained = true; }
                return Buffer.from([1, 2, 3]).subarray(start, end);
            },
            release: () => { if (retained) { retainedBodies--; retained = false; } },
        });
        };
        await expect(social.publishThread(async () => social.xAdapter({ http, signal }, grant), [
            { text: 'Image', media: [media('image/png'), media('image/png')] },
            { text: 'Video', media: [media('video/mp4')] },
        ])).resolves.toMatchObject({ status: 'published' });
        expect(calls.filter(request => request.url.endsWith('/tweets')).map(body)).toEqual([
            { text: 'Image', media: { media_ids: ['image', 'image'] } },
            { text: 'Video', media: { media_ids: ['video'] }, reply: { in_reply_to_tweet_id: '1' } },
        ]);
        expect(calls.some(request => request.url.endsWith('/append'))).toBe(true);
        expect(retainedBodies).toBe(0);
        expect(peakRetainedBodies).toBe(1);
    });

    it.each(['facebook-pages', 'threads'] as const)('asks to reconnect when Meta refuses the %s sign-in', async provider => {
        // Recorded from the Graph API with a made-up token: an invalid or expired token is HTTP 400 with code 190, never 401.
        const { http } = fixture(() => ({ status: 400, body: { error: {
            message: 'Invalid OAuth access token - Cannot parse access token', type: 'OAuthException', code: 190 } } }));
        await expect(social.publishThread(async () => social.openNativeProvider(provider, JSON.stringify(grant), { http, signal }),
            [{ text: 'Release notes' }])).rejects.toMatchObject({ code: 'reconnect_required' });
    });

    it('preserves X read-tier and rate-limit refusals', async () => {
        const denied = fixture(() => ({ status: 403 }));
        await expect(social.xAdapter({ http: denied.http, signal }, grant).listReplies('1'))
            .rejects.toMatchObject({ code: 'provider_plan_required' });
        const throttled = fixture(() => ({ status: 429, headers: { 'x-rate-limit-reset': '1800000000' } }));
        await expect(social.publishThread(async () => social.xAdapter({ http: throttled.http, signal }, grant), textParts))
            .rejects.toMatchObject({ code: 'rate_limited', details: { resetAt: 1800000000000 } });
        expect(throttled.calls).toHaveLength(1);
    });

    it('refuses LinkedIn threads and restricted comment reads with typed causes', async () => {
        const { calls, http } = fixture(() => ({ status: 403 }));
        const linkedin = social.linkedinAdapter({ http, signal }, grant);
        await expect(social.publishThread(async () => linkedin, textParts)).rejects.toMatchObject({ code: 'unsupported_by_provider' });
        expect(calls).toHaveLength(0);
        await expect(linkedin.listReplies('urn:li:share:1')).rejects.toMatchObject({ code: 'unsupported_by_provider' });
        expect(calls).toHaveLength(0);
    });

    it.each([
        ['https://www.linkedin.com/dms-uploads/1', 'Bearer access'],
        ['https://www.linkedin.com:8443/dms-uploads/1', undefined],
    ])('uploads a LinkedIn image at %s with credentials scoped to the exact origin', async (uploadUrl, authorization) => {
        const { calls, http } = fixture(request => {
            if (request.url.endsWith('initializeUpload')) {
                return { body: { value: { image: 'urn:li:image:1', uploadUrl } } };
            }
            if (request.url.endsWith('/rest/posts')) return { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' } };
            return {};
        });
        const linkedin = social.linkedinAdapter({ http, signal }, grant);
        const data = Buffer.from([1, 2, 3]);
        await expect(social.publishThread(async () => linkedin, [{ text: 'Post', media: [
            { type: 'image/png', name: 'image.png', altText: 'A screenshot', size: data.length, read: async () => data },
        ] }])).resolves.toMatchObject({ status: 'published', posts: [{ id: 'urn:li:share:1' }] });
        expect(calls.map(request => request.method)).toEqual(['POST', 'PUT', 'POST']);
        expect(calls[1]?.body).toBe(data);
        expect(calls[1]?.headers?.authorization).toBe(authorization);
        expect(body(calls[2]!).content).toEqual({ media: { id: 'urn:li:image:1', altText: 'A screenshot' } });
        expect(linkedin.info.constraints.maxImageSizeBytes).toBeNull();
    });

    it('uses the LinkedIn video upload ranges and ordered ETags supplied by the provider', async () => {
        const { calls, http } = fixture(request => {
            if (request.url.endsWith('/rest/videos?action=initializeUpload')) return { body: { value: {
                video: 'urn:li:video:1', uploadToken: 'upload-token', uploadInstructions: [
                    { firstByte: 0, lastByte: 3, uploadUrl: 'https://www.linkedin.com/dms-uploads/part-1' },
                    { firstByte: 4, lastByte: 5, uploadUrl: 'https://www.linkedin.com/dms-uploads/part-2' },
                ],
            } } };
            if (request.url.includes('part-')) return { headers: { etag: request.url.split('/').at(-1)! } };
            if (request.url.endsWith('/rest/posts')) return { status: 201, headers: { 'x-restli-id': 'urn:li:share:1' } };
            return {};
        });
        const data = Buffer.from([1, 2, 3, 4, 5, 6]);
        const linkedin = social.linkedinAdapter({ http, signal }, grant);
        await expect(social.publishThread(async () => linkedin, [{ text: 'Video', media: [
            { type: 'video/mp4', name: 'video.mp4', size: data.length, read: async (start, end) => data.subarray(start, end) },
        ] }])).resolves.toMatchObject({ status: 'published', posts: [{ id: 'urn:li:share:1' }] });
        expect(calls.slice(1, 3).map(request => [...request.body!])).toEqual([[1, 2, 3, 4], [5, 6]]);
        expect(body(calls[3]!)).toEqual({ finalizeUploadRequest: {
            video: 'urn:li:video:1', uploadToken: 'upload-token', uploadedPartIds: ['part-1', 'part-2'],
        } });
        expect(body(calls[4]!).content).toEqual({ media: { id: 'urn:li:video:1' } });
    });

    it('reuses Bluesky sessions and refreshes the same grant when required', async () => {
        const { calls, http } = fixture(request => request.url.endsWith('refreshSession')
            ? { body: { did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'next', refreshJwt: 'rotated' } }
            : { body: { did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'initial', refreshJwt: 'refresh' } });
        const sessions = new social.BlueskySessions();
        const account = { serviceUrl: 'https://bsky.social', handle: 'alice.bsky.social', appPassword: 'fake-password' };
        const first = await sessions.get({ http, signal }, account);
        expect(await sessions.get({ http, signal }, account)).toBe(first);
        const refreshed = await sessions.refresh({ http, signal }, account, first);
        expect(await sessions.get({ http, signal }, account)).toBe(refreshed);
        expect(calls.map(request => new URL(request.url).pathname)).toEqual([
            '/xrpc/com.atproto.server.createSession', '/xrpc/com.atproto.server.refreshSession',
        ]);
    });

    it('preserves the root across Bluesky thread replies and uploads blobs before publishing', async () => {
        let post = 0;
        const { calls, http } = fixture(request => request.url.endsWith('uploadBlob')
            ? { body: { blob: { $type: 'blob', ref: { $link: 'blob-cid' }, mimeType: 'image/png', size: 1 } } }
            : { body: { uri: 'at://did:plc:alice/app.bsky.feed.post/' + ++post, cid: 'cid' + post } });
        const account = { serviceUrl: 'https://bsky.social', handle: 'alice.bsky.social', appPassword: 'fake-password' };
        const session = { did: 'did:plc:alice', handle: account.handle, accessJwt: 'access', refreshJwt: 'refresh' };
        const adapter = social.blueskyAdapter({ http, signal }, account.serviceUrl, session);
        await expect(social.publishThread(async () => adapter, [
            { text: 'First', media: [{ type: 'image/png', name: 'image.png', size: 1, read: async () => Uint8Array.of(1), altText: 'An image' }] },
            ...textParts,
        ])).resolves.toMatchObject({ status: 'published' });
        const posts = calls.filter(request => request.url.endsWith('createRecord')).map(body);
        expect(posts[0].record.embed.images[0].alt).toBe('An image');
        expect(posts[2].record.reply).toEqual({
            root: { uri: 'at://did:plc:alice/app.bsky.feed.post/1', cid: 'cid1' },
            parent: { uri: 'at://did:plc:alice/app.bsky.feed.post/2', cid: 'cid2' },
        });
    });

    it('reads direct Bluesky replies from the post thread, excluding unavailable views', async () => {
        const root = 'at://did:plc:alice/app.bsky.feed.post/root';
        const child = 'at://did:plc:reader/app.bsky.feed.post/child';
        const { calls, http } = fixture(() => ({ body: { thread: { $type: 'app.bsky.feed.defs#threadViewPost', post: { uri: root }, replies: [
            { $type: 'app.bsky.feed.defs#threadViewPost',
                post: { uri: child, author: { handle: 'reader.bsky.social' }, record: { text: 'A reply' } } },
            { $type: 'app.bsky.feed.defs#blockedPost', uri: 'at://did:plc:blocked/app.bsky.feed.post/blocked', blocked: true },
        ] } } }));
        const adapter = social.blueskyAdapter({ http, signal }, 'https://bsky.social', {
            did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'access', refreshJwt: 'refresh',
        });
        await expect(adapter.listReplies(root)).resolves.toEqual({
            items: [{ id: child, text: 'A reply', author: 'reader.bsky.social',
                url: 'https://bsky.app/profile/did%3Aplc%3Areader/post/child' }], nextCursor: null,
        });
        expect(calls.map(request => [new URL(request.url).pathname, new URL(request.url).searchParams.get('uri')]))
            .toEqual([['/xrpc/app.bsky.feed.getPostThread', root]]);
    });

    it.each(['direct', 'wrapped'])('publishes the processed Bluesky video from a %s upload response', async (shape) => {
        const blob = { $type: 'blob', ref: { $link: 'video-cid' }, mimeType: 'video/mp4', size: 2 };
        const { calls, http } = fixture(request => {
            const url = new URL(request.url);
            if (url.pathname.endsWith('getServiceAuth')) return { body: { token: 'video-service-token' } };
            if (url.pathname.endsWith('uploadVideo')) {
                const job = { jobId: 'video-job', state: 'JOB_STATE_CREATED' };
                return { body: shape === 'direct' ? job : { jobStatus: job } };
            }
            if (url.pathname.endsWith('getJobStatus')) {
                return { body: { jobStatus: { jobId: 'video-job', state: 'JOB_STATE_COMPLETED', blob } } };
            }
            return { body: { uri: 'at://did:plc:alice/app.bsky.feed.post/video', cid: 'post-cid' } };
        });
        const adapter = social.blueskyAdapter({ http, signal }, 'https://bsky.social', {
            did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'access', refreshJwt: 'refresh', pdsHost: 'pds.bsky.network',
        });
        await expect(social.publishThread(async () => adapter, [{ text: 'Video', media: [
            { type: 'video/mp4', name: 'video.mp4', size: 2, read: async () => Uint8Array.of(1, 2) },
        ] }])).resolves.toMatchObject({ status: 'published' });
        expect(new URL(calls[0]!.url).searchParams.get('aud')).toBe('did:web:pds.bsky.network');
        expect(new URL(calls[1]!.url).origin).toBe('https://video.bsky.app');
        expect(calls[1]!.headers?.authorization).toBe('Bearer video-service-token');
        expect(new URL(calls[2]!.url).searchParams.get('jobId')).toBe('video-job');
        expect(body(calls[3]!).record.embed).toEqual({ $type: 'app.bsky.embed.video', video: blob });
    });
});
