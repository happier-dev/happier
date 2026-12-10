import { describe, expect, it } from 'vitest';
import { xAdapter } from './x.js';
import type { Media, Transport } from './contract.js';

function createDeferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

describe('W71 social xAdapter media upload concurrency cost contract', () => {
  it('uploads non-release images concurrently while preserving media_ids order', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let uploadCounter = 0;
    const overlapped = createDeferred();
    let postedBody: Record<string, unknown> | undefined;

    const transport: Transport = {
      signal: new AbortController().signal,
      http: {
        async request(req) {
          if (req.url.endsWith('/2/media/upload')) {
            const payload = JSON.parse(Buffer.from(req.body as Uint8Array).toString('utf8')) as { media: string };
            const label = Buffer.from(payload.media, 'base64').toString('utf8');
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            if (inFlight >= 4) overlapped.resolve();
            await Promise.race([overlapped.promise, new Promise((r) => setTimeout(r, 30))]);
            inFlight -= 1;
            uploadCounter += 1;
            return {
              status: 200,
              finalUrl: req.url,
              headers: {},
              body: Buffer.from(JSON.stringify({ data: { id: `id-${label}` } })),
            };
          }
          postedBody = JSON.parse(Buffer.from(req.body as Uint8Array).toString('utf8')) as Record<string, unknown>;
          return {
            status: 200,
            finalUrl: req.url,
            headers: {},
            body: Buffer.from(JSON.stringify({ data: { id: 'tweet-99' } })),
          };
        },
      },
    };

    const adapter = xAdapter(transport, {
      token: 'tok',
      identity: { id: 'u1', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' },
    });

    const media: Media[] = [0, 1, 2, 3].map((idx) => {
      const bytes = Buffer.from(`img-${idx}`);
      return {
        name: `img-${idx}.png`,
        type: 'image/png',
        size: bytes.byteLength,
        read: async () => bytes,
      };
    });

    const post = await adapter.publish({ text: 'Four images', media });
    expect(post.id).toBe('tweet-99');
    expect(uploadCounter).toBe(4);
    expect((postedBody?.media as { media_ids: string[] }).media_ids).toEqual(['id-img-0', 'id-img-1', 'id-img-2', 'id-img-3']);
    expect(maxInFlight).toBeGreaterThanOrEqual(4);
  });

  it('keeps media uploads sequential when any media carries a release handle', async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    const released: number[] = [];

    const transport: Transport = {
      signal: new AbortController().signal,
      http: {
        async request(req) {
          if (req.url.endsWith('/2/media/upload')) {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((r) => setTimeout(r, 10));
            inFlight -= 1;
            return {
              status: 200,
              finalUrl: req.url,
              headers: {},
              body: Buffer.from(JSON.stringify({ data: { id: 'm-1' } })),
            };
          }
          return {
            status: 200,
            finalUrl: req.url,
            headers: {},
            body: Buffer.from(JSON.stringify({ data: { id: 'tweet-100' } })),
          };
        },
      },
    };

    const adapter = xAdapter(transport, {
      token: 'tok',
      identity: { id: 'u1', handle: 'alice', displayName: 'Alice', profileUrl: 'https://x.com/alice' },
    });

    const media: Media[] = [0, 1].map((idx) => {
      const bytes = Buffer.from(`img-${idx}`);
      return {
        name: `img-${idx}.png`,
        type: 'image/png',
        size: bytes.byteLength,
        read: async () => bytes,
        release: () => { released.push(idx); },
      };
    });

    await adapter.publish({ text: 'Release handles', media });
    expect(maxInFlight).toBe(1);
    expect(released).toEqual([0, 1]);
  });
});
