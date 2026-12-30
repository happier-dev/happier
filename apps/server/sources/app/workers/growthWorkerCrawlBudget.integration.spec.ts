import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';

import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { runAutomationNow } from '@/app/automations/automationCrudService';
import { claimNextCloudAutomationRun, readNextCloudAutomationRunDeadline, startCloudAutomationRun } from '@/app/automations/automationCloudClaimService';
import { recordCloudSeoCrawlPageProgress, reserveCloudGrowthOccurrenceUsage } from '@/app/automations/automationCloudGrowthUsage';
import { cancelAutomationRun } from '@/app/automations/automationRunService';
import { toAutomationRunV3DetailApiDto } from '@/app/automations/automationApiProjection';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { formatUtcUsagePeriod, reserveHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { getPlanQuotaSnapshot } from '@/app/plans/planQuotaSnapshot';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createDeferred } from '@/testkit/createDeferred';

import { startGrowthWorker } from './growthWorker';
import * as homeWorkerWake from './homeWorkerWake';

const env = {
    HAPPIER_SERVER_IDENTITY_ID: `srv_${'a'.repeat(32)}`,
    HAPPIER_PUBLIC_SERVER_URL: 'https://worker.example',
    HAPPIER_GROWTH_WORKER_CONCURRENCY: '2',
    HAPPIER_PLANS__CONFIG: JSON.stringify({
        v: 1, graceDays: 30, supporter: null,
        plans: [{ id: 'pro', name: 'Pro', limits: {
            sessionRetentionDays: null, subagentRetentionDays: null, toolOutputRetentionDays: null,
            pinnedSessions: null, artifactStorageBytes: null, growthCrawlPagesPerMonth: 5_000,
        },
            prices: [{ interval: 'month', amountMinor: 1900, currency: 'usd' }] }],
        teams: { freeSeats: 0, limitsFromPlanId: 'pro', seatPrices: [{ interval: 'month', amountMinor: 2400, currency: 'usd' }] },
    }),
};

let harness: Awaited<ReturnType<typeof createDatabaseIntegrationHarness>>;
let worker: ReturnType<typeof startGrowthWorker> | undefined;
let observeSql: ((query: string) => void) | undefined;

beforeAll(async () => {
    harness = await createDatabaseIntegrationHarness({ tempDirPrefix: 'happier-crawl-budget-', initEncrypt: true, env,
        onPostgresStatement: ({ query }) => observeSql?.(query) });
}, 120_000);
afterEach(async () => {
    await worker?.stop();
    worker = undefined;
    vi.restoreAllMocks();
});
afterAll(async () => { await harness?.close(); });

const account = () => db.account.create({ data: { publicKey: randomUUID(), encryptionMode: 'plain', plan: 'pro' } });
const bucketKey = (ownerId: string) => ({
    ownerKind: 'account' as const, ownerId, period: formatUtcUsagePeriod(new Date()), metric: 'growth_crawl_pages' as const,
});
const usage = (ownerId: string) => db.hostedUsageBucket.findUnique({
    where: { ownerKind_ownerId_period_metric: bucketKey(ownerId) },
});

async function createSite(accountId: string, host: string) {
    const siteId = randomUUID();
    const store = createHostedGrowthStore(accountId);
    expect(await store.createPlacement(siteId, { kind: 'cloud' })).toMatchObject({ ok: true });
    const automation = await db.automation.create({ data: {
        accountId, name: 'Cloud SEO crawl', templateCiphertext: 'opaque-seo-definition', templateVersion: 1,
        cloudSiteId: siteId, cloudJobKind: 'seo_crawl', cloudGrowthTarget: {
            siteId, jobKind: 'seo_crawl', baseUrl: `http://${host}`, noSitemapPageLimit: 500,
        },
    } });
    return { async start() {
        const run = await runAutomationNow({ accountId, automationId: automation.id });
        if (!run) throw new Error('Expected the Cloud SEO Run to be admitted');
        return run.id;
    }, history: () => store.listSiteRows(siteId, 'crawl', { take: 1 }) };
}

async function waitForRun(id: string) {
    return vi.waitFor(async () => {
        const run = await db.automationRun.findUniqueOrThrow({ where: { id } });
        expect(run.finishedAt).not.toBeNull();
        return run;
    }, { timeout: 30_000 });
}

function vendor(sites: Map<string, number>, beforeRequest?: (host: string, path: string) => Promise<void>) {
    const visits = new Map<string, string[]>();
    const pathsByHost = new Map(Array.from(sites, ([host, total]) => [
        host, ['/', ...Array.from({ length: total - 1 }, (_, index) => `/page-${index}`)],
    ]));
    const socket = vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
        const host = options.hostname!;
        const path = options.path!;
        const paths = pathsByHost.get(host) ?? [];
        const request = Object.assign(new EventEmitter(), { async end() {
            await beforeRequest?.(host, path);
            if (options.signal?.aborted) return;
            const page = paths.includes(path);
            if (page) visits.set(host, [...(visits.get(host) ?? []), path]);
            const body = page ? '<title>Crawl page</title>' : path === '/sitemap.xml'
                ? `<urlset>${paths.map(item => `<url><loc>http://${host}${item}</loc></url>`).join('')}</urlset>` : '';
            receive(Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
                statusCode: body ? 200 : 404, headers: {},
            }));
        } });
        options.signal?.addEventListener('abort', () => request.emit('error', options.signal?.reason), { once: true });
        return request;
    }) as unknown as typeof http.request);
    return { socket, visits };
}

const firstHost = '93.184.216.34';
const secondHost = '93.184.216.35';

it.each(['overlapping', 'simultaneous'] as const)('completes two %s default crawls and settles all 40 pages', async mode => {
    const owner = await account();
    const [first, second] = await Promise.all([createSite(owner.id, firstHost), createSite(owner.id, secondHost)]);
    const firstHomepage = createDeferred<void>();
    const releaseHomepage = createDeferred<void>();
    const { visits } = vendor(new Map([[firstHost, 20], [secondHost, 20]]), async (host, path) => {
        if (mode === 'overlapping' && host === firstHost && path === '/') {
            firstHomepage.resolve();
            await releaseHomepage.promise;
        }
    });
    try {
        worker = startGrowthWorker({ env });
        let firstId: string;
        let secondId: string;
        if (mode === 'simultaneous') {
            [firstId, secondId] = await Promise.all([first.start(), second.start()]);
        } else {
            firstId = await first.start();
            await firstHomepage.promise;
            secondId = await second.start();
            const run = await waitForRun(secondId);
            expect(run.state, run.errorCode ?? '').toBe('succeeded');
            releaseHomepage.resolve();
        }
        for (const id of [firstId, secondId]) {
            const run = await waitForRun(id);
            expect(run.state, run.errorCode ?? '').toBe('succeeded');
        }
        expect(new Set(visits.get(firstHost)).size).toBe(20);
        expect(new Set(visits.get(secondHost)).size).toBe(20);
        expect(await usage(owner.id)).toMatchObject({ reserved: 0, settled: 40 });
    } finally {
        releaseHomepage.resolve();
    }
}, 45_000);

it.each([{ total: 20, visited: 20 }, { total: 300, visited: 100 }])(
    'visits $visited of $total pages with 100 left in the month', async ({ total, visited }) => {
        const owner = await account();
        await db.hostedUsageBucket.create({ data: { ...bucketKey(owner.id), reserved: 0, settled: 4_900 } });
        const site = await createSite(owner.id, firstHost);
        const { socket, visits } = vendor(new Map([[firstHost, total]]));
        worker = startGrowthWorker({ env });
        const run = await waitForRun(await site.start());
        expect(run.state, run.errorCode ?? '').toBe('succeeded');
        expect(visits.get(firstHost)).toHaveLength(visited);
        expect(await site.history()).toMatchObject([{ value: { summary: { pagesTotal: visited, truncated: total > visited } } }]);
        expect(await usage(owner.id)).toMatchObject({ reserved: 0, settled: 4_900 + visited });
        if (total > visited) {
            const requests = socket.mock.calls.length;
            expect(await waitForRun(await site.start())).toMatchObject({ state: 'failed', errorCode: 'bucket_limit_exceeded' });
            expect(socket).toHaveBeenCalledTimes(requests);
        }
    }, 45_000,
);


function delayRunWake() {
    const subscribe = homeWorkerWake.subscribeHomeWorkerWake;
    let runId: string | undefined;
    let deliver: (() => void) | undefined;
    // Simulate delay on the inter-worker wake transport while retaining real claim and Stop transactions.
    vi.spyOn(homeWorkerWake, 'subscribeHomeWorkerWake').mockImplementation((topic, wake, redisEnabled) =>
        subscribe(topic, hint => {
            if (hint !== undefined && hint === runId) deliver = () => wake(hint);
            else wake(hint);
        }, redisEnabled));
    return {
        hold: (id: string) => { runId = id; },
        release: () => { const send = deliver; deliver = undefined; send?.(); },
    };
}

function pauseOnFirstSitemap(sites: Map<string, number>) {
    const entered = createDeferred<void>();
    const release = createDeferred<void>();
    const { visits } = vendor(sites, async (host, path) => {
        if (host !== firstHost || path !== '/sitemap.xml') return;
        entered.resolve();
        await release.promise;
    });
    return { entered, release, visits };
}

const progress = (runId: string) => db.automationRunEvent.findFirst({
    where: { runId, type: 'seo_crawl_progress' },
    select: { payload: true },
});

it('keeps pages observed by a stopped crawl within the monthly allowance shared with another crawl', async () => {
    const owner = await account();
    await db.hostedUsageBucket.create({ data: { ...bucketKey(owner.id), reserved: 0, settled: 4_998 } });
    const [first, second] = await Promise.all([createSite(owner.id, firstHost), createSite(owner.id, secondHost)]);
    const stoppedWake = delayRunWake();
    const { entered, release, visits } = pauseOnFirstSitemap(new Map([[firstHost, 1], [secondHost, 2]]));
    try {
        worker = startGrowthWorker({ env });
        const firstId = await first.start();
        await entered.promise;
        stoppedWake.hold(firstId);
        expect(await cancelAutomationRun({ accountId: owner.id, runId: firstId })).toMatchObject({ state: 'cancelled' });
        await waitForRun(await second.start());
        stoppedWake.release();
        release.resolve();
        await vi.waitFor(async () => expect(await progress(firstId)).toMatchObject({ payload: { pagesVisited: 1 } }));
        if (!visits.has(secondHost)) {
            expect(await waitForRun(await second.start())).toMatchObject({ state: 'succeeded' });
        }
        const visited = (visits.get(firstHost)?.length ?? 0) + (visits.get(secondHost)?.length ?? 0);
        const bucket = await usage(owner.id);
        expect(bucket).toMatchObject({ reserved: 0, settled: 4_998 + visited });
        expect(bucket?.settled).toBe(5_000);
        expect(await getPlanQuotaSnapshot({ accountId: owner.id, env })).toMatchObject({
            meters: expect.arrayContaining([expect.objectContaining({ metric: 'growth_crawl_pages', used: 5_000, remaining: 0 })]),
        });
    } finally {
        stoppedWake.release();
        release.resolve();
    }
}, 45_000);

it('settles observed pages when final progress meets Stop before the wake arrives', async () => {
    const [owner, nextOwner] = await Promise.all([account(), account()]);
    const [first, second] = await Promise.all([createSite(owner.id, firstHost), createSite(nextOwner.id, secondHost)]);
    const stoppedWake = delayRunWake();
    const { entered, release } = pauseOnFirstSitemap(new Map([[firstHost, 1], [secondHost, 1]]));
    try {
        worker = startGrowthWorker({ env: { ...env, HAPPIER_GROWTH_WORKER_CONCURRENCY: '1' } });
        const firstId = await first.start();
        await entered.promise;
        stoppedWake.hold(firstId);
        expect(await cancelAutomationRun({ accountId: owner.id, runId: firstId })).toMatchObject({ state: 'cancelled' });
        release.resolve();
        // The next run occupies the single worker slot only after the stopped attempt has exited.
        expect(await waitForRun(await second.start())).toMatchObject({ state: 'succeeded' });
        expect(await waitForRun(firstId)).toMatchObject({ state: 'cancelled' });
        expect(await first.history()).toEqual([]);
        expect(await progress(firstId)).toMatchObject({ payload: { pagesVisited: 1 } });
        expect(await usage(owner.id)).toMatchObject({ reserved: 0, settled: 1 });
    } finally {
        stoppedWake.release();
        release.resolve();
    }
}, 45_000);

it('releases the unobserved part of a stopped crawl at the original attempt deadline', async () => {
    const owner = await account();
    const site = await createSite(owner.id, firstHost);
    const runId = await site.start();
    const workerId = 'interrupted-crawl-worker';
    const claim = await claimNextCloudAutomationRun({ workerId });
    if (!claim || claim.runId !== runId) throw new Error('Expected the Cloud SEO claim');
    const attempt = { runId, accountId: owner.id, workerId, attempt: claim.attempt };
    expect(await startCloudAutomationRun(attempt)).toBe(true);
    expect(await reserveCloudGrowthOccurrenceUsage(attempt, env)).toMatchObject({ ok: true });
    expect(await recordCloudSeoCrawlPageProgress(attempt, 1, new AbortController().signal)).toBe(true);
    const { leaseExpiresAt } = await db.automationRun.findUniqueOrThrow({ where: { id: runId } });
    if (!leaseExpiresAt) throw new Error('Expected the existing attempt deadline');

    const stopped = await cancelAutomationRun({ accountId: owner.id, runId });
    if (!stopped) throw new Error('Expected Stop to close the Cloud SEO Run');
    expect(toAutomationRunV3DetailApiDto(stopped, 'plain')).toMatchObject({ state: 'cancelled', leaseExpiresAt: null });
    expect(await readNextCloudAutomationRunDeadline()).toEqual(leaseExpiresAt);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
        vi.setSystemTime(leaseExpiresAt);
        expect(await claimNextCloudAutomationRun({ workerId: 'replacement-worker' })).toBeNull();
        expect(await readNextCloudAutomationRunDeadline()).toBeNull();
        expect(await waitForRun(runId)).toMatchObject({ state: 'cancelled' });
        expect(await progress(runId)).toMatchObject({ payload: { pagesVisited: 1 } });
        expect(await usage(owner.id)).toMatchObject({ reserved: 0, settled: 1 });
    } finally {
        vi.useRealTimers();
    }
}, 45_000);

it.runIf(process.env.HAPPIER_DB_PROVIDER === 'postgres')('recomputes a smaller batch after a concurrent PostgreSQL update', async () => {
    const owner = await account();
    const key = bucketKey(owner.id);
    await db.hostedUsageBucket.create({ data: { ...key, reserved: 0, settled: 90 } });
    const firstReserved = createDeferred<void>();
    const secondSeed = createDeferred<void>();
    const releaseFirst = createDeferred<void>();
    const input = { ...key, delta: 1, upTo: 6, limit: 100 };
    const first = db.$transaction(async tx => {
        const result = await reserveHostedUsageBucketInTx(tx, input);
        firstReserved.resolve();
        await releaseFirst.promise;
        return result;
    }, { isolationLevel: 'ReadCommitted', timeout: 15_000 });
    try {
        await Promise.race([firstReserved.promise, first]);
        observeSql = query => {
            if (/INSERT\s+INTO\s+"HostedUsageBucket"/.test(query)) secondSeed.resolve();
        };
        const second = db.$transaction(tx => reserveHostedUsageBucketInTx(tx, input), {
            isolationLevel: 'ReadCommitted', timeout: 15_000,
        });
        await Promise.race([secondSeed.promise, second, first]);
        releaseFirst.resolve();
        expect(await first).toMatchObject({ ok: true, reservedUnits: 6 });
        expect(await second).toMatchObject({ ok: true, reservedUnits: 4 });
        expect(await usage(owner.id)).toMatchObject({ reserved: 10, settled: 90 });
    } finally {
        observeSql = undefined;
        releaseFirst.resolve();
        await first;
    }
}, 20_000);
