import timers from 'node:timers/promises';
import { aborted, promisify } from 'node:util';
import { gunzip } from 'node:zlib';
import { load } from 'cheerio';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { PluginError } from '@happier-dev/plugin-sdk';
import { parsePage } from './html.js';
import { CRAWLER_AGENT, parseRobots } from './robots.js';
import { httpUrl, type Site } from './sites.js';
import { isCrawlRedirect, MAX_PAGE_BYTES, publicCrawlConnection, requestPinnedPage, createCrawlLookup, type CrawlLookup } from './crawlTransport.js';

type ParsedPage = ReturnType<typeof parsePage>;
type PageAnalysis = Omit<ParsedPage['analysis'], 'edges'> & Partial<Pick<ParsedPage['analysis'], 'edges'>> & { edgesTruncated?: true };
type PageMetadata = Omit<ParsedPage, 'links' | 'analysis'> & { analysis?: PageAnalysis };
const emptyPage: PageMetadata = { title: null, metaDescription: null, canonicalUrl: null, h1: null, robotsMeta: null,
    ogTitle: null, ogDescription: null, ogImage: null, schemaTypes: [], jsonLd: 'absent' };
export type Page = PageMetadata & {
    url: string; statusCode: number | null; fetchError: string | null; redirectUrl: string | null;
    inSitemap: boolean; canonicalStatus: number | null; ttfbMs: number | null; fetchedAt: number;
    analysis?: PageAnalysis & { hreflangTruncated?: true };
};

type DocumentStatus = 'present' | 'absent' | 'inconclusive';
const decoder = new TextDecoder();
const gunzipSitemap = promisify(gunzip);
const validPage = (status: number | null) => status !== null && status >= 200 && status < 300;
const htmlBody = (body: string) => /^\s*<(?:!doctype\s+html|html\b|head\b|body\b|title\b|script\b|meta\b|div\b|h1\b)/i.test(body);
export { noindex } from './robots.js';

const MAX_SITEMAP_DEPTH = 3;
const MAX_SITEMAP_FILES = 50;
export const MAX_SITEMAP_PAGES = 5_000;
const ROBOTS_REDIRECTS = 5;
// Bound each attempt, including DNS and a stalled response body.
const REQUEST_TIMEOUT_MS = 30_000;

export type CrawlPageBudget = Readonly<{
    reservedPages: number;
    reserveMorePages: (upTo: number) => Promise<number>;
}>;

type CrawlOptions = Readonly<{ lookup?: CrawlLookup; minHostDelayMs?: number; maxPages?: number; pageBudget?: CrawlPageBudget;
    /** The person's own computer may read the address they saved, also a private one. Links and redirects elsewhere stay public. */
    allowPrivateSite?: boolean }>;
const MAX_RATE_LIMIT_RETRIES = 2;
const MAX_RETRY_AFTER_MS = 5_000;
export const MAX_CRAWL_CONCURRENCY = 6;

function retryDelay(headers: Headers, attempt: number): number {
    const value = headers.get('retry-after')?.trim() ?? '';
    const delay = /^\d+$/.test(value) ? Number(value) * 1_000 : Date.parse(value) - Date.now();
    return Number.isNaN(delay) ? 250 * 2 ** attempt : Math.min(Math.max(0, delay), MAX_RETRY_AFTER_MS);
}

export async function crawlSite(
    site: Pick<Site, 'baseUrl' | 'sitemapPageLimit' | 'noSitemapPageLimit'>,
    http: Pick<HttpService, 'request'> | undefined, signal: AbortSignal,
    onPage?: (current: number) => void | Promise<void>, options: CrawlOptions = {},
) {
    let base = new URL(site.baseUrl);
    const privateHost = options.allowPrivateSite ? base.host : null;
    const lookupHost = createCrawlLookup(options.lookup);
    const statuses = new Map<string, number | null>();
    const lastScheduledAt = new Map<string, number>();
    const hostDelayMs = new Map<string, number>();
    const minHostDelayMs = options.minHostDelayMs ?? 150;
    // Discovery documents and robots redirects do not spend the content-page allowance.
    const pageAllowance = options.maxPages ?? Math.max(MAX_SITEMAP_PAGES, site.noSitemapPageLimit);
    let reservedPages = options.pageBudget?.reservedPages ?? pageAllowance;
    let requests = 0;
    let truncated = false;
    function hasRequest() {
        if (requests < reservedPages + MAX_SITEMAP_FILES + ROBOTS_REDIRECTS + 2) return true;
        truncated = true;
        return false;
    }
    async function extendPageBudget(claimed: number, pageLimit: number) {
        const budget = options.pageBudget!;
        reservedPages = await budget.reserveMorePages(Math.min(MAX_CRAWL_CONCURRENCY, pageLimit - claimed));
        if (claimed < reservedPages) return true;
        truncated = true;
        return false;
    }

    async function request(url: string, format?: 'text' | 'xml') {
        const target = new URL(url);
        let deadline: AbortSignal | undefined;
        try {
            const input = {
                url, method: 'GET', redirect: 'manual', headers: { 'User-Agent': CRAWLER_AGENT }, responseBody: 'buffer',
            } as const;
            for (let attempt = 0;; attempt++) {
                signal.throwIfAborted();
                if (!hasRequest()) return { error: 'request_limit_reached' } as const;
                requests++;
                const now = performance.now();
                const last = lastScheduledAt.get(target.hostname);
                const spacing = hostDelayMs.get(target.hostname) ?? minHostDelayMs;
                const scheduledAt = last === undefined ? now : Math.max(now, last + spacing);
                lastScheduledAt.set(target.hostname, scheduledAt);
                // A Node timer accepts at most a signed 32-bit millisecond delay.
                for (let delay = scheduledAt - now; delay > 0; delay = scheduledAt - performance.now()) {
                    await timers.setTimeout(Math.min(Math.ceil(delay), 2 ** 31 - 1), undefined, { signal });
                }
                signal.throwIfAborted();
                deadline = AbortSignal.timeout(REQUEST_TIMEOUT_MS);
                const requestSignal = AbortSignal.any([signal, deadline]);
                const lookup = publicCrawlConnection(target, lookupHost, target.host === privateHost);
                const connection = await Promise.race([lookup, aborted(requestSignal, lookup).then(() => { throw requestSignal.reason; })]);
                requestSignal.throwIfAborted();
                const response = http ? { ...await http.request(input, { signal: requestSignal }), ttfbMs: null }
                    : await requestPinnedPage(target, connection, input, requestSignal);
                const headers = new Headers(response.headers);
                if ((response.status === 429 || response.status === 503 && headers.has('retry-after'))
                    && attempt < MAX_RATE_LIMIT_RETRIES) {
                    await timers.setTimeout(retryDelay(headers, attempt), undefined, { signal });
                    continue;
                }
                let body = response.body;
                if (format === 'xml' && validPage(response.status) && body[0] === 0x1f && body[1] === 0x8b) {
                    body = await gunzipSitemap(body, { maxOutputLength: MAX_PAGE_BYTES });
                    signal.throwIfAborted();
                }
                statuses.set(url, response.status);
                return { status: response.status, headers, body: decoder.decode(body), ttfbMs: response.ttfbMs };
            }
        } catch (error) {
            signal.throwIfAborted();
            if (error instanceof PluginError && error.code !== 'outcome_unknown') throw error;
            statuses.set(url, null);
            return { error: deadline?.aborted ? 'request_timeout' : 'site_unreachable' } as const;
        }
    }
    async function readDocument(url: URL, format: 'text' | 'xml', mayFetch: (url: URL) => boolean,
        options: { redirects?: number; takeRequest?: () => boolean } = {}) {
        const seen = new Set<string>();
        while (mayFetch(url) && !seen.has(url.href)) {
            if (options.takeRequest?.() === false) break;
            seen.add(url.href);
            const response = await request(url.href, format);
            if ('error' in response || response.status === 429 || response.status >= 500) break;
            if (isCrawlRedirect(response.status)) {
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
    const readRobots = () => readDocument(new URL('/robots.txt', base), 'text', () => true, { redirects: ROBOTS_REDIRECTS });
    const applyRobots = (body: string) => {
        const rules = parseRobots(body);
        hostDelayMs.set(base.hostname, Math.max(minHostDelayMs, rules.crawlDelayMs(CRAWLER_AGENT)));
        return rules;
    };
    let robotDocument = await readRobots();
    let robots = applyRobots(robotDocument.body);
    const mayFetch = (url: URL) => url.origin === base.origin && robots.allows(CRAWLER_AGENT, url);
    const robotsResult = () => ({ status: robotDocument.status, bots: robotDocument.status === 'inconclusive' ? [] : robots.matrix(base) });
    const llms = { experimental: true as const, status: 'absent' as DocumentStatus, brokenLinks: [] as string[] };
    const pages = new Map<string, Page>();
    const links = new Map<string, string[]>();

    async function visit(url: string, inSitemap: boolean) {
        const existing = pages.get(url);
        if (existing) { existing.inSitemap ||= inSitemap; return existing; }
        const response = await request(url);
        const statusCode = response.status ?? null;
        const contentType = response.headers?.get('content-type');
        const parsed = !('error' in response) && validPage(statusCode) && (!contentType || /html/i.test(contentType))
            ? parsePage(response.body, url) : { ...emptyPage, links: [] };
        const { links: outgoing, ...metadata } = parsed;
        const redirect = !('error' in response) && isCrawlRedirect(response.status) ? response.headers.get('location') : null;
        const header = response.headers?.get('x-robots-tag');
        // Keep generic headers and directives for this crawler. Other crawlers' scoped directives do not apply.
        const headerRobots = header?.split(',').map(part => part.trim()).filter(part => !part.includes(':')
            || part.slice(0, part.indexOf(':')).toLowerCase() === CRAWLER_AGENT.toLowerCase())
            .map(part => part.replace(/^[^:]+:\s*/, '')).join(', ');
        const robotsMeta = [metadata.robotsMeta, headerRobots].filter(Boolean).join(', ') || null;
        const page: Page = { ...metadata, url, statusCode, robotsMeta,
            fetchError: response.error ?? ([429, 503].includes(statusCode ?? 0) ? 'inconclusive' : null),
            redirectUrl: redirect ? httpUrl(redirect, url)?.href ?? null : null, inSitemap,
            canonicalStatus: null, ttfbMs: response.ttfbMs ?? null, fetchedAt: Date.now() };
        pages.set(url, page);
        const origin = new URL(url).origin;
        links.set(url, [...new Set(outgoing.filter(target => new URL(target).origin === origin))]);
        await onPage?.(pages.size);
        return page;
    }
    const failed = (failureCode: string) => ({ state: 'failed' as const, failureCode,
        pages: [...pages.values()], discovery: null, sitemapStatus: 'inconclusive' as const, truncated, robots: robotsResult(), llms, links });
    async function discoverSitemap() {
        let sitemapStatus: DocumentStatus | 'limited' = 'absent';
        const stopAtLimit = () => {
            truncated = true;
            if (sitemapStatus !== 'inconclusive') sitemapStatus = 'limited';
        };
        const sitemapUrls = new Map<string, number>();
        const sitemapPages = new Set<string>();
        const sitemapPageLimit = Math.min(MAX_SITEMAP_PAGES, site.sitemapPageLimit ?? MAX_SITEMAP_PAGES);
        let sitemapFiles = 0;
        let sitemapRequestsExhausted = false;
        const takeSitemapRequest = () => {
            if (sitemapFiles === MAX_SITEMAP_FILES) {
                sitemapRequestsExhausted = true;
                stopAtLimit();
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
                stopAtLimit();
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
            if (sitemapRequestsExhausted) break;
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
                if (sitemapStatus === 'absent') sitemapStatus = 'present';
                for (const entry of xml('urlset > url > loc')) {
                    const target = httpUrl(xml(entry).text().trim(), document.url.href);
                    if (!target || target.origin !== base.origin || sitemapPages.has(target.href)) continue;
                    if (!mayFetch(target)) { truncated = true; continue; }
                    if (sitemapPages.size === sitemapPageLimit) {
                        stopAtLimit();
                        break sitemapDiscovery;
                    }
                    sitemapPages.add(target.href);
                }
            } else sitemapStatus = 'inconclusive';
        }
        return { status: sitemapStatus, pages: sitemapPages };
    }

    type Sitemap = Awaited<ReturnType<typeof discoverSitemap>>;
    const usesSitemap = (sitemap: Sitemap) => sitemap.status === 'present' || sitemap.pages.size > 0;
    const maxPages = options.maxPages ?? Infinity;
    const sitemapLimit = Math.min(maxPages, site.sitemapPageLimit ?? Infinity);
    const fallbackLimit = Math.min(maxPages, site.noSitemapPageLimit);
    const pageLimitFor = (sitemap: Sitemap) => usesSitemap(sitemap) ? sitemapLimit : fallbackLimit;
    let sitemap: Sitemap | undefined;
    for (;;) {
        if (robotDocument.status === 'inconclusive') return failed('inconclusive');
        if (!mayFetch(base)) return failed('robots_disallowed');
        if (options.pageBudget && pages.size >= reservedPages
            && !await extendPageBudget(pages.size, sitemap ? pageLimitFor(sitemap) : maxPages)) break;
        if (!hasRequest()) return failed('request_limit_reached');
        const home = await visit(base.href, false);
        if (home.fetchError || (home.statusCode ?? 0) >= 500) return failed(home.fetchError ?? 'site_unreachable');
        if (home.statusCode === null || !isCrawlRedirect(home.statusCode)) break;
        if (!home.redirectUrl) return failed('homepage_redirect_unresolved');
        const next = new URL(home.redirectUrl);
        const sameSite = next.hostname.replace(/^www\./, '') === base.hostname.replace(/^www\./, '')
            && next.port === base.port && (next.protocol === base.protocol || next.protocol === 'https:');
        if (!sameSite || pages.has(next.href)) return failed('homepage_redirect_unresolved');
        if (pages.size >= maxPages) {
            truncated = true;
            break;
        }
        const changedOrigin = next.origin !== base.origin;
        base = next;
        if (changedOrigin) {
            robotDocument = await readRobots();
            robots = applyRobots(robotDocument.body);
            sitemap = undefined;
        }
        // Redirect responses are content pages too. When the discovery mode can change
        // whether the next page fits, resolve it before following the redirect.
        if (pages.size >= Math.min(sitemapLimit, fallbackLimit)
            && robotDocument.status !== 'inconclusive' && mayFetch(base)) {
            sitemap ??= await discoverSitemap();
            if (pages.size >= pageLimitFor(sitemap)) {
                truncated = true;
                break;
            }
        }
    }

    sitemap ??= await discoverSitemap();
    const { status: sitemapStatus, pages: sitemapPages } = sitemap;

    const llmsDocument = await readDocument(new URL('/llms.txt', base), 'text', mayFetch);
    llms.status = llmsDocument.status;
    const llmsLinks = new Set<string>();
    if (llmsDocument.status === 'present') {
        for (const [, address] of llmsDocument.body.matchAll(/!?\[[^\]\n]+\]\(<?([^\s)>]+)>?(?:\s+["'][^"'\n]*["'])?\)/g)) {
            const target = httpUrl(address, llmsDocument.url.href);
            if (target && mayFetch(target)) llmsLinks.add(target.href);
        }
    }
    const useSitemap = usesSitemap(sitemap);
    const queued = new Set([...sitemapPages, base.href]);
    const queue = [...queued];
    const claimed = new Set<string>(pages.keys());
    const pageLimit = pageLimitFor(sitemap);
    let cursor = 0;
    let stopped = false;
    const inFlight = new Set<Promise<void>>();
    let firstError: unknown = undefined;
    let hasError = false;

    const enqueue = (candidate: string) => {
        if (!queued.has(candidate) && mayFetch(new URL(candidate))) {
            queued.add(candidate);
            queue.push(candidate);
        }
    };

    const discoverFrom = (page: Page) => {
        for (const outgoing of links.get(page.url) ?? []) enqueue(outgoing);
        if (page.redirectUrl) enqueue(page.redirectUrl);
    };

    const launchNext = async () => {
        while (!stopped && !hasError && inFlight.size < MAX_CRAWL_CONCURRENCY && cursor < queue.length) {
            const url = queue[cursor]!;
            const existing = pages.get(url);
            if (existing) {
                cursor++;
                existing.inSitemap ||= sitemapPages.has(url);
                discoverFrom(existing);
                continue;
            }
            if (claimed.has(url)) {
                cursor++;
                continue;
            }
            if (claimed.size >= pageLimit) {
                truncated = true;
                stopped = true;
                break;
            }
            if (options.pageBudget && claimed.size >= reservedPages) {
                if (inFlight.size > 0) break;
                if (!await extendPageBudget(claimed.size, pageLimit)) {
                    stopped = true;
                    break;
                }
            }
            if (!hasRequest()) {
                stopped = true;
                break;
            }
            cursor++;
            claimed.add(url);
            const task = visit(url, sitemapPages.has(url)).then(discoverFrom).catch(error => {
                if (!hasError) {
                    hasError = true;
                    firstError = error;
                }
            }).finally(() => {
                inFlight.delete(task);
            });
            inFlight.add(task);
        }
    };

    await launchNext();
    while (inFlight.size > 0 && !hasError) {
        await Promise.race(inFlight);
        if (!hasError) await launchNext();
    }
    if (inFlight.size > 0) await Promise.allSettled(inFlight);
    if (hasError) throw firstError;
    for (const url of llmsLinks) {
        const code = statuses.get(url) ?? null;
        if (code !== null && code >= 400 && ![429, 503].includes(code)) llms.brokenLinks.push(url);
    }
    for (const page of pages.values()) {
        const canonical = page.canonicalUrl && httpUrl(page.canonicalUrl);
        if (canonical && mayFetch(canonical)) {
            page.canonicalStatus = statuses.get(canonical.href) ?? null;
        }
    }
    return { state: 'succeeded' as const, failureCode: null, pages: [...pages.values()],
        discovery: useSitemap ? 'sitemap' as const : 'links' as const,
        sitemapStatus, truncated, robots: robotsResult(), llms, links };
}
