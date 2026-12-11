import type {
    PluginMediaSourceAcquireResultV1,
    PluginMediaSourceSearchInputV1,
    PluginMediaSourceSearchResultV1,
} from '@happier-dev/plugin-sdk';
import type { PluginAccountActionContext } from '@happier-dev/plugin-sdk/actions';

const API_ORIGIN = 'https://api.klipy.com';
const RIGHTS = { label: 'KLIPY API Terms', termsUrl: 'https://klipy.com/support/api-terms' } as const;
const CREDIT = { text: 'KLIPY' } as const;

type GifItem = Readonly<{ slug: string; title: string; file: Record<string, unknown> | undefined }>;
type GifRequestContext = Pick<PluginAccountActionContext, 'signal'> & {
    services: Pick<PluginAccountActionContext['services'], 'http'>;
};

function readObject(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : undefined;
}

function readItem(value: unknown): GifItem | null {
    const item = readObject(value);
    if (!item || item.type !== 'gif' || typeof item.slug !== 'string' || item.slug.length === 0
        || typeof item.title !== 'string') return null;
    return { slug: item.slug, title: item.title, file: readObject(item.file) };
}

function readDeliveryUrl(item: GifItem, sizes: readonly string[]): string | undefined {
    for (const size of sizes) {
        const url = readObject(readObject(item.file?.[size])?.gif)?.url;
        if (typeof url === 'string' && /^https:\/\/[^\s]+$/u.test(url)) return url;
    }
    return undefined;
}

async function requestGifs(appKey: string, operation: 'search' | 'trending' | 'items', query: URLSearchParams, context: GifRequestContext) {
    const url = `${API_ORIGIN}/api/v1/${encodeURIComponent(appKey)}/gifs/${operation}?${query}`;
    const { signal } = context;
    signal.throwIfAborted();
    try {
        const response = await context.services.http.request({ url, method: 'GET', redirect: 'error' }, { signal });
        signal.throwIfAborted();
        if (response.status < 200 || response.status >= 300) return null;
        const payload = readObject(JSON.parse(new TextDecoder().decode(response.body)));
        const data = payload?.result === true ? readObject(payload.data) : undefined;
        return data && Array.isArray(data.data) ? { results: data.data as unknown[], page: data.current_page, hasNext: data.has_next } : null;
    } catch (error) {
        if (signal.aborted) throw error;
        return null;
    }
}

export async function searchKlipyGifs(
    input: PluginMediaSourceSearchInputV1,
    appKey: string,
    context: GifRequestContext,
): Promise<PluginMediaSourceSearchResultV1> {
    if (input.kind !== 'gif') return { kind: 'refused', code: 'klipy_kind_unsupported' };
    if (input.cursor !== undefined && !/^[1-9]\d*$/u.test(input.cursor)) return { kind: 'refused', code: 'klipy_cursor_invalid' };
    const query = input.query.trim();
    const params = new URLSearchParams({ ...(query ? { q: query } : {}), ...(input.cursor ? { page: input.cursor } : {}),
        content_filter: 'high' });
    const page = await requestGifs(appKey, query ? 'search' : 'trending', params, context);
    if (!page) return { kind: 'refused', code: 'klipy_unavailable' };
    const items = page.results.flatMap(value => {
        const item = readItem(value);
        if (!item) return [];
        const previewUrl = readDeliveryUrl(item, ['sm', 'xs']);
        return [{ itemRef: item.slug, label: item.title.trim() || item.slug, ...(previewUrl ? { previewUrl } : {}) }];
    });
    const nextCursor = page.hasNext === true && typeof page.page === 'number' && Number.isSafeInteger(page.page + 1) && page.page > 0
        ? String(page.page + 1) : undefined;
    return { kind: 'results', items, ...(nextCursor ? { nextCursor } : {}) };
}

export async function acquireKlipyGif(itemRef: string, appKey: string, context: GifRequestContext): Promise<PluginMediaSourceAcquireResultV1> {
    if (itemRef.includes(',')) return { kind: 'refused', code: 'klipy_item_unavailable' };
    const page = await requestGifs(appKey, 'items', new URLSearchParams({ slugs: itemRef }), context);
    if (!page) return { kind: 'refused', code: 'klipy_unavailable' };
    const item = page.results.map(readItem).find(candidate => candidate?.slug === itemRef);
    const url = item ? readDeliveryUrl(item, ['md', 'hd', 'sm', 'xs']) : undefined;
    return url ? { kind: 'link', url, rights: RIGHTS, credit: CREDIT } : { kind: 'refused', code: 'klipy_item_unavailable' };
}
