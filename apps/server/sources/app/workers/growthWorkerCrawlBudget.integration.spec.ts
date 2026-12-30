import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import http from 'node:http';
import { Readable } from 'node:stream';

import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';

import { runAutomationNow } from '@/app/automations/automationCrudService';
import { createHostedGrowthStore } from '@/app/growth/growthStore';
import { formatUtcUsagePeriod, reserveHostedUsageBucketInTx } from '@/app/plans/hostedUsageBucket';
import { db } from '@/storage/db';
import { createDatabaseIntegrationHarness } from '@/testkit/databaseIntegrationHarness';
import { createDeferred } from '@/testkit/createDeferred';

import { startGrowthWorker } from './growthWorker';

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

function vendor(sites: Map<string, number>, beforePage?: (host: string) => Promise<void>) {
    const visits = new Map<string, string[]>();
    const pathsByHost = new Map(Array.from(sites, ([host, total]) => [
        host, ['/', ...Array.from({ length: total - 1 }, (_, index) => `/page-${index}`)],
    ]));
    const socket = vi.spyOn(http, 'request').mockImplementation(((options: http.RequestOptions, receive: (result: unknown) => void) => {
        const host = options.hostname!;
        const path = options.path!;
        const paths = pathsByHost.get(host) ?? [];
        return Object.assign(new EventEmitter(), { async end() {
            if (path === '/') await beforePage?.(host);
            const page = paths.includes(path);
            if (page) visits.set(host, [...(visits.get(host) ?? []), path]);
            const body = page ? '<title>Crawl page</title>' : path === '/sitemap.xml'
                ? `<urlset>${paths.map(item => `<url><loc>http://${host}${item}</loc></url>`).join('')}</urlset>` : '';
            receive(Object.assign(Readable.from(body ? [Buffer.from(body)] : []), {
                statusCode: body ? 200 : 404, headers: {},
            }));
        } });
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
    const { visits } = vendor(new Map([[firstHost, 20], [secondHost, 20]]), async host => {
        if (mode === 'overlapping' && host === firstHost) {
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
