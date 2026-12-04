import dns from 'node:dns/promises';
import { BlockList, isIP } from 'node:net';
import { load } from 'cheerio';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { PluginError } from '@happier-dev/plugin-sdk';
import { parsePage } from './html.js';
import { CRAWLER_AGENT, parseRobots } from './robots.js';
import { httpUrl, type Site } from './sites.js';

type PageMetadata = Omit<ReturnType<typeof parsePage>, 'links'>;
const emptyPage: PageMetadata = { title: null, metaDescription: null, canonicalUrl: null, h1: null, robotsMeta: null,
    ogTitle: null, ogDescription: null, ogImage: null, schemaTypes: [], jsonLd: 'absent' };
export type Page = PageMetadata & {
    url: string; statusCode: number | null; fetchError: string | null; redirectUrl: string | null;
    inSitemap: boolean; canonicalStatus: number | null; ttfbMs: number | null; fetchedAt: number;
};

type DocumentStatus = 'present' | 'absent' | 'inconclusive';
const decoder = new TextDecoder();
const validPage = (status: number | null) => status !== null && status >= 200 && status < 300;
const isRedirect = (status: number) => [301, 302, 303, 307, 308].includes(status);
const htmlBody = (body: string) => /^\s*<(?:!doctype\s+html|html\b|head\b|body\b|title\b|script\b|meta\b|div\b|h1\b)/i.test(body);
export const noindex = (value: string | null) => !!value?.toLowerCase().split(/[\s,]+/).some(token => token === 'noindex' || token === 'none');

const MAX_SITEMAP_DEPTH = 3;
const MAX_SITEMAP_FILES = 50;
const MAX_SITEMAP_PAGES = 5_000;

const blockedV4 = new BlockList();
for (const [network, bits] of [
    ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
    ['172.16.0.0', 12], ['192.168.0.0', 16], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blockedV4.addSubnet(network, bits, 'ipv4');
// BlockList also matches IPv4 against mapped IPv6 rules. Keep the two families separate.
const blockedV6 = new BlockList();
for (const [network, bits] of [
    ['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['::ffff:0:0', 96], ['64:ff9b::', 96],
] as const) blockedV6.addSubnet(network, bits, 'ipv6');

async function checkPublicAddress(url: URL) {
    const hostname = url.hostname.replace(/^\[|\]$|\.$/g, '');
    const family = isIP(hostname);
    const blocked = (address: string, version: number) => version === 4 ? blockedV4.check(address, 'ipv4')
        : version === 6 ? blockedV6.check(address, 'ipv6') : true;
    const deny = () => new PluginError({ code: 'site_address_disallowed', message: 'SEO can only crawl public site addresses.' });
    if (family) {
        if (blocked(hostname, family)) throw deny();
        return;
    }
    if (hostname === 'localhost' || hostname.endsWith('.localhost') || hostname.endsWith('.local') || hostname.endsWith('.internal')) throw deny();
    // The HTTP service resolves independently when it opens a connection.
    const addresses = await dns.lookup(hostname, { all: true });
    if (addresses.length === 0 || addresses.some(({ address, family }) => blocked(address, family))) throw deny();
}

export async function crawlSite(site: Site, http: HttpService, signal: AbortSignal, onPage?: (current: number) => void) {
    const base = new URL(site.baseUrl);
    const statuses = new Map<string, number | null>();
    async function request(url: string, responseBody: 'buffer' | 'discard' = 'buffer') {
        signal.throwIfAborted();
        try {
            await checkPublicAddress(new URL(url));
            signal.throwIfAborted();
            const response = await http.request({
                url, method: 'GET', redirect: 'manual', headers: { 'User-Agent': CRAWLER_AGENT }, responseBody,
            }, { signal });
            statuses.set(url, response.status);
            return { status: response.status, headers: new Headers(response.headers), body: decoder.decode(response.body) };
        } catch (error) {
            signal.throwIfAborted();
            if (error instanceof PluginError && error.code !== 'outcome_unknown') throw error;
            statuses.set(url, null);
            return null;
        }
    }
    async function status(url: string) {
        return statuses.has(url) ? statuses.get(url) ?? null : (await request(url, 'discard'))?.status ?? null;
    }
    async function readDocument(url: URL, format: 'text' | 'xml', mayFetch: (url: URL) => boolean,
        options: { redirects?: number; takeRequest?: () => boolean } = {}) {
        const seen = new Set<string>();
        while (mayFetch(url) && !seen.has(url.href)) {
            if (options.takeRequest?.() === false) break;
            seen.add(url.href);
            const response = await request(url.href);
            if (!response || response.status === 429 || response.status >= 500) break;
            if (isRedirect(response.status)) {
                const target = httpUrl(response.headers.get('location') ?? '', url.href);
                if (!target || (options.redirects !== undefined && seen.size > options.redirects)) break;
                url = target;
                continue;
            }
            if (response.status >= 400 && response.status < 500) {
                if (response.headers.get('cf-mitigated') === 'challenge' || htmlBody(response.body) && response.status === 403) break;
                return { status: 'absent' as const, body: '', url };
            }
            if (!validPage(response.status) || response.headers.get('cf-mitigated') === 'challenge' || htmlBody(response.body)
                || (format === 'text' && /text\/html/i.test(response.headers.get('content-type') ?? ''))) break;
            return { status: 'present' as const, body: response.body, url };
        }
        return { status: 'inconclusive' as const, body: '', url };
    }

    // RFC 9309 §2.3.1.2 requires following at least five robots redirects.
    const robotDocument = await readDocument(new URL('/robots.txt', base), 'text', () => true, { redirects: 5 });
    const robots = parseRobots(robotDocument.body);
    const mayFetch = (url: URL) => url.origin === base.origin && robots.allows(CRAWLER_AGENT, url);
    const robotsResult = { status: robotDocument.status as DocumentStatus, bots: robotDocument.status === 'inconclusive' ? [] : robots.matrix(base) };
    const llms = { status: 'absent' as DocumentStatus, brokenLinks: [] as string[] };
    const pages = new Map<string, Page>();
    const links = new Map<string, string[]>();

    async function visit(url: string, inSitemap: boolean) {
        const existing = pages.get(url);
        if (existing) { existing.inSitemap ||= inSitemap; return existing; }
        const response = await request(url);
        const statusCode = response?.status ?? null;
        const contentType = response?.headers.get('content-type');
        const parsed = response && validPage(statusCode) && (!contentType || /html/i.test(contentType))
            ? parsePage(response.body, url) : { ...emptyPage, links: [] };
        const { links: outgoing, ...metadata } = parsed;
        const redirect = response && isRedirect(response.status) ? response.headers.get('location') : null;
        const header = response?.headers.get('x-robots-tag');
        // Keep generic headers and directives for this crawler. Other crawlers' scoped directives do not apply.
        const headerRobots = header?.split(',').map(part => part.trim()).filter(part => !part.includes(':')
            || part.slice(0, part.indexOf(':')).toLowerCase() === CRAWLER_AGENT.toLowerCase())
            .map(part => part.replace(/^[^:]+:\s*/, '')).join(', ');
        const robotsMeta = [metadata.robotsMeta, headerRobots].filter(Boolean).join(', ') || null;
        const page = { ...metadata, url, statusCode, robotsMeta,
            fetchError: !response ? 'site_unreachable' : [429, 503].includes(response.status) ? 'inconclusive' : null,
            redirectUrl: redirect ? httpUrl(redirect, url)?.href ?? null : null, inSitemap,
            canonicalStatus: null, ttfbMs: null, fetchedAt: Date.now() };
        pages.set(url, page);
        links.set(url, page.redirectUrl ? [...outgoing, page.redirectUrl] : outgoing);
        onPage?.(pages.size);
        return page;
    }
    if (robotDocument.status === 'inconclusive' || !mayFetch(base)) {
        return { state: 'failed' as const, failureCode: robotDocument.status === 'inconclusive' ? 'inconclusive' : 'robots_disallowed',
            pages: [], discovery: null, sitemapStatus: 'inconclusive' as const, truncated: false, robots: robotsResult, llms };
    }
    const home = await visit(base.href, false);
    if (home.fetchError || (home.statusCode ?? 0) >= 500) {
        return { state: 'failed' as const, failureCode: home.fetchError ?? 'site_unreachable',
            pages: [home], discovery: null, sitemapStatus: 'inconclusive' as const, truncated: false, robots: robotsResult, llms };
    }

    let truncated = false;
    let sitemapStatus: DocumentStatus = 'absent';
    const sitemapUrls = new Map<string, number>();
    const sitemapPages = new Set<string>();
    const sitemapPageLimit = Math.min(MAX_SITEMAP_PAGES, site.sitemapPageLimit ?? MAX_SITEMAP_PAGES);
    let sitemapFiles = 0;
    const takeSitemapRequest = () => {
        if (sitemapFiles === MAX_SITEMAP_FILES) {
            truncated = true;
            return false;
        }
        sitemapFiles++;
        return true;
    };
    function queueSitemap(url: URL, depth: number) {
        if (url.origin !== base.origin || sitemapUrls.has(url.href)) return;
        if (!robots.allows(CRAWLER_AGENT, url)) {
            sitemapStatus = 'inconclusive';
            return;
        }
        if (depth > MAX_SITEMAP_DEPTH || sitemapUrls.size === MAX_SITEMAP_FILES) {
            truncated = true;
            return;
        }
        sitemapUrls.set(url.href, depth);
    }
    for (const address of robots.sitemaps.length ? robots.sitemaps : ['/sitemap.xml']) {
        const url = httpUrl(address, base.href);
        if (url) queueSitemap(url, 0);
    }
    sitemapDiscovery: for (const [address, depth] of sitemapUrls) {
        const document = await readDocument(new URL(address), 'xml', mayFetch, { takeRequest: takeSitemapRequest });
        if (document.status !== 'present') {
            if (document.status === 'inconclusive') sitemapStatus = 'inconclusive';
            continue;
        }
        const xml = load(document.body, { xml: true });
        if (xml('sitemapindex').length) {
            for (const entry of xml('sitemapindex > sitemap > loc')) {
                const nested = httpUrl(xml(entry).text().trim(), document.url.href);
                if (nested) queueSitemap(nested, depth + 1);
            }
        } else if (xml('urlset').length) {
            if (sitemapStatus !== 'inconclusive') sitemapStatus = 'present';
            for (const entry of xml('urlset > url > loc')) {
                const target = httpUrl(xml(entry).text().trim(), document.url.href);
                if (!target || !mayFetch(target) || sitemapPages.has(target.href)) continue;
                if (sitemapPages.size === sitemapPageLimit) {
                    truncated = true;
                    break sitemapDiscovery;
                }
                sitemapPages.add(target.href);
            }
        } else sitemapStatus = 'inconclusive';
    }

    const llmsDocument = await readDocument(new URL('/llms.txt', base), 'text', mayFetch);
    llms.status = llmsDocument.status;
    const llmsLinks = new Set<string>();
    if (llmsDocument.status === 'present') {
        for (const [, address] of llmsDocument.body.matchAll(/!?\[[^\]\n]+\]\(<?([^\s)>]+)>?(?:\s+["'][^"'\n]*["'])?\)/g)) {
            const target = httpUrl(address, llmsDocument.url.href);
            if (target && mayFetch(target)) llmsLinks.add(target.href);
        }
    }
    const useSitemap = sitemapStatus === 'present' || sitemapPages.size > 0;
    if (useSitemap) {
        for (const url of sitemapPages) await visit(url, true);
    } else {
        const queue = new Set([base.href]);
        for (const url of queue) {
            if (pages.size >= site.noSitemapPageLimit && !pages.has(url)) { truncated = true; break; }
            await visit(url, false);
            for (const outgoing of links.get(url) ?? []) if (mayFetch(new URL(outgoing))) queue.add(outgoing);
        }
    }
    for (const url of llmsLinks) {
        const code = await status(url);
        if (code !== null && code >= 400 && ![429, 503].includes(code)) llms.brokenLinks.push(url);
    }
    for (const page of pages.values()) {
        const canonical = page.canonicalUrl && httpUrl(page.canonicalUrl);
        if (canonical && mayFetch(canonical)) {
            page.canonicalStatus = await status(canonical.href);
        }
    }
    return { state: 'succeeded' as const, failureCode: null, pages: [...pages.values()],
        discovery: useSitemap ? 'sitemap' as const : 'links' as const,
        sitemapStatus, truncated, robots: robotsResult, llms };
}
