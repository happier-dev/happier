import { afterEach, describe, expect, it, vi } from 'vitest';

import { blueskyAdapter } from './providers/bluesky.js';
import { mastodonProvider } from './providers/mastodon.js';
import { compactNumber } from './ui/posts/postWords.js';

afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
});

const encodeJson = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

function makeMedia(index: number) {
    const bytes = new Uint8Array([137, 80, 78, 71, index]);
    return {
        name: `img-${index}.png`,
        type: 'image/png' as const,
        size: bytes.byteLength,
        altText: `Alt ${index}`,
        read: async () => bytes,
    };
}

describe('W65-PLUGINS-P6 Social performance cost contracts', () => {
    it('blueskyAdapter uploads multiple images concurrently while preserving image order', async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        let uploadedCount = 0;
        let publishedBody: unknown = null;

        const adapter = blueskyAdapter(
            {
                signal: new AbortController().signal,
                http: {
                    request: async (req) => {
                        if (req.url.includes('com.atproto.repo.uploadBlob')) {
                            inFlight += 1;
                            if (inFlight > peakInFlight) peakInFlight = inFlight;
                            const body = req.body as Uint8Array;
                            const tag = body[body.byteLength - 1];
                            await new Promise((resolve) => setTimeout(resolve, 15));
                            inFlight -= 1;
                            uploadedCount += 1;
                            return { status: 200, headers: {}, finalUrl: req.url, body: encodeJson({ blob: { ref: `blob-${tag}` } }) };
                        }
                        publishedBody = JSON.parse(new TextDecoder().decode(req.body as Uint8Array));
                        return { status: 200, headers: {}, finalUrl: req.url, body: encodeJson({ uri: 'at://did:plc:1/app.bsky.feed.post/abc', cid: 'cid-1' }) };
                    },
                },
            },
            'https://bsky.social',
            { did: 'did:plc:1', handle: 'alice.bsky.social', accessJwt: 'tok' },
        );

        await adapter.publish({ text: 'Hello', media: [makeMedia(1), makeMedia(2), makeMedia(3), makeMedia(4)] });
        expect(uploadedCount).toBe(4);
        const embed = (publishedBody as { record: { embed: { images: Array<{ image: { ref: string }; alt: string }> } } }).record.embed;
        expect(embed.images.map((item) => item.image.ref)).toEqual(['blob-1', 'blob-2', 'blob-3', 'blob-4']);
        expect(embed.images.map((item) => item.alt)).toEqual(['Alt 1', 'Alt 2', 'Alt 3', 'Alt 4']);
        // On HEAD: serial loop has peakInFlight === 1; after: === 4.
        expect(peakInFlight).toBe(4);
    });

    it('mastodonProvider uploads multiple attachments concurrently while preserving media_ids order', async () => {
        let inFlight = 0;
        let peakInFlight = 0;
        let publishedMediaIds: string[] = [];

        const adapter = mastodonProvider(
            {
                signal: new AbortController().signal,
                http: {
                    request: async (req) => {
                        if (req.url.endsWith('/api/v2/media')) {
                            inFlight += 1;
                            if (inFlight > peakInFlight) peakInFlight = inFlight;
                            const text = new TextDecoder().decode(req.body as Uint8Array);
                            const match = /img-(\d+)\.png/.exec(text);
                            const id = `m-${match?.[1] ?? '0'}`;
                            await new Promise((resolve) => setTimeout(resolve, 15));
                            inFlight -= 1;
                            return { status: 200, headers: {}, finalUrl: req.url, body: encodeJson({ id }) };
                        }
                        const payload = JSON.parse(new TextDecoder().decode(req.body as Uint8Array)) as { media_ids?: string[] };
                        publishedMediaIds = payload.media_ids ?? [];
                        return { status: 200, headers: {}, finalUrl: req.url, body: encodeJson({ id: 'st-1', url: 'https://masto.example/@a/1' }) };
                    },
                },
            },
            {
                token: 'tok',
                identity: { id: '1', handle: '@a', displayName: 'A', profileUrl: 'https://masto.example/@a' },
                origin: 'https://masto.example',
            },
        );

        const res = await adapter.createPublication({ text: 'Hello', media: [makeMedia(1), makeMedia(2), makeMedia(3)] }); expect(res.status).toBe('completed');
        expect(publishedMediaIds).toEqual(['m-1', 'm-2', 'm-3']);
        // On HEAD: serial loop has peakInFlight === 1; after: === 3.
        expect(peakInFlight).toBe(3);
    });

    it('compactNumber respects Hermes Intl.NumberFormat constructor identity swaps', () => {
        const OrigNf = Intl.NumberFormat;
        let count1 = 0;
        const Nf1 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            count1 += 1;
            return new OrigNf(...args);
        }) as unknown as typeof Intl.NumberFormat;
        vi.stubGlobal('Intl', { ...Intl, NumberFormat: Nf1 });

        expect(compactNumber(1500, 'en-US')).toBeTruthy();
        expect(compactNumber(2500, 'en-US')).toBeTruthy();
        expect(count1).toBe(1);

        let count2 = 0;
        const Nf2 = vi.fn(function (this: unknown, ...args: ConstructorParameters<typeof Intl.NumberFormat>) {
            count2 += 1;
            return new OrigNf(...args);
        }) as unknown as typeof Intl.NumberFormat;
        vi.stubGlobal('Intl', { ...Intl, NumberFormat: Nf2 });

        expect(compactNumber(3500, 'en-US')).toBeTruthy();
        // On HEAD: compactNumber ignores constructor swap and reuses stale formatter (count2 === 0).
        expect(count2).toBe(1);
    });
});
