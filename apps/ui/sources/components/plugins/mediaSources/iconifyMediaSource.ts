import { encodeBase64 } from '@happier-dev/protocol/crypto/base64';
import type { PluginMediaSourceAcquireResultV1, PluginMediaSourceSearchResultV1 } from '@happier-dev/protocol/plugins/contributions/media-source';
import { readIconifyJsonV1, type RegistryHttpResultV1 } from '@happier-dev/protocol/registries';

import { createUiRegistryHttpV1 } from '@/registries/registryHttpV1';

import { ICONIFY_COLLECTIONS } from './iconifyCollections';

export const ICONIFY_SOURCE_ID = 'happier.iconify';
export const ICONIFY_STARTER_SOURCE_ID = 'happier.iconify-starter';
const publicEndpoint = 'https://api.iconify.design';
const searchWindow = 64; // Iconify's default result window.
const searchLimit = 999; // Iconify's documented maximum.
const collections = ICONIFY_COLLECTIONS.map(({ id, title, rights }) => ({ id, title, rights }));
const byId = new Map(ICONIFY_COLLECTIONS.map(collection => [String(collection.id), collection]));
const prefixes = collections.map(collection => collection.id).join(',');
const svgMime = 'image/svg+xml';
const wireName = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u;
const encoder = new TextEncoder();
const encodedSvg = (svg: string) => encodeBase64(encoder.encode(svg));
const src = (svg: string) => `data:${svgMime};base64,${encodedSvg(svg)}`;

type Search = { query: string; collection?: string; cursor?: string };
type Item = Extract<PluginMediaSourceSearchResultV1, { kind: 'results' }>['items'][number];

function identity(itemRef: string) {
    const [prefix, name, extra] = itemRef.split(':');
    const collection = prefix === undefined ? undefined : byId.get(prefix);
    if (!collection || !name || extra !== undefined || !wireName.test(name)) return null;
    return { collection, name };
}

function iconResult(itemRef: string): Item[] {
    const parsed = identity(itemRef);
    return parsed ? [{ itemRef, collection: parsed.collection.id, label: parsed.name.replaceAll('-', ' '), credit: parsed.collection.credit }] : [];
}

function iconBytes(itemRef: string, svg: string | undefined): PluginMediaSourceAcquireResultV1 {
    const parsed = identity(itemRef);
    if (!parsed || !svg) return { kind: 'refused', code: 'iconify_icon_unavailable' };
    const { credit, rights } = parsed.collection;
    return { kind: 'bytes', mediaType: svgMime, contentBase64: encodedSvg(svg), rights, credit };
}

function endpoint(configured = publicEndpoint): URL | null {
    if (!URL.canParse(configured)) return null;
    const url = new URL(configured);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return null;
    if (!url.pathname.endsWith('/')) url.pathname += '/';
    return url;
}

function readRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : {};
}

function names(value: unknown): string[] {
    return Array.isArray(value) ? value.filter((name): name is string => typeof name === 'string') : [];
}

function refusal(result: Exclude<RegistryHttpResultV1<unknown>, { ok: true }>) {
    return { kind: 'refused', code: result.status.state === 'rate_limited' ? 'iconify_rate_limited' : 'iconify_provider_unavailable' } as const;
}

export function createIconifyMediaSource(configuredEndpoint?: string) {
    const base = endpoint(configuredEndpoint);
    if (!base) return null;
    return {
        source: { sourceId: ICONIFY_SOURCE_ID, kind: 'icon', name: 'Iconify', delivery: 'copied' } as const,
        async search({ query, collection: chosen, cursor }: Search, signal?: AbortSignal): Promise<PluginMediaSourceSearchResultV1> {
            if (chosen && !byId.has(chosen)) return { kind: 'refused', code: 'iconify_collection_unavailable' };
            const text = query.trim();
            // Nothing chosen and no word yet: the first set opens, so there is something to pick from.
            const collection = chosen ?? (text ? undefined : collections[0]!.id);
            const http = createUiRegistryHttpV1((input, init) => globalThis.fetch(input, init), signal);
            const offset = cursor && /^[0-9]+$/u.test(cursor) && Number.isSafeInteger(Number(cursor)) ? Number(cursor) : 0;
            const url = new URL(text ? 'search' : 'collection', base);
            if (text) {
                url.searchParams.set('query', text);
                url.searchParams.set('prefixes', collection ?? prefixes);
                if (offset > 0) url.searchParams.set('start', String(offset));
                // Ask for one extra result: an endpoint can cap its reported limit before the documented maximum.
                url.searchParams.set('limit', String(Math.min(offset + searchWindow + 1, searchLimit)));
            } else if (collection) {
                url.searchParams.set('prefix', collection);
            }
            try {
                const result = await http.getJson(url.href);
                if (!result.ok) return refusal(result);
                const record = readRecord(result.value);
                const catalog = text ? names(record.icons) : [...new Set([
                    ...names(record.uncategorized), ...Object.values(readRecord(record.categories)).flatMap(names),
                ])].map(name => `${collection}:${name}`);
                // The collection API returns a whole set of names, while search returns the upstream result window.
                // Use the Iconify search service's default window size for collection pages too.
                const page = text ? catalog.slice(0, searchWindow) : catalog.slice(offset, offset + searchWindow);
                const items = page.flatMap(iconResult).filter(item => !collection || item.collection === collection);
                const grouped = new Map<string, Item[]>();
                for (const item of items) {
                    const prefix = item.collection!;
                    const group = grouped.get(prefix);
                    if (group) group.push(item);
                    else grouped.set(prefix, [item]);
                }
                const previews = await Promise.all([...grouped].map(async ([prefix, group]) => {
                    const batch = new URL(`${prefix}.json`, base);
                    batch.searchParams.set('icons', group.map(item => identity(item.itemRef)!.name).join(','));
                    const response = await http.getJson(batch.href);
                    return [prefix, response.ok ? readIconifyJsonV1(response.value) : null] as const;
                }));
                const previewByPrefix = new Map(previews);
                const next = offset + page.length;
                const hasMore = text ? catalog.length > page.length : next < catalog.length;
                const listed = text ? collections : collections.map(entry => entry.id === collection ? { ...entry, itemCount: catalog.length } : entry);
                return { kind: 'results', collections: listed, items: items.map(item => {
                    const parsed = identity(item.itemRef)!;
                    const set = previewByPrefix.get(parsed.collection.id);
                    const preview = set?.prefix === parsed.collection.id ? set.readSvg(parsed.name) : null;
                    return preview ? { ...item, previewUrl: src(preview) } : item;
                }), ...(page.length > 0 && hasMore ? { nextCursor: String(next) } : {}) };
            } catch {
                signal?.throwIfAborted();
                return { kind: 'refused', code: 'iconify_provider_unavailable' };
            }
        },
        async acquire(itemRef: string, signal?: AbortSignal): Promise<PluginMediaSourceAcquireResultV1> {
            const parsed = identity(itemRef);
            if (!parsed) return { kind: 'refused', code: 'iconify_icon_unavailable' };
            const http = createUiRegistryHttpV1((input, init) => globalThis.fetch(input, init), signal);
            try {
                const result = await http.getText(new URL(`${parsed.collection.id}/${parsed.name}.svg`, base).href);
                return result.ok ? iconBytes(itemRef, result.value) : refusal(result);
            } catch {
                signal?.throwIfAborted();
                return { kind: 'refused', code: 'iconify_provider_unavailable' };
            }
        },
    };
}

async function readStarter(): Promise<Record<string, Record<string, string>>> {
    return (await import('./iconifyStarter.json')).default;
}

export const iconifyStarterSource = {
    source: { sourceId: ICONIFY_STARTER_SOURCE_ID, kind: 'icon', name: 'Iconify Starter', delivery: 'copied', offline: true } as const,
    async search({ query, collection }: Search): Promise<PluginMediaSourceSearchResultV1> {
        const starter = await readStarter();
        const search = query.trim().toLowerCase().replace(/\s+/gu, '-');
        const items = Object.entries(starter).flatMap(([prefix, set]) => collection && prefix !== collection ? []
            : Object.entries(set).flatMap(([name, svg]) => name.includes(search)
                ? iconResult(`${prefix}:${name}`).map(item => ({ ...item, previewUrl: src(svg) })) : []));
        return {
            kind: 'results', items,
            collections: collections.flatMap(entry => Object.hasOwn(starter, entry.id)
                ? [{ ...entry, itemCount: Object.keys(starter[entry.id]!).length }] : []),
        };
    },
    async acquire(itemRef: string): Promise<PluginMediaSourceAcquireResultV1> {
        const parsed = identity(itemRef);
        if (!parsed) return { kind: 'refused', code: 'iconify_icon_unavailable' };
        return iconBytes(itemRef, (await readStarter())[parsed.collection.id]?.[parsed.name]);
    },
};
