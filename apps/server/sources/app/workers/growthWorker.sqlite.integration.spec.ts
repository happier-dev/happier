import { randomUUID } from 'node:crypto';
import type { LookupAddress } from 'node:dns';
import dns from 'node:dns/promises';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { db } from '@/storage/db';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { isVerifiedCloudGrowthJobKind, selectVerifiedCloudGrowthJob } from '@/app/growth/verifiedCloudGrowthJobs';

import * as execution from './growthWorker';

const env = {
    HAPPIER_PLANS__CONFIG: JSON.stringify({
    v: 1, graceDays: 30, supporter: null,
    plans: [{ id: 'pro', name: 'Pro', limits: {
        sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
        pinnedSessions: null, artifactStorageBytes: null, growthCrawlPagesPerMonth: 3, growthSocialJobsPerMonth: 2,
    }, prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
    teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
}) };

const account = (plan?: string) => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan } });
const signal = () => new AbortController().signal;
const usage = (ownerId: string, metric: string) => db.hostedUsageBucket.findFirst({ where: { ownerId, metric } });

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason: unknown) => void;
    const promise = new Promise<T>((accept, refuse) => { resolve = accept; reject = refuse; });
    return { promise, resolve, reject };
}

async function cloudSite(accountId: string) {
    const siteId = randomUUID();
    const store = createHostedGrowthStore(accountId);
    await expect(store.createPlacement(siteId, { kind: 'cloud' })).resolves.toMatchObject({ ok: true });
    return { store, siteId, crawlId: randomUUID() };
}

function siteNetwork(response: (path: string) => { status: number; body?: string; location?: string }) {
    // Replace the socket boundary while retaining the real DNS validation and pinned Node request options.
    return vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
        const request = Object.assign(new EventEmitter(), { end() {
            const row = response(options.path!);
            receive(Object.assign(Readable.from(row.body ? [Buffer.from(row.body)] : []), {
                statusCode: row.status, headers: row.location ? { location: row.location } : {},
            }));
        } });
        return request;
    }) as typeof http.request);
}

describe('Growth worker SQLite execution', () => {
    let harness: LightSqliteHarness;
    let worker: ReturnType<typeof execution.startGrowthWorker>;
    beforeAll(async () => {
        harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-growth-worker-', initAuth: false, initEncrypt: true });
    }, 120_000);
    beforeEach(() => {
        worker = execution.startGrowthWorker({ env });
    });
    afterEach(async () => {
        await worker?.stop();
        vi.restoreAllMocks();
    });
    afterAll(async () => { await harness?.close(); });

    it('accepts only the deployed crawl kind and rejects caller-supplied entry points', () => {
        expect(isVerifiedCloudGrowthJobKind('gsc_sync')).toBe(false);
        expect(selectVerifiedCloudGrowthJob('gsc_sync')).not.toBeNull();
        expect(selectVerifiedCloudGrowthJob('account.entry')).toBeNull();
        expect(selectVerifiedCloudGrowthJob('__proto__')).toBeNull();
        const crawl = selectVerifiedCloudGrowthJob('seo_crawl');
        expect(crawl?.input.safeParse({ kind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2 }).success).toBe(true);
        expect(crawl?.input.safeParse({
            kind: 'seo_crawl', baseUrl: 'https://example.com', maxPages: 2, entrypoint: '/tmp/plugin.js',
        }).success).toBe(false);
    });

    it('reserves the crawl ceiling before its first socket and settles the pages visited', async () => {
        const owner = await account('pro');
        const { store, siteId, crawlId } = await cloudSite(owner.id);
        const pending = deferred<Awaited<ReturnType<typeof usage>>>();
        const network = siteNetwork(path => {
            if (path === '/robots.txt') void usage(owner.id, 'growth_crawl_pages').then(pending.resolve, pending.reject);
            return path === '/' ? { status: 200, body: '<title>Hosted</title><script>window.location="/external"</script>' }
                : { status: 404 };
        });
        const job = { requesterAccountId: owner.id, siteId, crawlId, baseUrl: 'http://93.184.216.34', maxPages: 3, signal: signal() };
        const crawl = execution.runHostedGrowthSeoCrawl(job);
        expect(await Promise.race([pending.promise, crawl])).toMatchObject({ reserved: 3, settled: 0 });
        const result = await crawl;
        expect(result).toMatchObject({ ok: true, value: { pages: [{ title: 'Hosted' }] } });
        expect(await store.listSiteRows(siteId, 'crawl', { take: 1 })).toMatchObject([{
            id: crawlId, kind: 'crawl', value: { summary: { pagesTotal: 1 } },
        }]);
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 1 });
        const calls = network.mock.calls.length;
        expect(await execution.runHostedGrowthSeoCrawl(job)).toMatchObject({ ok: false, error: 'bucket_limit_exceeded' });
        expect(network).toHaveBeenCalledTimes(calls);
    });

    it('shares the Team crawl cap across members on Team-funded entitlement', async () => {
        const first = await account();
        const second = await account();
        const team = await db.team.create({ data: { name: 'Growth', paidSeats: 2 } });
        await db.teamMembership.createMany({ data: [first, second].map(({ id: accountId }) => ({
            teamId: team.id, accountId, role: 'member', status: 'active',
        })) });
        siteNetwork(path => ({ status: path === '/' ? 200 : 404 }));
        const input = { baseUrl: 'http://93.184.216.34', maxPages: 3, signal: signal() };
        const firstSite = await cloudSite(first.id);
        const secondSite = await cloudSite(second.id);
        expect(await execution.runHostedGrowthSeoCrawl({ ...input, ...firstSite, requesterAccountId: first.id }))
            .toMatchObject({ ok: true });
        expect(await usage(team.id, 'growth_crawl_pages')).toMatchObject({ ownerKind: 'team', reserved: 0, settled: 1 });
        expect(await execution.runHostedGrowthSeoCrawl({ ...input, ...secondSite, requesterAccountId: second.id }))
            .toMatchObject({ ok: false, error: 'bucket_limit_exceeded' });
    });

    it('releases the unspent crawl reservation and refuses private, loopback and rebound addresses', async () => {
        const owner = await account('pro');
        const { siteId, crawlId } = await cloudSite(owner.id);
        const dnsAll: { lookup: (host: string, options: { all: true }) => Promise<LookupAddress[]> } = dns;
        const lookup = vi.spyOn(dnsAll, 'lookup')
            .mockImplementationOnce(async () => [{ address: '93.184.216.34', family: 4 }])
            .mockImplementation(async () => [{ address: '127.0.0.1', family: 4 }]);
        const network = siteNetwork(() => ({ status: 404 }));
        for (const baseUrl of ['http://10.0.0.1', 'http://[::1]', 'http://growth.example']) {
            const result = await execution.runHostedGrowthSeoCrawl({ requesterAccountId: owner.id, siteId, crawlId, baseUrl, maxPages: 2, signal: signal() });
            expect(result).toMatchObject({ ok: false, error: 'site_address_disallowed' });
            expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 0 });
        }
        expect(lookup).toHaveBeenCalledTimes(2);
        expect(network).toHaveBeenCalledTimes(1);
        const [requestOptions] = network.mock.calls[0]! as unknown as [http.RequestOptions];
        const connected = vi.fn();
        requestOptions.lookup?.('growth.example', { all: false }, connected);
        expect(connected).toHaveBeenCalledWith(null, '93.184.216.34', 4);
        expect(lookup).toHaveBeenCalledTimes(2);
    });

    it('refuses another Account’s placement before reserving pages or reaching the site', async () => {
        const owner = await account('pro');
        const stranger = await account('pro');
        const { siteId, crawlId } = await cloudSite(owner.id);
        const network = siteNetwork(() => ({ status: 404 }));
        await expect(execution.runHostedGrowthSeoCrawl({
            requesterAccountId: stranger.id, siteId, crawlId, baseUrl: 'http://93.184.216.34', maxPages: 2, signal: signal(),
        })).resolves.toEqual({ ok: false, error: 'placement_conflict' });
        expect(await usage(stranger.id, 'growth_crawl_pages')).toBeNull();
        expect(network).not.toHaveBeenCalled();
    });

    it('aborts in-flight crawl IO and releases the reservation before shutdown completes', async () => {
        const owner = await account('pro');
        const { store, siteId, crawlId } = await cloudSite(owner.id);
        const entered = deferred<AbortSignal>();
        vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions) => {
            const request = Object.assign(new EventEmitter(), { end() {
                const requestSignal = options.signal!;
                requestSignal.addEventListener('abort', () => request.emit('error', requestSignal.reason), { once: true });
                entered.resolve(requestSignal);
            } });
            return request;
        }) as typeof http.request);
        const job = { requesterAccountId: owner.id, siteId, crawlId, baseUrl: 'http://93.184.216.34', maxPages: 3, signal: signal() };
        const crawl = execution.runHostedGrowthSeoCrawl(job);
        const requestSignal = await Promise.race([entered.promise, crawl]);
        expect(requestSignal).toBeInstanceOf(AbortSignal);
        await worker.stop();
        expect(requestSignal).toMatchObject({ aborted: true });
        await expect(crawl).resolves.toEqual({ ok: false, error: 'growth_job_cancelled' });
        expect(await usage(owner.id, 'growth_crawl_pages')).toMatchObject({ reserved: 0, settled: 0 });
        expect(await store.listSiteRows(siteId, 'crawl', { take: 1 })).toEqual([]);
        await expect(execution.runHostedGrowthSeoCrawl(job)).resolves.toEqual({ ok: false, error: 'growth_worker_unavailable' });
    });

    it('dispatches hosted social_publish jobs through runHostedGrowthJob and settles growth_social_jobs usage', async () => {
        const owner = await account('pro');
        const identity = { id: 'pub-1', handle: 'pub', displayName: 'Pub', profileUrl: 'https://social.example/pub' };
        const result = await execution.runHostedGrowthJob({
            kind: 'social_publish',
            requesterAccountId: owner.id,
            provider: 'x',
            grant: JSON.stringify({ identity, token: 'test-token' }),
            parts: [{ text: 'Hello from hosted growth worker' }],
            signal: signal(),
            occurrenceSignal: signal(),
            admittedMedia: new Map(),
            http: {
                async request(request) {
                    return {
                        status: 201,
                        finalUrl: request.url,
                        headers: { 'content-type': 'application/json' },
                        body: new TextEncoder().encode(JSON.stringify({ data: { id: 'tweet-1' } })),
                    };
                },
            },
        });
        expect(result).toMatchObject({ ok: true, value: { status: 'published' } });
        expect(await usage(owner.id, 'growth_social_jobs')).toMatchObject({ reserved: 0, settled: 1 });
    });
});
