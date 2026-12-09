import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PluginInvocationContext } from '@happier-dev/plugin-sdk';
import type { HttpRequest, HttpService } from '@happier-dev/plugin-sdk/http';
import { hashBytes } from './postHash.js';
import { repliesInbox } from './posting.js';
import { schedule } from './scheduled.js';
import { linkedinAdapter } from './providers/linkedin.js';
import { instagramProvider } from './providers/meta.js';
import {
    describeSocialWhen,
    projectSocialCalendar,
    projectSocialQueue,
    socialCalendarRange,
} from './ui/model.js';
import { compactNumber, timeWords } from './ui/posts/postWords.js';
import { ACCOUNTS, NOW, ZONE } from './ui/fixtures.testSupport.js';

afterEach(() => vi.restoreAllMocks());

function createConcurrencyTracker() {
    let inFlight = 0;
    let maxInFlight = 0;
    const wait = () => new Promise<void>(resolve => setImmediate(resolve));
    return {
        get maxInFlight() {
            return maxInFlight;
        },
        async track<T>(fn: () => Promise<T>): Promise<T> {
            inFlight += 1;
            if (inFlight > maxInFlight) maxInFlight = inFlight;
            try {
                await wait();
                return await fn();
            } finally {
                inFlight -= 1;
            }
        },
    };
}

describe('Social performance cost contracts', () => {
    it('repliesInbox fetches replies concurrently with bounded fan-out while preserving order', async () => {
        const tracker = createConcurrencyTracker();
        const account = {
            service: { pluginId: 'happier.social', localId: 'bluesky' },
            accountId: 'did:plc:alice',
        };
        const rows = Array.from({ length: 12 }, (_, index) => ({
            rowId: `sched-${index}`,
            revision: 1,
            value: {
                id: `sched-${index}`,
                account,
                parts: [{ text: `Post ${index}` }],
                scheduledAt: NOW + index,
                automationId: null,
                outcome: {
                    status: 'published',
                    posts: [{
                        id: `at://did:plc:alice/app.bsky.feed.post/${index}`,
                        url: `https://bsky.app/profile/alice/post/${index}`,
                    }],
                },
            },
        }));
        const grant = JSON.stringify({
            serviceUrl: 'https://bsky.social',
            session: { did: 'did:plc:alice', handle: 'alice.bsky.social', accessJwt: 'jwt', refreshJwt: 'ref' },
        });
        const http: Pick<HttpService, 'request'> = {
            async request(req: HttpRequest) {
                return tracker.track(async () => {
                    const uri = new URL(req.url).searchParams.get('uri')!;
                    const idx = uri.split('/').at(-1)!;
                    return {
                        status: 200,
                        finalUrl: req.url,
                        headers: {},
                        body: Buffer.from(JSON.stringify({
                            thread: {
                                $type: 'app.bsky.feed.defs#threadViewPost',
                                post: { uri },
                                replies: [{
                                    $type: 'app.bsky.feed.defs#threadViewPost',
                                    post: {
                                        uri: `at://did:plc:reader/app.bsky.feed.post/r${idx}`,
                                        author: { handle: 'reader.bsky.social' },
                                        record: { text: `Reply ${idx}` },
                                    },
                                }],
                            },
                        })),
                    };
                });
            },
        };
        const context = {
            signal: new AbortController().signal,
            invokedAtMs: NOW,
            services: {
                http,
                connectedAccounts: {
                    getBinding: async () => ({ account }),
                    materialize: async () => ({ kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: grant } }),
                },
                storage: {
                    account: {
                        collection: () => ({
                            query: async () => ({ rows, nextCursor: null }),
                        }),
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        const result = await repliesInbox({ account: { kind: 'connectedAccount', account } }, context);
        expect(result.items).toHaveLength(12);
        expect(result.items.map(item => item.scheduledPostId)).toEqual(rows.map(r => r.rowId));
        expect(tracker.maxInFlight).toBeGreaterThanOrEqual(4);
        expect(tracker.maxInFlight).toBeLessThanOrEqual(8);
    });

    it('prepareCloudMediaHandoffs fetches artifact handoffs concurrently while preserving attachment order', async () => {
        const tracker = createConcurrencyTracker();
        const account = {
            service: { pluginId: 'happier.social', localId: 'x' },
            accountId: 'x-1',
        };
        const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0);
        const pngDigest = hashBytes(png);
        const media = Array.from({ length: 6 }, (_, i) => ({
            path: `slide-${i}.png`,
            mimeType: 'image/png' as const,
            size: png.byteLength,
            sha256: pngDigest,
            artifactId: `art-${i}`,
            artifactRevision: { headerVersion: 1, bodyVersion: 1 },
        }));
        const grant = JSON.stringify({
            token: 'access',
            identity: { id: 'x-1', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' },
        });
        let capturedHandoffs: unknown[] = [];
        const context = {
            signal: new AbortController().signal,
            invokedAtMs: NOW,
            chosenMachine: { machineId: 'm-1' },
            requesterAccount: { accountId: 'acct-1' },
            services: {
                http: { request: async () => ({ status: 200, finalUrl: '', headers: {}, body: Buffer.from('{}') }) },
                connectedAccounts: {
                    getBinding: async () => ({ account }),
                    materialize: async () => ({ kind: 'environment', env: { HAPPIER_SOCIAL_GRANT: grant } }),
                },
                actions: {
                    execute: async (actionId: unknown, input: Record<string, unknown>, opts?: {
                        artifactBinaryTransfer?: {
                            opened?: (id: string, bytes: Uint8Array) => void;
                            scheduledMediaHandoff?: {
                                request: { artifactId: string };
                                prepared: (value: unknown) => void;
                            };
                        };
                    }) => {
                        if (actionId === 'artifact.get') {
                            if (opts?.artifactBinaryTransfer?.scheduledMediaHandoff) {
                                return tracker.track(async () => {
                                    const id = opts.artifactBinaryTransfer!.scheduledMediaHandoff!.request.artifactId;
                                    opts.artifactBinaryTransfer!.scheduledMediaHandoff!.prepared({ artifactId: id });
                                    return { artifact: { revision: { headerVersion: 1, bodyVersion: 1 } } };
                                });
                            }
                            opts?.artifactBinaryTransfer?.opened?.(String(input.artifactId), png);
                            return { artifact: { revision: { headerVersion: 1, bodyVersion: 1 } } };
                        }
                        if (actionId === 'workflow.trigger.add') {
                            capturedHandoffs = (input.cloudGrowth as { mediaHandoffs: unknown[] }).mediaHandoffs;
                            return { set: { automationId: 'auto-1', revision: 1 } };
                        }
                        return { revision: 1 };
                    },
                },
            },
        } as unknown as PluginInvocationContext;

        await schedule({
            parts: [
                { text: 'Carousel 1', media: media.slice(0, 3) },
                { text: 'Carousel 2', media: media.slice(3, 6) },
            ],
            scheduledAt: NOW + 60_000,
            project: { machineId: 'm-1', directory: '/repo' },
            siteId: 'site-1',
            cloudDisclosureAccepted: true,
            cloudCredential: { resourceId: 'cred-1', revision: 1 },
        }, context);

        expect(capturedHandoffs).toEqual(media.map(m => ({ artifactId: m.artifactId })));
        expect(tracker.maxInFlight).toBeGreaterThanOrEqual(4);
        expect(tracker.maxInFlight).toBeLessThanOrEqual(8);
    });

    it('linkedinAdapter uploads multi-image posts concurrently while preserving image order', async () => {
        const tracker = createConcurrencyTracker();
        let postPayload: Record<string, unknown> | undefined;
        let nextImage = 0;
        const imageByUrl = new Map<string, string>();
        const http: Pick<HttpService, 'request'> = {
            async request(req: HttpRequest) {
                if (req.url.endsWith('/rest/posts')) {
                    postPayload = JSON.parse(Buffer.from(req.body as Uint8Array).toString('utf8'));
                    return { status: 201, finalUrl: req.url, headers: { 'x-restli-id': 'urn:li:share:1' }, body: Buffer.from('{}') };
                }
                return tracker.track(async () => {
                    if (req.url.endsWith('initializeUpload')) {
                        const idx = nextImage++;
                        const uploadUrl = `https://www.linkedin.com/dms-uploads/${idx}`;
                        imageByUrl.set(uploadUrl, `urn:li:image:${idx}`);
                        return {
                            status: 200,
                            finalUrl: req.url,
                            headers: {},
                            body: Buffer.from(JSON.stringify({ value: { image: `urn:li:image:${idx}`, uploadUrl } })),
                        };
                    }
                    return { status: 200, finalUrl: req.url, headers: {}, body: Buffer.from('{}') };
                });
            },
        };
        const adapter = linkedinAdapter(
            { http, signal: new AbortController().signal },
            { token: 'tok', identity: { id: 'p1', handle: 'p1', displayName: 'P1', profileUrl: 'https://linkedin.com/in/p1' } },
        );
        const media = Array.from({ length: 6 }, (_, i) => ({
            type: 'image/png' as const,
            name: `img-${i}.png`,
            altText: `Alt ${i}`,
            size: 3,
            read: async () => Buffer.from([1, 2, i]),
        }));

        await adapter.publish({ text: 'Multi-image', media });
        const images = (postPayload?.content as { multiImage: { images: Array<{ altText: string }> } }).multiImage.images;
        expect(images.map(img => img.altText)).toEqual(media.map(m => m.altText));
        expect(tracker.maxInFlight).toBeGreaterThanOrEqual(4);
        expect(tracker.maxInFlight).toBeLessThanOrEqual(8);
    });

    it('instagramProvider creates carousel children concurrently while preserving slide order', async () => {
        const tracker = createConcurrencyTracker();
        let carouselFields = new URLSearchParams();
        const http: Pick<HttpService, 'request'> = {
            async request(req: HttpRequest) {
                if (req.url.includes('/content_publishing_limit')) {
                    return {
                        status: 200, finalUrl: req.url, headers: {},
                        body: Buffer.from(JSON.stringify({ data: [{ quota_usage: 0, config: { quota_total: 50 } }] })),
                    };
                }
                if (req.url.includes('?fields=status_code')) {
                    return { status: 200, finalUrl: req.url, headers: {}, body: Buffer.from(JSON.stringify({ status_code: 'FINISHED' })) };
                }
                if (req.url.includes('/media_publish')) {
                    return { status: 200, finalUrl: req.url, headers: {}, body: Buffer.from(JSON.stringify({ id: 'ig-post-1' })) };
                }
                if (req.url.includes('?fields=permalink')) {
                    return { status: 200, finalUrl: req.url, headers: {}, body: Buffer.from(JSON.stringify({ permalink: 'https://instagram.com/p/1' })) };
                }
                const params = new URLSearchParams(Buffer.from(req.body as Uint8Array).toString('utf8'));
                if (params.get('media_type') === 'CAROUSEL') {
                    carouselFields = params;
                    return { status: 200, finalUrl: req.url, headers: {}, body: Buffer.from(JSON.stringify({ id: 'carousel-parent' })) };
                }
                return tracker.track(async () => {
                    const url = params.get('image_url')!;
                    const idx = url.split('/').at(-1)!.replace('.jpg', '');
                    return { status: 200, finalUrl: req.url, headers: {}, body: Buffer.from(JSON.stringify({ id: `child-${idx}` })) };
                });
            },
        };
        const adapter = instagramProvider(
            { http, signal: new AbortController().signal },
            { token: 'tok', identity: { id: 'ig-1', handle: 'lumen', displayName: 'lumen', profileUrl: 'https://instagram.com/lumen' } },
        );
        const media = Array.from({ length: 6 }, (_, i) => ({
            type: 'image/jpeg' as const,
            name: `slide-${i}.jpg`,
            size: 3,
            deliveryUrl: `https://cdn.example.com/${i}.jpg`,
            read: async () => Buffer.from([1, 2, 3]),
        }));

        await adapter.createPublication({ text: 'Carousel', media });
        expect(carouselFields.get('children')).toBe('child-0,child-1,child-2,child-3,child-4,child-5');
        expect(tracker.maxInFlight).toBeGreaterThanOrEqual(4);
        expect(tracker.maxInFlight).toBeLessThanOrEqual(8);
    });

    it('reuses cached Intl.DateTimeFormat and Intl.NumberFormat across 200 queued/calendar posts', () => {
        let dtfCalls = 0;
        let nfCalls = 0;
        const OrigDTF = Intl.DateTimeFormat;
        const OrigNF = Intl.NumberFormat;
        vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (this: unknown, ...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
            dtfCalls += 1;
            return new OrigDTF(...args);
        } as unknown as typeof Intl.DateTimeFormat);
        vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            nfCalls += 1;
            return new OrigNF(...args);
        } as unknown as typeof Intl.NumberFormat);

        const posts = Array.from({ length: 200 }, (_, i) => ({
            id: `post-${i}`,
            accountId: ACCOUNTS[0]!.id,
            parts: [{ text: `Post ${i}` }],
            scheduledAt: NOW + (i % 20) * 86_400_000,
            outcome: null,
            automationEnabled: true,
            machineName: 'box-1',
        }));

        const queue = projectSocialQueue({ posts, accounts: ACCOUNTS, now: NOW, timeZone: ZONE });
        const range = socialCalendarRange('month', NOW, ZONE);
        const calendar = projectSocialCalendar({ queue, published: [], range, networks: null, timeZone: ZONE });
        const clock = { now: NOW, locale: 'en-US', timeZone: ZONE };
        for (const post of queue) {
            describeSocialWhen(post.scheduledAt, NOW, 'en-US', ZONE);
            timeWords(post.scheduledAt, clock);
            compactNumber(1234 + queue.length, 'en-US');
        }

        expect(queue).toHaveLength(200);
        expect(calendar.size).toBeGreaterThan(0);
        expect(dtfCalls).toBeLessThanOrEqual(6);
        expect(nfCalls).toBeLessThanOrEqual(2);
    });
});
