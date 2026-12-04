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
