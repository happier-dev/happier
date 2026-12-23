/**
 * Capacity of hosted Analytics: reads and ingest at the same time, through the store the product uses,
 * on the ClickHouse image and configuration it ships. Starts its own container and removes it.
 *
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *     scripts/benchmarks/analytics-store/benchmark.ts [--events=1000000,10000000] [--rounds=12] [--memory=2g] [--cpus=2]
 *
 * It loads as fast as it can, then reads while 100 events a second arrive. 10 million events take about
 * 1.5 GB of disk and half an hour.
 */
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { parseArgs } from 'node:util';

import { createClickHouseAnalyticsStore, readAnalyticsFunnel, readAnalyticsOverview } from '../../../packages/plugins/telemetry/src/analytics.js';
import { CLICKHOUSE_ANALYTICS_CONFIG_PATH, CLICKHOUSE_ANALYTICS_IMAGE, CLICKHOUSE_ANALYTICS_LOW_RAM_CONFIG } from '../../../packages/plugins/telemetry/src/analytics/clickhouseTemplate.js';

const { values: args } = parseArgs({ options: {
    events: { type: 'string', default: '1000000,10000000' }, rounds: { type: 'string', default: '12' },
    memory: { type: 'string', default: '2g' }, cpus: { type: 'string', default: '2' },
} });
const milestones = args.events.split(',').map(Number);
const total = milestones.at(-1)!;
const rounds = Number(args.rounds);
const day = 86_400_000;
const hour = 3_600_000;
const end = Date.now() - hour;
const start = end - 88 * day;
const partitions = Array.from({ length: 16 }, (_, index) => `hosted:source:benchmark:environment-${index}`);
const primary = partitions[0]!;
const paths = Array.from({ length: 200 }, (_, index) => index ? `/p/${index}` : '/');

let seed = 20261223;
function random() {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
}
const pick = <T>(values: readonly T[]) => values[Math.floor(random() ** 2 * values.length)]!;
const eventId = () => Array.from({ length: 8 }, () => Math.floor(random() * 2 ** 32).toString(16).padStart(8, '0')).join('');
const percentile = (values: readonly number[], share: number) => values.length
    ? Math.round([...values].sort((a, b) => a - b)[Math.ceil(share * values.length) - 1]!) : null;
const report = (row: object) => console.log(JSON.stringify(row));
const errorCode = (error: unknown) => (error as { clickhouseCode?: string }).clickhouseCode ?? String(error);

type Event = Parameters<ReturnType<typeof createClickHouseAnalyticsStore>['ingest']>[1][number];

async function measure(url: string) {
    // The ingest and read processes of a Home each own a store.
    const writer = createClickHouseAnalyticsStore({ url, retentionDays: 90, ingestTimeoutMs: 30_000 });
    const store = createClickHouseAnalyticsStore({ url, retentionDays: 90 });
    const queues = new Map(partitions.map(partition => [partition, [] as Event[]]));
    const partitionOf = new Map([...queues].map(([partition, queue]) => [queue, partition]));
    let made = 0;
    let stored = 0;
    let insertMs: number[] = [];
    let refusedInserts = 0;
    const now = () => Math.floor(start + made / total * (end - start));

    // Traffic arrives in time order. Half of it belongs to one Environment. A visit may convert.
    function addVisit() {
        const partition = random() < 0.5 ? primary : partitions[1 + Math.floor(random() * 15)]!;
        const at = now();
        const visitor = {
            actorId: `actor-${Math.floor(random() ** 1.5 * total * 0.03)}`, serviceName: pick(['website', 'docs', 'app']),
            serviceVersion: `v${1 + Math.floor(made / total * 6)}`, referrer: pick([undefined, 'https://search.example/', 'https://news.example/item']),
            utm_source: pick([undefined, 'newsletter', 'ads']), device: pick(['desktop', 'mobile', 'tablet']),
            browser: pick(['Chrome', 'Safari', 'Firefox', 'Edge']), os: pick(['Windows', 'iOS', 'macOS', 'Android']),
        };
        const names = Array.from({ length: 1 + Math.floor(random() ** 2 * 8) }, () => '$pageview');
        for (const [name, rate] of [['signup_started', 0.35], ['signup_completed', 0.5], ['checkout_started', 0.4], ['purchase', 0.6]] as const) {
            if (random() >= rate) break;
            names.push(name);
        }
        if (random() < 0.5) names.push('feature_used');
        names.forEach((name, index) => queues.get(partition)!.push({ ...visitor, id: eventId(), at: at + index * 20_000, name, path: pick(paths),
            properties: { plan: pick(['free', 'pro', 'team']), locale: pick(['en', 'fr', 'de']) } }));
        made += names.length;
        return queues.get(partition)!;
    }
    async function writeUntil(done: () => boolean, pauseMs = 0) {
        while (!done()) {
            let queue = addVisit();
            while (queue.length < 100) queue = addVisit();
            const batch = queue.splice(0, 100);
            const startedAt = performance.now();
            while (true) {
                try { await writer.ingest(partitionOf.get(queue)!, batch); break; }
                catch { refusedInserts += 1; await new Promise(resolve => setTimeout(resolve, 1_000)); }
            }
            insertMs.push(performance.now() - startedAt);
            stored += batch.length;
            if (pauseMs) await new Promise(resolve => setTimeout(resolve, pauseMs));
        }
    }
    function reportInserts(phase: string, events: number, startedAt: number) {
        report({ phase, stored, eventsPerSecond: Math.round(events / (performance.now() - startedAt) * 1_000),
            insertP50: percentile(insertMs, 0.5), insertP95: percentile(insertMs, 0.95), insertMax: percentile(insertMs, 1), refusedInserts });
        insertMs = [];
        refusedInserts = 0;
    }

    const window = (days: number) => ({ partition: primary, since: now() - days * day, until: now() });
    const steps = ['$pageview', 'signup_started', 'signup_completed', 'purchase'].map(event => ({ event }));
    const overview = (days: number, bucketMs: number) => readAnalyticsOverview(store,
        { ...window(days), bucketMs, limit: 10, includeVisitMetrics: true });
    const funnel = () => readAnalyticsFunnel(store, { ...window(30), steps, comparisonBucketMs: day });
    const page = () => Promise.all([overview(30, day), funnel(), store.queryRetention(window(30)), store.queryLive({ partition: primary, until: now() })]);
    const reads: readonly (readonly [string, () => Promise<unknown>, people?: number])[] = [
        ['Product, 7 days against the 7 before', () => overview(7, hour)],
        ['Product, 30 days against the 30 before', () => overview(30, day)],
        ['Funnel of 4 steps, 30 days against the 30 before', funnel],
        ['Retention, 30 days', () => store.queryRetention(window(30))],
        ['Live', () => store.queryLive({ partition: primary, until: now() })],
        ['Breakdown by property, 30 days', () => store.queryBreakdown({ ...window(30), dimension: { kind: 'property', key: 'plan' }, limit: 10 })],
        ['Referral channels, 30 days', () => store.queryReferralChannels(window(30))],
        ['Whole Product page, 1 person', page],
        ['Whole Product page, 4 people', page, 4],
    ];
    for (const milestone of milestones) {
        const loadedFrom = stored;
        const loadingAt = performance.now();
        await writeUntil(() => stored >= milestone);
        reportInserts('load', stored - loadedFrom, loadingAt);
        let reading = true;
        const mixedFrom = stored;
        const mixedAt = performance.now();
        // 100 events a second is the most one Environment may send by default.
        const writing = writeUntil(() => !reading, 1_000);
        for (const [read, run, people = 1] of reads) {
            const ms: number[] = [];
            const failures: string[] = [];
            for (let round = 0; round < Math.ceil(rounds / people); round += 1) {
                await Promise.all(Array.from({ length: people }, async () => {
                    const startedAt = performance.now();
                    try { await run(); ms.push(performance.now() - startedAt); }
                    catch (error) { failures.push(errorCode(error)); }
                }));
            }
            report({ events: milestone, read, passed: ms.length, failed: failures.length, p50: percentile(ms, 0.5), p95: percentile(ms, 0.95), failures });
        }
        reading = false;
        await writing;
        reportInserts('while reading', stored - mixedFrom, mixedAt);
    }
}

const docker = (...input: string[]) => execFileSync('docker', input, { encoding: 'utf8' }).trim();
const name = `happier-analytics-benchmark-${randomBytes(4).toString('hex')}`;
const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
try {
    const config = path.join(scratch, 'low-ram.xml');
    fs.writeFileSync(config, CLICKHOUSE_ANALYTICS_LOW_RAM_CONFIG);
    fs.chmodSync(scratch, 0o755);
    docker('run', '--detach', '--name', name, `--memory=${args.memory}`, `--cpus=${args.cpus}`, '--ulimit', 'nofile=262144:262144',
        '--publish', '127.0.0.1::8123', '--env', 'CLICKHOUSE_USER=benchmark', '--env', 'CLICKHOUSE_PASSWORD=benchmark',
        '--volume', `${config}:${CLICKHOUSE_ANALYTICS_CONFIG_PATH}:ro`, CLICKHOUSE_ANALYTICS_IMAGE);
    const address = docker('port', name, '8123/tcp').split('\n')[0]!;
    for (let attempt = 0; ; attempt += 1) {
        if ((await fetch(`http://${address}/ping`).catch(() => null))?.ok) break;
        if (attempt === 60) throw new Error(docker('logs', '--tail', '20', name));
        await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    await measure(`http://benchmark:benchmark@${address}/`);
} finally {
    docker('rm', '--force', '--volumes', name);
    fs.rmSync(scratch, { recursive: true, force: true });
}
