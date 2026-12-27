import { createHash } from 'node:crypto';
import { z } from 'zod/mini';
import { AsyncTtlCache } from '@happier-dev/protocol';
import {
    COPIED_STOCK_MEDIA_V1,
    type CopiedStockMediaProviderV1,
    type CopiedStockMediaAcquireResultV1,
    type PluginMediaSourceSearchResultV1,
} from '@happier-dev/protocol/plugins/contributions/media-source';

import { fetchMediaImageCopy, type MediaImageMime } from './fetchMediaImageCopy';

const pexelsOrigin = 'https://api.pexels.com';
const pixabayOrigin = 'https://pixabay.com';
const pexels = COPIED_STOCK_MEDIA_V1.pexels;
const pixabay = COPIED_STOCK_MEDIA_V1.pixabay;
// Pixabay's API terms require search responses to be reused for 24 hours.
const dayMs = 24 * 60 * 60 * 1000;
const pixabayResponses = new AsyncTtlCache<z.infer<typeof pixabayPage>>({ successTtlMs: dayMs, errorTtlMs: 0 });

const idSchema = z.number().check(z.int(), z.positive());
const pexelsPhoto = z.object({ id: idSchema, photographer: z.string(), alt: z.optional(z.nullable(z.string())), url: z.string(),
    src: z.object({ small: z.string(), large: z.string() }) });
const pexelsPage = z.object({ photos: z.array(z.unknown()), next_page: z.optional(z.nullable(z.string())) });
const pixabayHit = z.object({ id: idSchema, user: z.string(), tags: z.string(), pageURL: z.string(), type: z.enum(['illustration', 'vector']),
    previewURL: z.string(), largeImageURL: z.string(), vectorURL: z.optional(z.string()) });
const pixabayPage = z.object({ hits: z.array(z.unknown()), totalHits: z.number().check(z.int(), z.nonnegative()) });
const positiveInteger = /^[1-9][0-9]*$/u;

function ownedUrl(value: string, origins: readonly string[]): string | null {
    if (!URL.canParse(value)) return null;
    const url = new URL(value);
    return origins.includes(url.origin) && !url.username && !url.password && !url.hash ? url.href : null;
}

type SearchResult = Extract<PluginMediaSourceSearchResultV1, { kind: 'results' }>;
type Item = SearchResult['items'][number];
type Entry = Readonly<{ item: Item; imageUrl: string; vectorUrl?: string }>;

function projectPexels(raw: unknown): Entry[] {
    const parsed = pexelsPhoto.safeParse(raw);
    if (!parsed.success) return [];
    const { id, photographer, alt, url, src } = parsed.data;
    const page = ownedUrl(url, ['https://www.pexels.com']);
    const imageUrl = ownedUrl(src.large, pexels.previewOrigins);
    const previewUrl = ownedUrl(src.small, pexels.previewOrigins);
    const artist = photographer.trim();
    if (!page || !imageUrl || !previewUrl || !artist) return [];
    return [{ imageUrl, item: { itemRef: String(id), label: alt?.trim() || artist, previewUrl,
        credit: { text: `${artist} on Pexels`, url: page } } }];
}

function projectPixabay(raw: unknown): Entry[] {
    const parsed = pixabayHit.safeParse(raw);
    if (!parsed.success) return [];
    const { id, tags, user, type, pageURL, previewURL, largeImageURL, vectorURL } = parsed.data;
    const page = ownedUrl(pageURL, [pixabayOrigin]);
    // The API names its larger files on pixabay.com, which the Home copies from; browsers only see the CDN preview.
    const fileOrigins = [pixabayOrigin, ...pixabay.previewOrigins];
    const imageUrl = ownedUrl(largeImageURL, fileOrigins);
    const previewUrl = ownedUrl(previewURL, pixabay.previewOrigins);
    const vectorUrl = type === 'vector' && vectorURL ? ownedUrl(vectorURL, fileOrigins) : null;
    const artist = user.trim();
    if (!page || !imageUrl || !previewUrl || !artist) return [];
    return [{ imageUrl, ...(vectorUrl ? { vectorUrl } : {}), item: { itemRef: String(id), label: tags.trim() || artist,
        collection: type, previewUrl, credit: { text: `${artist} on Pixabay`, url: page } } }];
}

function refused(provider: CopiedStockMediaProviderV1, reason: string) {
    return { kind: 'refused', code: `${provider}_${reason}` } as const;
}

class StockMediaRequestError extends Error {
    constructor(readonly status: number) { super('Stock media provider request failed'); }
}

async function providerJson(url: URL, signal: AbortSignal, headers?: RequestInit['headers']): Promise<unknown> {
    const response = await fetch(url, { ...(headers ? { headers } : {}), redirect: 'error', signal });
    if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw new StockMediaRequestError(response.status);
    }
    return response.json();
}

async function readPixabay(url: URL, key: string, signal: AbortSignal) {
    const cacheKey = createHash('sha256').update(url.href).update('\0').update(key).digest('hex');
    const hit = pixabayResponses.get(cacheKey);
    if (hit?.kind === 'success' && pixabayResponses.isFresh(hit)) return hit.value;
    // The existing cache owns concurrent observers and their cancellation. Expired responses
    // can be discarded when a new provider response takes their place.
    return pixabayResponses.runDedupe(cacheKey, async ({ signal: sharedSignal, isCurrent }) => {
        url.searchParams.set('key', key);
        const body = pixabayPage.safeParse(await providerJson(url, sharedSignal));
        if (!body.success) throw new StockMediaRequestError(502);
        if (isCurrent()) {
            for (const previousKey of pixabayResponses.keys()) {
                const entry = pixabayResponses.get(previousKey);
                if (previousKey !== cacheKey && entry && !pixabayResponses.isFresh(entry)) pixabayResponses.delete(previousKey);
            }
            pixabayResponses.setSuccess(cacheKey, body.data);
        }
        return body.data;
    }, { signal });
}

function failed(provider: CopiedStockMediaProviderV1, error: unknown) {
    const status = error instanceof StockMediaRequestError ? error.status : null;
    return refused(provider, status === 429 ? 'rate_limited' : status === 404 ? 'not_found' : 'provider_unavailable');
}

const pixabayCollections = [{ id: 'illustration', title: 'Illustrations', rights: pixabay.rights },
    { id: 'vector', title: 'Vectors', rights: pixabay.rights }];

export async function searchCopiedStockMedia(provider: CopiedStockMediaProviderV1, input: { query: string; cursor?: string; collection?: string },
    key: string, signal: AbortSignal): Promise<PluginMediaSourceSearchResultV1> {
    const page = input.cursor && positiveInteger.test(input.cursor) ? Number(input.cursor) : 1;
    const query = input.query.trim();
    const collections = provider === 'pixabay' ? pixabayCollections : undefined;
    if (!query) return { kind: 'results', items: [], ...(collections ? { collections } : {}) };
    if (!Number.isSafeInteger(page)) return refused(provider, 'invalid_cursor');
    try {
        if (provider === 'pexels') {
            const url = new URL('/v1/search', pexelsOrigin);
            url.search = new URLSearchParams({ query, page: String(page) }).toString();
            const body = pexelsPage.safeParse(await providerJson(url, signal, { authorization: key }));
            if (!body.success) return refused(provider, 'provider_unavailable');
            return { kind: 'results', items: body.data.photos.flatMap(projectPexels).map(entry => entry.item),
                ...(body.data.next_page ? { nextCursor: String(page + 1) } : {}) };
        }
        const collection = input.collection ?? 'illustration';
        if (!pixabayCollections.some(({ id }) => id === collection)) return refused(provider, 'collection_unavailable');
        const url = new URL('/api/', pixabayOrigin);
        const perPage = 20; // Pixabay's documented default page size.
        url.search = new URLSearchParams({ q: query, image_type: collection, page: String(page), safesearch: 'true' }).toString();
        const body = await readPixabay(url, key, signal);
        return { kind: 'results', collections: pixabayCollections,
            items: body.hits.flatMap(projectPixabay).map(entry => entry.item),
            ...(body.totalHits > perPage * page ? { nextCursor: String(page + 1) } : {}) };
    } catch (error) {
        signal.throwIfAborted();
        return failed(provider, error);
    }
}

const rasterMimes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] satisfies MediaImageMime[];

export async function acquireCopiedStockMedia(provider: CopiedStockMediaProviderV1, itemRef: string, key: string,
    signal: AbortSignal): Promise<CopiedStockMediaAcquireResultV1> {
    if (!positiveInteger.test(itemRef)) return refused(provider, 'not_found');
    try {
        let entries: Entry[];
        if (provider === 'pexels') {
            const url = new URL(`/v1/photos/${itemRef}`, pexelsOrigin);
            entries = projectPexels(await providerJson(url, signal, { authorization: key }));
        } else {
            const url = new URL('/api/', pixabayOrigin);
            url.searchParams.set('id', itemRef);
            entries = (await readPixabay(url, key, signal)).hits.flatMap(projectPixabay);
        }
        const entry = entries.find(candidate => candidate.item.itemRef === itemRef);
        if (!entry) return refused(provider, 'not_found');
        const { vectorUrl, imageUrl, item } = entry;
        const copy = await fetchMediaImageCopy(vectorUrl ?? imageUrl, vectorUrl ? ['image/svg+xml'] : rasterMimes, signal);
        if (!copy.ok) return refused(provider, copy.error);
        return { kind: 'bytes', ...copy.value, rights: COPIED_STOCK_MEDIA_V1[provider].rights, credit: item.credit ?? null };
    } catch (error) {
        signal.throwIfAborted();
        return failed(provider, error);
    }
}
