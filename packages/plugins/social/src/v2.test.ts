import { describe, expect, it, vi } from 'vitest';
import type { HttpRequest } from '@happier-dev/plugin-sdk/http';
import { mastodonProvider } from './providers/mastodon.js';
import { devtoProvider } from './providers/devto.js';
import { facebookProvider, instagramProvider, threadsProvider } from './providers/meta.js';
import { publishThread } from './providers.js';
import { tagGrowthLinks } from './utm.js';
import { manifest } from './manifest.js';
import { openHostedSocialProvider, prepareHostedSocialParts } from './scheduledPostsHosted.js';
import { nativeProviders } from './providerRegistry.js';

const identity = { id: 'alice', handle: 'alice', displayName: 'Alice', profileUrl: 'https://social.example/alice' };
const grant = { identity, token: 'test-token' };
function fakeHttp(responses: unknown[]) {
    const calls: HttpRequest[] = [];
    return {
        calls,
        signal: new AbortController().signal,
        http: { request: vi.fn(async (input: HttpRequest) => {
            calls.push(input);
            if (!responses.length) throw new Error('Unplanned vendor request');
            return { status: 200, headers: {}, body: Buffer.from(JSON.stringify(responses.shift())), finalUrl: input.url };
        }) },
    };
}

describe('Social provider publication', () => {
    it('sends an immediate status with media, request identity and reply context to the connected instance', async () => {
        const io = fakeHttp([{ id: 'media', url: 'https://social.example/media' }, { id: 'one', url: 'https://social.example/one' },
            { id: 'two', url: 'https://social.example/two' }]);
        const adapter = mastodonProvider(io, { ...grant, origin: 'https://social.example' });
        await expect(publishThread(async () => adapter, [{ text: 'Post', media: [{
            type: 'image/jpeg', name: 'image.jpg', size: 2, read: async () => Uint8Array.of(1, 2),
        }] }, { text: 'Follow-up' }], [], { key: 'approved' })).resolves.toMatchObject({ status: 'published' });
        expect(io.calls.map(call => call.url)).toEqual([
            'https://social.example/api/v2/media', 'https://social.example/api/v1/statuses', 'https://social.example/api/v1/statuses',
        ]);
        expect(io.calls[1]?.headers).toHaveProperty('idempotency-key', 'approved:0');
        expect(JSON.parse(String(io.calls[2]?.body))).toEqual({ status: 'Follow-up', in_reply_to_id: 'one' });
    });

    it('reads Mastodon post counts under the names every network shares', async () => {
        const io = fakeHttp([{ id: 'one', replies_count: 1, reblogs_count: 2, favourites_count: 3 }]);
        const adapter = mastodonProvider(io, { ...grant, origin: 'https://social.example' });
        await expect(adapter.readPostMetrics?.('one')).resolves.toMatchObject({ counts: { replies: 1, reposts: 2, likes: 3 } });
    });

    it('publishes the approved title, markdown and canonical link using the personal API key', async () => {
        const io = fakeHttp([{ id: 1, url: 'https://dev.to/alice/one' }]);
        const adapter = devtoProvider(io, grant);
        await expect(publishThread(async () => adapter, [{
            text: '# Body', article: { title: 'Title', canonicalUrl: 'https://growth.example/article' },
        }])).resolves.toMatchObject({ status: 'published' });
        expect(io.calls[0]).toMatchObject({ url: 'https://dev.to/api/articles', headers: { 'api-key': 'test-token' } });
        expect(JSON.parse(String(io.calls[0]?.body))).toEqual({
            article: { title: 'Title', body_markdown: '# Body', canonical_url: 'https://growth.example/article', published: true },
        });
    });

    const media = {
        type: 'image/jpeg' as const, size: 2, name: 'image.jpg',
        deliveryUrl: 'https://delivery.example/admitted', read: async () => Uint8Array.of(1, 2),
    };
    const limits = { data: [{ quota_usage: 1, config: { quota_total: 100 } }] };

    it('publishes an Instagram carousel through the hosted delivery hook', async () => {
        const io = fakeHttp([limits, { id: 'first' }, { id: 'second' }, { status_code: 'FINISHED' }, { id: 'carousel' }, { status_code: 'FINISHED' },
            { id: 'post' }, { permalink: 'https://social.example/post' }]);
        const { type, name } = media;
        const growthMediaDelivery = vi.fn(async () => 'https://delivery.example/signed');
        const parts = prepareHostedSocialParts([{ text: 'Carousel', media: [{ type, name, bytes: Uint8Array.of(1) },
            { type: 'video/mp4', name: 'clip.mp4', bytes: Uint8Array.of(2) }] }], {
            signal: io.signal, growthMediaDelivery,
        });
        await expect(publishThread(() => openHostedSocialProvider('instagram', JSON.stringify(grant), io), parts))
            .resolves.toMatchObject({ status: 'published' });
        expect(new URLSearchParams(String(io.calls[1]?.body)).get('image_url')).toBe('https://delivery.example/signed');
        expect(new URLSearchParams(String(io.calls[2]?.body)).get('media_type')).toBe('VIDEO');
        expect(new URL(io.calls[3]!.url).pathname).toMatch(/\/second$/);
        expect(new URLSearchParams(String(io.calls[4]?.body)).get('children')).toBe('first,second');
    });

    it('describes native publish requirements and hosted secret eligibility', () => {
        expect(nativeProviders).toHaveLength(8);
        expect(nativeProviders).toEqual(expect.arrayContaining([
            expect.objectContaining({ id: 'instagram', requiresMedia: true, cloudEligible: true, secretPurpose: expect.any(String), connectGuide: expect.any(String) }),
            expect.objectContaining({ id: 'devto', requiresArticleTitle: true, cloudEligible: true }),
            expect.objectContaining({ id: 'mastodon', cloudEligible: false, supportsMetrics: true }),
        ]));
    });

    it('checks the Instagram quota before creating a container and polls until it can publish', async () => {
        const io = fakeHttp([limits, { id: 'container' }, { status_code: 'IN_PROGRESS' },
            { status_code: 'FINISHED' }, { id: 'post' }, { permalink: 'https://social.example/post' }]);
        const sleep = vi.fn(async () => {});
        await expect(publishThread(async () => instagramProvider(io, grant), [{ text: 'Caption', media: [media] }], [], { sleep }))
            .resolves.toMatchObject({ status: 'published', posts: [{ id: 'post' }] });
        expect(sleep).toHaveBeenCalledOnce();
        expect(io.calls.map(call => new URL(call.url).pathname.split('/').at(-1))).toEqual([
            'content_publishing_limit', 'media', 'container', 'container', 'media_publish', 'post',
        ]);
        expect(String(io.calls[1]?.body)).toContain(encodeURIComponent(media.deliveryUrl));
    });

    it('still posts when Instagram does not say how much of the quota is used', async () => {
        const io = fakeHttp([{ data: [] }, { id: 'container' }, { status_code: 'FINISHED' }, { id: 'post' },
            { permalink: 'https://social.example/post' }]);
        await expect(publishThread(async () => instagramProvider(io, grant), [{ text: 'Caption', media: [media] }]))
            .resolves.toMatchObject({ status: 'published', posts: [{ id: 'post' }] });
    });

    it('still posts when the quota read itself fails', async () => {
        const io = fakeHttp([{ id: 'container' }, { status_code: 'FINISHED' }, { id: 'post' }, { permalink: 'https://social.example/post' }]);
        io.http.request.mockRejectedValueOnce(new Error('quota read failed'));
        await expect(publishThread(async () => instagramProvider(io, grant), [{ text: 'Caption', media: [media] }]))
            .resolves.toMatchObject({ status: 'published', posts: [{ id: 'post' }] });
    });

    it('makes no container when Instagram has exhausted the rolling quota', async () => {
        const io = fakeHttp([{ data: [{ quota_usage: 100, config: { quota_total: 100 } }] }]);
        await expect(publishThread(async () => instagramProvider(io, grant), [{ text: 'Caption', media: [media] }]))
            .rejects.toMatchObject({ code: 'rate_limited' });
        expect(io.calls).toHaveLength(1);
    });

    it('inspects an interrupted finalize without blindly publishing again', async () => {
        const io = fakeHttp([{ status_code: 'FINISHED' }]);
        await expect(publishThread(async () => instagramProvider(io, grant), [{ text: 'Caption', media: [media] }], [], {
            resume: { id: 'container', createdAt: Date.now(), finalizing: true },
        })).resolves.toMatchObject({ status: 'outcome_unknown' });
        expect(io.calls.map(call => call.method ?? 'GET')).toEqual(['GET']);
    });

    it('uses the Page feed for text and a link and the media edges for photos and videos', async () => {
        const io = fakeHttp([{ id: 'page_post' }, { post_id: 'page_photo' }, { id: 'page_video' },
            { status: { video_status: 'processing' } }, { published: true, status: { video_status: 'ready' }, permalink_url: '/videos/page_video' }]);
        const adapter = facebookProvider(io, grant);
        for (const part of [{ text: 'Link https://growth.example/post' }, { text: 'Photo', media: [media] },
            { text: 'Video', media: [{ ...media, type: 'video/mp4' as const }] }]) {
            await expect(publishThread(async () => adapter, [part], [], { sleep: async () => {} })).resolves.toMatchObject({ status: 'published' });
        }
        expect(io.calls.map(call => new URL(call.url).pathname.split('/').at(-1)))
            .toEqual(['feed', 'photos', 'videos', 'page_video', 'page_video']);
        expect(new URLSearchParams(String(io.calls[0]?.body)).get('link')).toBe('https://growth.example/post');
    });

    it('creates then publishes a Threads text container without sending a native schedule', async () => {
        const io = fakeHttp([limits, { id: 'container' }, { status: 'FINISHED' }, { id: 'post' }, { permalink: 'https://social.example/post' }]);
        await expect(publishThread(async () => threadsProvider(io, grant), [{ text: 'Post' }]))
            .resolves.toMatchObject({ status: 'published', posts: [{ id: 'post' }] });
        expect(io.calls.map(call => new URL(call.url).pathname.split('/').at(-1))).toEqual(['threads_publishing_limit', 'threads', 'container', 'threads_publish', 'post']);
        expect(String(io.calls[1]?.body)).not.toContain('scheduled');
    });

    it('refuses missing or non-HTTPS delivery for Meta media before provider requests', async () => {
        const io = fakeHttp([]);
        for (const create of [instagramProvider, facebookProvider, threadsProvider]) {
            for (const deliveryUrl of [undefined, '', 'not-a-url', 'http://delivery.example/photo',
                'https://person:secret@delivery.example/photo', 'https://delivery.example/photo#preview']) {
                await expect(publishThread(async () => create(io, grant), [{
                    text: 'Photo', media: [{ ...media, deliveryUrl }],
                }])).rejects.toMatchObject({ code: 'media_delivery_unavailable' });
            }
        }
        expect(io.calls).toHaveLength(0);
    });
});

describe('Creator setup', () => {
    it('tags only the tracked site and preserves user values and fragments', () => {
        expect(tagGrowthLinks('Read https://growth.example/a?utm_source=mine&utm_campaign=spring#x or https://growth.example.evil/a.', {
            site: 'https://growth.example', network: 'test-network', publicToken: 'public-post-key',
        })).toBe('Read https://growth.example/a?utm_source=mine&utm_campaign=spring&utm_medium=social&happier_post=public-post-key#x or https://growth.example.evil/a.');
    });
    it('tags a balanced URL path inside sentence punctuation without touching lookalikes', () => {
        const tracking = { site: 'https://growth.example/guide', network: 'mastodon', publicToken: 'post-key' };
        expect(tagGrowthLinks(
            'See (https://growth.example/guide/setup_(Linux_(x86))?lang=en#install). '
            + 'Skip https://growth.example.evil/guide/setup_(Linux) and https://growth.example/guidebook/setup_(Linux).',
            tracking,
        )).toBe(
            'See (https://growth.example/guide/setup_(Linux_(x86))?lang=en&utm_source=mastodon&utm_medium=social&happier_post=post-key#install). '
            + 'Skip https://growth.example.evil/guide/setup_(Linux) and https://growth.example/guidebook/setup_(Linux).',
        );
    });
    it('tags a URL query with an unmatched opening parenthesis inside surrounding brackets', () => {
        const tracking = { site: 'https://growth.example', network: 'mastodon', publicToken: 'post-key' };
        expect(tagGrowthLinks('Read [https://growth.example/search?q=family(other].', tracking))
            .toBe('Read [https://growth.example/search?q=family%28other&utm_source=mastodon&utm_medium=social&happier_post=post-key].');
    });
    it('keeps square brackets of a path and still ends a link at the brackets around it', () => {
        const tracking = { site: 'https://growth.example', network: 'mastodon', publicToken: 'post-key' };
        const tags = '?utm_source=mastodon&utm_medium=social&happier_post=post-key';
        expect(tagGrowthLinks('https://growth.example/docs/[lang]/river[qa] and [https://growth.example/a] and [https://growth.example/b](https://growth.example/c[1]).', tracking))
            .toBe(`https://growth.example/docs/[lang]/river[qa]${tags} and [https://growth.example/a${tags}] and [https://growth.example/b${tags}](https://growth.example/c[1]${tags}).`);
    });

    it('exposes opt-in creator templates through the existing Workflow catalog', () => {
        expect(manifest.contributes.workflows?.map(workflow => workflow.id)).toEqual(expect.arrayContaining([
            'social-timed-auto-plug', 'social-evergreen', 'social-weekly-learning',
        ]));
    });
});
