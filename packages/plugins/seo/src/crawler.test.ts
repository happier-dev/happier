import timers from 'node:timers/promises';
import { afterEach, expect, it, vi } from 'vitest';
import type { HttpService } from '@happier-dev/plugin-sdk/http';
import { crawlSite } from './crawler.js';
import type { Site } from './sites.js';

const site = {
    id: 'site', displayName: 'Example', baseUrl: 'http://93.184.216.34', serverId: 'server', homeMachineId: 'machine',
    environmentId: null, gscProperty: null, gscConnectedAccountId: null, noSitemapPageLimit: 10, createdAt: 0, updatedAt: 0,
} satisfies Site;
const reply = (url: string, status = 200, headers: Record<string, string> = {}) =>
    ({ status, finalUrl: url, headers, body: new Uint8Array() });

afterEach(() => vi.restoreAllMocks());

function useSimulatedClock() {
    let elapsed = 0;
    vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    vi.spyOn(timers, 'setTimeout').mockImplementation(async (delay, value) => {
        elapsed += delay ?? 0;
        return value;
    });
}

it('paces each host independently across a robots redirect and the crawl', async () => {
    useSimulatedClock();
    const calls: Array<[string, number]> = [];
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        calls.push([url, performance.now()]);
        return url === site.baseUrl + '/robots.txt'
            ? reply(url, 302, { location: 'http://8.8.8.8/robots.txt' }) : reply(url);
    });
    await expect(crawlSite(site, { request }, new AbortController().signal)).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls.slice(0, 4)).toEqual([
        [site.baseUrl + '/robots.txt', 0], ['http://8.8.8.8/robots.txt', 0],
        [site.baseUrl + '/', 150], [site.baseUrl + '/sitemap.xml', 300],
    ]);
});

it('uses the crawler-specific delay between requests after loading robots.txt', async () => {
    useSimulatedClock();
    const calls: Array<[string, number]> = [];
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        const { pathname } = new URL(url);
        calls.push([pathname, performance.now()]);
        const robots = 'User-agent: *\nCrawl-delay: 4\nUser-agent: HappierSEO\nCrawl-delay: 2';
        return pathname === '/robots.txt' ? { ...reply(url), body: Buffer.from(robots) }
            : reply(url, pathname === '/' ? 200 : 404);
    });
    await expect(crawlSite(site, { request }, new AbortController().signal)).resolves.toMatchObject({ state: 'succeeded' });
    expect(calls).toEqual([['/robots.txt', 0], ['/', 2000], ['/sitemap.xml', 4000], ['/llms.txt', 6000]]);
});

it.each([200, 429])('honors and caps Retry-After with at most two retries (last status %s)', async (lastStatus) => {
    useSimulatedClock();
    const attempts: number[] = [];
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        if (!url.endsWith('robots.txt')) return reply(url, 404);
        attempts.push(performance.now());
        if (attempts.length === 1) return reply(url, 429, { 'retry-after': '1' });
        if (attempts.length === 2) return reply(url, 429, { 'retry-after': '86400' });
        return reply(url, lastStatus);
    });
    const crawl = crawlSite(site, { request }, new AbortController().signal, undefined, { minHostDelayMs: 0 });
    await expect(crawl).resolves.toMatchObject({ state: lastStatus === 200 ? 'succeeded' : 'failed' });
    expect(attempts).toEqual([0, 1000, 6000]);
});

it('cancels the backoff without retrying', async () => {
    const controller = new AbortController();
    const request = vi.fn<HttpService['request']>(async ({ url }) => reply(url, 429, { 'retry-after': '2' }));
    const backoff = Symbol('backoff');
    const started = Promise.withResolvers<typeof backoff>();
    const sleep = timers.setTimeout;
    vi.spyOn(timers, 'setTimeout').mockImplementation((delay, value, options) => {
        started.resolve(backoff);
        return sleep(delay, value, options);
    });
    const crawl = crawlSite(site, { request }, controller.signal, undefined, { minHostDelayMs: 0 });
    await expect(Promise.race([crawl, started.promise])).resolves.toBe(backoff);
    controller.abort();
    await expect(crawl).rejects.toMatchObject({ name: 'AbortError' });
    expect(request).toHaveBeenCalledTimes(1);
});

it.each([429, 503])('honors an HTTP-date Retry-After from status %s', async (status) => {
    useSimulatedClock();
    const now = Date.UTC(2026, 11, 9);
    vi.spyOn(Date, 'now').mockImplementation(() => now + performance.now());
    const attempts: number[] = [];
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        if (!url.endsWith('robots.txt')) return reply(url, 404);
        attempts.push(performance.now());
        return attempts.length === 1
            ? reply(url, status, { 'retry-after': new Date(now + 2_000).toUTCString() })
            : reply(url);
    });
    await expect(crawlSite(site, { request }, new AbortController().signal, undefined, { minHostDelayMs: 0 }))
        .resolves.toMatchObject({ state: 'succeeded' });
    expect(attempts).toEqual([0, 2_000]);
});

it('reserves the page allowance for content pages while reading discovery documents', async () => {
    const sitemap = new TextEncoder().encode('<urlset><url><loc>/one</loc></url><url><loc>/two</loc></url></urlset>');
    const request = vi.fn<HttpService['request']>(async ({ url }) => url.endsWith('/sitemap.xml')
        ? { ...reply(url), body: sitemap } : reply(url, url.endsWith('.txt') ? 404 : 200));
    const result = await crawlSite(site, { request }, new AbortController().signal, undefined, { minHostDelayMs: 0, maxPages: 1 });
    expect(result.pages.map(page => page.url)).toEqual([site.baseUrl + '/']);
    expect(result.truncated).toBe(true);
    expect(request).toHaveBeenCalledTimes(4);
});

it('resolves each host once for a whole crawl', async () => {
    const home = `<html><body>${[1, 2, 3].map(page => `<a href="/${page}">${page}</a>`).join('')}</body></html>`;
    const request = vi.fn<HttpService['request']>(async ({ url }) => url === 'https://example.com/'
        ? { ...reply(url), body: new TextEncoder().encode(home) } : reply(url, url.endsWith('.txt') ? 404 : 200));
    const lookup = vi.fn(async () => [{ address: '93.184.216.34', family: 4 }]);
    const result = await crawlSite({ ...site, baseUrl: 'https://example.com/' }, { request },
        new AbortController().signal, undefined, { lookup, minHostDelayMs: 0 });
    expect(result.pages).toHaveLength(4);
    expect(lookup).toHaveBeenCalledOnce();
});

it('reports a partial crawl when the homepage redirect reaches the page allowance', async () => {
    const destination = 'https://www.example.com/';
    const request = vi.fn<HttpService['request']>(async ({ url }) => url === 'https://example.com/'
        ? reply(url, 301, { location: destination }) : reply(url, url.endsWith('.txt') ? 404 : 200));
    const result = await crawlSite({ ...site, baseUrl: 'https://example.com/' }, { request },
        new AbortController().signal, undefined, {
            lookup: async () => [{ address: '93.184.216.34', family: 4 }], minHostDelayMs: 0, maxPages: 1,
        });
    expect(result).toMatchObject({ state: 'succeeded', truncated: true, pages: [
        { url: 'https://example.com/', statusCode: 301 },
    ] });
    expect(result.pages).toHaveLength(1);
    expect(request.mock.calls.map(([input]) => input.url)).not.toContain(destination);
});

it.each([false, true])('uses the discovery limit for a redirected homepage (sitemap: %s)', async sitemap => {
    const root = site.baseUrl + '/';
    const destination = root + 'landing';
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        if (url === root) return reply(url, 301, { location: destination });
        if (url.endsWith('/sitemap.xml') && sitemap) {
            return { ...reply(url), body: Buffer.from(`<urlset><url><loc>${destination}</loc></url></urlset>`) };
        }
        return reply(url, url === destination ? 200 : 404);
    });
    const result = await crawlSite({ ...site, sitemapPageLimit: 2, noSitemapPageLimit: 1 }, { request },
        new AbortController().signal, undefined, { minHostDelayMs: 0, maxPages: 2 });
    expect(result.pages.map(page => page.url)).toEqual(sitemap ? [root, destination] : [root]);
    if (!sitemap) expect(result.truncated).toBe(true);
});

it('follows navigation and redirects alongside sitemap entries without marking them as sitemap members', async () => {
    const bodyForPath = new Map([
        ['/sitemap.xml', '<urlset><url><loc>/listed</loc></url></urlset>'],
        ['/', '<html><a href="/home-link">Home link</a></html>'],
        ['/landing', '<html><a href="/deep">Deep link</a></html>'],
    ]);
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        const { pathname } = new URL(url);
        if (pathname === '/listed') return reply(url, 301, { location: '/landing' });
        const body = bodyForPath.get(pathname);
        return body ? { ...reply(url), body: Buffer.from(body) } : reply(url, pathname.endsWith('.txt') ? 404 : 200);
    });

    const result = await crawlSite(site, { request }, new AbortController().signal, undefined, { minHostDelayMs: 0 });
    expect(result.pages.map(page => [new URL(page.url).pathname, page.inSitemap]).sort()).toEqual([
        ['/', false], ['/deep', false], ['/home-link', false], ['/landing', false], ['/listed', true],
    ]);
});

it('settles an unanswered homepage request when its deadline expires', async () => {
    const deadline = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValue(deadline.signal);
    const request = vi.fn<HttpService['request']>(async ({ url }, options) => {
        if (url.endsWith('robots.txt')) return reply(url, 404);
        const abort = new DOMException('Timed out', 'TimeoutError');
        deadline.abort(abort);
        options?.signal?.throwIfAborted();
        return reply(url);
    });
    const result = await crawlSite(site, { request }, new AbortController().signal, undefined, { minHostDelayMs: 0 });
    expect(result).toMatchObject({ state: 'failed', failureCode: 'request_timeout' });
});

it.each(['example.com', 'www.example.com'])('continues discovery at a www/apex homepage redirect from %s', async (hostname) => {
    const baseUrl = `https://${hostname}/`;
    const destination = hostname.startsWith('www.') ? 'https://example.com/' : 'https://www.example.com/';
    const request = vi.fn<HttpService['request']>(async ({ url }) => {
        if (url === baseUrl) return reply(url, 301, { location: destination });
        if (url === destination) return { ...reply(url), body: Buffer.from('<html><a href="/news">News</a></html>') };
        return reply(url, url.endsWith('/news') ? 200 : 404);
    });
    const result = await crawlSite({ ...site, baseUrl }, { request }, new AbortController().signal, undefined, {
        lookup: async () => [{ address: '93.184.216.34', family: 4 }], minHostDelayMs: 0,
    });
    expect(result).toMatchObject({ state: 'succeeded', pages: [
        { url: baseUrl, statusCode: 301 }, { url: destination, statusCode: 200 }, { url: destination + 'news', statusCode: 200 },
    ] });
    expect(request.mock.calls.map(([input]) => input.url)).toContain(destination + 'robots.txt');
});
