import type {
    NormalizedLocalServiceInventoryEntry,
    NormalizedLocalServiceInventorySnapshot,
} from './scanner';
import { buildLocalServiceEndpointUrl } from './endpoint';

export type LocalPageTitleSource = 'application_name' | 'og_title' | 'twitter_title' | 'html_title';

export type LocalPageTitleResult = Readonly<{
    title: string;
    source: LocalPageTitleSource;
}>;

export type LocalPageTitleEnricher = Readonly<{
    fetchTitle(url: string): Promise<LocalPageTitleResult | null>;
}>;

export type LocalPageTitleEnricherParams = Readonly<{
    timeoutMs: number;
    maxBodyBytes: number;
    concurrency: number;
    successTtlMs: number;
    failureTtlMs: number;
    fetch: typeof fetch;
}>;

function decodeHtmlEntity(input: string): string {
    return input
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'");
}

function normalizeTitle(input: string | undefined): string | null {
    const normalized = decodeHtmlEntity(String(input ?? '')).replace(/\s+/g, ' ').trim();
    if (!normalized) return null;
    return normalized.slice(0, 200);
}

const UTF8_DECODER = new TextDecoder();
const META_TAG_PATTERN = /<meta\b[^>]*>/gi;
const META_NAME_ATTR_PATTERN = /\bname\s*=\s*["']([^"']+)["']/i;
const META_PROPERTY_ATTR_PATTERN = /\bproperty\s*=\s*["']([^"']+)["']/i;
const META_CONTENT_ATTR_PATTERN = /\bcontent\s*=\s*["']([^"']+)["']/i;
const HTML_TITLE_PATTERN = /<title\b[^>]*>([\s\S]*?)<\/title>/i;

export function extractLocalPageTitle(html: string): LocalPageTitleResult | null {
    let ogTitle: string | null = null;
    let twitterTitle: string | null = null;
    META_TAG_PATTERN.lastIndex = 0;
    let match: RegExpExecArray | null = null;
    while ((match = META_TAG_PATTERN.exec(html))) {
        const tag = match[0] ?? '';
        const nameAttr = META_NAME_ATTR_PATTERN.exec(tag)?.[1]?.toLowerCase();
        if (nameAttr === 'application-name') {
            const normalized = normalizeTitle(META_CONTENT_ATTR_PATTERN.exec(tag)?.[1]);
            if (normalized) return { title: normalized, source: 'application_name' };
            continue;
        }
        if (ogTitle === null) {
            const propAttr = META_PROPERTY_ATTR_PATTERN.exec(tag)?.[1]?.toLowerCase();
            if (propAttr === 'og:title') {
                const normalized = normalizeTitle(META_CONTENT_ATTR_PATTERN.exec(tag)?.[1]);
                if (normalized) ogTitle = normalized;
                continue;
            }
        }
        if (twitterTitle === null && nameAttr === 'twitter:title') {
            const normalized = normalizeTitle(META_CONTENT_ATTR_PATTERN.exec(tag)?.[1]);
            if (normalized) twitterTitle = normalized;
        }
    }
    if (ogTitle) return { title: ogTitle, source: 'og_title' };
    if (twitterTitle) return { title: twitterTitle, source: 'twitter_title' };
    const htmlTitle = normalizeTitle(HTML_TITLE_PATTERN.exec(html)?.[1]);
    if (htmlTitle) return { title: htmlTitle, source: 'html_title' };
    return null;
}

function parseIpv4(host: string): readonly number[] | null {
    const parts = host.split('.');
    if (parts.length !== 4) return null;
    const out = parts.map((part) => Number(part));
    return out.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? out : null;
}

export function isLocalPageTitleHost(host: string): boolean {
    const normalized = host.toLowerCase().replace(/^\[|\]$/g, '');
    // Only the literal `localhost` is trusted by name. A `*.localhost` label can be
    // pointed at a non-loopback address by a hostile resolver (DNS rebinding), so it is
    // NOT trusted on the string alone — it must resolve to a loopback/private IP form
    // (matched by the IP branches below) to pass.
    if (normalized === 'localhost') return true;
    if (normalized === '::' || normalized === '::1') return true;
    if ((normalized.startsWith('fc') || normalized.startsWith('fd')) && normalized.includes(':')) return true;
    if (normalized.startsWith('fe80:')) return true;
    const ipv4 = parseIpv4(normalized);
    if (!ipv4) return false;
    const [a, b] = ipv4;
    return a === 0
        || a === 10
        || a === 127
        || (a === 169 && b === 254)
        || (a === 172 && typeof b === 'number' && b >= 16 && b <= 31)
        || (a === 192 && b === 168);
}

function isFetchableTitleUrl(url: URL): boolean {
    return (url.protocol === 'http:' || url.protocol === 'https:') && isLocalPageTitleHost(url.hostname);
}

function parseTitleUrl(rawUrl: string): URL | null {
    try {
        return new URL(rawUrl);
    } catch {
        return null;
    }
}

async function readResponsePrefix(response: Response, maxBodyBytes: number): Promise<string> {
    const body = response.body;
    if (!body) return '';
    const reader = body.getReader();
    const chunks: Uint8Array[] = [];
    let readBytes = 0;
    try {
        while (readBytes < maxBodyBytes) {
            const next = await reader.read();
            if (next.done) break;
            const chunk = next.value;
            const remaining = maxBodyBytes - readBytes;
            chunks.push(chunk.byteLength > remaining ? chunk.slice(0, remaining) : chunk);
            readBytes += Math.min(chunk.byteLength, remaining);
            if (chunk.byteLength > remaining) break;
        }
    } finally {
        await reader.cancel().catch(() => {});
    }
    if (chunks.length === 0) return '';
    if (chunks.length === 1) return UTF8_DECODER.decode(chunks[0]!);
    const merged = new Uint8Array(readBytes);
    let offset = 0;
    for (const chunk of chunks) {
        merged.set(chunk, offset);
        offset += chunk.byteLength;
    }
    return UTF8_DECODER.decode(merged);
}

function isHtmlResponse(response: Response): boolean {
    const contentType = response.headers.get('content-type')?.toLowerCase() ?? '';
    return !contentType || contentType.includes('text/html') || contentType.includes('application/xhtml+xml');
}

export function createLocalPageTitleEnricher(params: LocalPageTitleEnricherParams): LocalPageTitleEnricher {
    const cache = new Map<string, Readonly<{ expiresAt: number; value: LocalPageTitleResult | null }>>();
    const inFlight = new Map<string, Promise<LocalPageTitleResult | null>>();
    const active = { count: 0 };
    const waiters: Array<() => void> = [];

    const acquire = async () => {
        const limit = Math.max(1, Math.trunc(params.concurrency));
        if (active.count < limit) {
            active.count += 1;
            return;
        }
        await new Promise<void>((resolve) => waiters.push(resolve));
        active.count += 1;
    };
    const release = () => {
        active.count = Math.max(0, active.count - 1);
        waiters.shift()?.();
    };

    const fetchOnce = async (rawUrl: string, redirectsLeft: number): Promise<LocalPageTitleResult | null> => {
        const url = parseTitleUrl(rawUrl);
        if (!url) return null;
        if (!isFetchableTitleUrl(url)) return null;
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), Math.max(1, params.timeoutMs));
        try {
            const response = await params.fetch(url.toString(), {
                method: 'GET',
                redirect: 'manual',
                headers: { accept: 'text/html,application/xhtml+xml' },
                signal: controller.signal,
            });
            if (response.status >= 300 && response.status < 400) {
                if (redirectsLeft <= 0) return null;
                const location = response.headers.get('location');
                if (!location) return null;
                const nextUrl = new URL(location, url);
                if (!isFetchableTitleUrl(nextUrl)) return null;
                return await fetchOnce(nextUrl.toString(), redirectsLeft - 1);
            }
            if (!response.ok || !isHtmlResponse(response)) return null;
            return extractLocalPageTitle(await readResponsePrefix(response, Math.max(1, params.maxBodyBytes)));
        } catch {
            return null;
        } finally {
            clearTimeout(timer);
        }
    };

    return {
        async fetchTitle(url: string): Promise<LocalPageTitleResult | null> {
            const cached = cache.get(url);
            const now = Date.now();
            if (cached && cached.expiresAt > now) return cached.value;
            const pending = inFlight.get(url);
            if (pending) return await pending;
            const flight = (async () => {
                await acquire();
                try {
                    const value = await fetchOnce(url, 3);
                    cache.set(url, {
                        value,
                        expiresAt: Date.now() + (value ? params.successTtlMs : params.failureTtlMs),
                    });
                    return value;
                } finally {
                    release();
                }
            })();
            inFlight.set(url, flight);
            try {
                return await flight;
            } finally {
                if (inFlight.get(url) === flight) inFlight.delete(url);
            }
        },
    };
}

function localTitleHostForEntry(entry: NormalizedLocalServiceInventoryEntry): string | null {
    const host = entry.address.host;
    if (entry.address.kind === 'wildcard') {
        return '127.0.0.1';
    }
    if (entry.address.family === 'ipv6') {
        return `[${host.replace(/^\[|\]$/gu, '')}]`;
    }
    return host;
}

export function buildLocalPageTitleUrl(entry: NormalizedLocalServiceInventoryEntry): string | null {
    if (entry.state !== 'listening') return null;
    if (entry.classification?.kind === 'happier') return null;
    const endpointUrl = entry.endpoint ? buildLocalServiceEndpointUrl(entry.endpoint) : null;
    if (endpointUrl) return endpointUrl;
    const host = localTitleHostForEntry(entry);
    if (!host || entry.endpoint?.scheme === 'unknown') return null;
    return null;
}

export async function enrichLocalServiceInventoryPageTitles(input: Readonly<{
    snapshot: NormalizedLocalServiceInventorySnapshot;
    enricher: LocalPageTitleEnricher;
}>): Promise<NormalizedLocalServiceInventorySnapshot> {
    // Different bind-address rows can describe the same application endpoint.
    // Share its observation within this scan before any title fetch settles.
    const titlesByUrl = new Map<string, Promise<LocalPageTitleResult | null>>();
    const entries = await Promise.all(input.snapshot.entries.map(async (entry) => {
        const url = buildLocalPageTitleUrl(entry);
        if (!url) return entry;
        let pending = titlesByUrl.get(url);
        if (!pending) {
            pending = input.enricher.fetchTitle(url);
            titlesByUrl.set(url, pending);
        }
        const title = await pending;
        if (!title) return entry;
        return {
            ...entry,
            presentation: {
                ...entry.presentation,
                pageTitle: title.title,
                pageTitleSource: title.source,
                addressLabel: entry.presentation?.addressLabel ?? `${entry.address.host}:${entry.port}`,
            },
        };
    }));

    return {
        ...input.snapshot,
        entries,
    };
}
