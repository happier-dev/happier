/**
 * Capacity of hosted Analytics: reads and ingest at the same time, through the store the product uses,
 * on the ClickHouse image and configuration it ships. Starts its own container and removes it.
 *
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *     scripts/benchmarks/analytics-store/benchmark.ts [--events=1000000,10000000] [--rounds=12] [--memory=2g] [--cpus=2]
 *     [--days=88] [--share=0.5] [--wide] [--volume=name] [--only=text]
 *
 * --days spreads the events over that many days, --share puts that part of them in the Environment being read, and
 * --wide gives them many distinct pages, referrers, events and long property values.
 * --volume keeps the events in that Docker volume, and a later run with it reads them without loading again.
 * --only measures just the reads whose name contains that text.
 * The reads run in a process of their own, as in a Home, so its memory is seen apart from the writer's.
 *
 * It loads as fast as it can, then reads while 100 events a second arrive. 10 million events take about
 * 1.5 GB of disk and half an hour.
 */
import { execFile, execFileSync, fork } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { getHeapStatistics } from 'node:v8';

import { createClickHouseAnalyticsStore, readAnalyticsFunnel, readAnalyticsOverview } from '../../../packages/plugins/telemetry/src/analytics.js';
import { CLICKHOUSE_ANALYTICS_CONFIG_PATH, CLICKHOUSE_ANALYTICS_ENVIRONMENT, CLICKHOUSE_ANALYTICS_IMAGE, CLICKHOUSE_ANALYTICS_LOW_RAM_CONFIG } from '../../../packages/plugins/telemetry/src/analytics/clickhouseTemplate.js';

const { values: args } = parseArgs({ options: {
    events: { type: 'string', default: '1000000,10000000' }, rounds: { type: 'string', default: '12' },
    memory: { type: 'string', default: '2g' }, cpus: { type: 'string', default: '2' },
    days: { type: 'string', default: '88' }, share: { type: 'string', default: '0.5' }, wide: { type: 'boolean', default: false },
    volume: { type: 'string' }, only: { type: 'string', default: '' },
    // Set by the benchmark itself for the process that reads.
    read: { type: 'string' }, until: { type: 'string' }, stored: { type: 'string' },
} });
const milestones = args.events.split(',').map(Number);
const total = milestones.at(-1)!;
const rounds = Number(args.rounds);
const day = 86_400_000;
const hour = 3_600_000;
const end = Date.now() - hour;
const days = Number(args.days);
const start = end - days * day;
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
    const writer = createClickHouseAnalyticsStore({ url, retentionDays: days + 2, ingestTimeoutMs: 30_000 });
    const queues = new Map(partitions.map(partition => [partition, [] as Event[]]));
    const partitionOf = new Map([...queues].map(([partition, queue]) => [queue, partition]));
    const [kept] = args.volume ? await sql<{ events: number; newest: number }>(url, `SELECT toUInt32(count()) AS events,
        toUnixTimestamp64Milli(max(at)) AS newest FROM analytics_events FINAL`).catch(() => []) : [];
    let made = kept?.events ?? 0;
    let stored = made;
    // New events get other ids than the earlier run's.
    seed += made;
    let insertMs: number[] = [];
    let refusedInserts = 0;
    // Events of an earlier run stay where they are in time.
    const from = kept?.events ? kept.newest - made / total * (end - start) : start;
    const now = () => Math.floor(from + made / total * (end - start));

    // Traffic arrives in time order. --share of it belongs to one Environment. A visit may convert.
    function addVisit() {
        const partition = random() < Number(args.share) ? primary : partitions[1 + Math.floor(random() * 15)]!;
        const at = now();
        const visitor = {
            // A visitor's id changes every day.
            actorId: createHash('sha256').update(`${Math.floor(at / day)}:${Math.floor(random() ** 1.5 * total * 0.03)}`).digest('hex'),
            serviceName: pick(['website', 'docs', 'app']),
            serviceVersion: `v${1 + Math.floor(made / total * 6)}`,
            referrer: args.wide && random() < 0.3 ? `https://site-${Math.floor(random() * 1e6)}.example/${eventId()}`
                : pick([undefined, 'https://search.example/', 'https://news.example/item']),
            utm_source: pick([undefined, 'newsletter', 'ads']), device: pick(['desktop', 'mobile', 'tablet']),
            browser: pick(['Chrome', 'Safari', 'Firefox', 'Edge']), os: pick(['Windows', 'iOS', 'macOS', 'Android']),
        };
        const names = Array.from({ length: 1 + Math.floor(random() ** 2 * 8) }, () => '$pageview');
        for (const [name, rate] of [['signup_started', 0.35], ['signup_completed', 0.5], ['checkout_started', 0.4], ['purchase', 0.6]] as const) {
            if (random() >= rate) break;
            names.push(name);
        }
        if (random() < 0.5) names.push(args.wide ? `feature_used_${Math.floor(random() * 100_000)}` : 'feature_used');
        names.forEach((name, index) => queues.get(partition)!.push({ ...visitor, id: eventId(), at: at + index * 20_000, name,
            path: args.wide && random() < 0.3 ? `/p/${eventId()}` : pick(paths),
            properties: { plan: pick(['free', 'pro', 'team']), locale: pick(['en', 'fr', 'de']),
                ...(args.wide && random() < 0.1 ? { note: Array.from({ length: 8 }, eventId).join('') } : {}) } }));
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
                catch (error) {
                    refusedInserts += 1;
                    if (docker('inspect', '--format', '{{.State.Running}}', name) !== 'true') throw error;
                    await new Promise(resolve => setTimeout(resolve, 1_000));
                }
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
        writing.catch(() => {});
        const watching = watchStore(url, () => !reading);
        const home = fork(fileURLToPath(import.meta.url), [...process.argv.slice(2),
            `--read=${url}`, `--until=${now()}`, `--stored=${milestone}`]);
        const [exitCode, exitSignal] = await once(home, 'exit');
        reading = false;
        report({ phase: 'Home', exitCode, exitSignal });
        report({ phase: 'store', ...await watching });
        await writing;
        reportInserts('while reading', stored - mixedFrom, mixedAt);
        const [counted] = await sql<{ kept: number }>(url, 'SELECT toUInt32(count()) AS kept FROM analytics_events FINAL');
        report({ phase: 'events', sent: stored, kept: counted!.kept });
    }
}

async function sql<Row>(url: string, query: string): Promise<Row[]> {
    const { username, password, origin } = new URL(url);
    const response = await fetch(`${origin}/?user=${username}&password=${password}`, { method: 'POST', body: `${query} FORMAT JSONEachRow` });
    if (!response.ok) throw new Error(await response.text());
    return (await response.text()).trim().split('\n').filter(Boolean).map(line => JSON.parse(line) as Row);
}

/** What the container and the store say about themselves while the reads run. */
async function watchStore(url: string, done: () => boolean) {
    let processMemoryMb = 0;
    let readsAtOnce = 0;
    let kernelKills = '';
    let unanswered = 0;
    while (!done()) {
        try {
            const { stdout } = await promisify(execFile)('docker', ['exec', name, 'cat', '/sys/fs/cgroup/memory.stat', '/sys/fs/cgroup/memory.events']);
            // Pages of files are given back when memory gets short. What the process holds itself is not.
            processMemoryMb = Math.max(processMemoryMb, Math.round(Number(/^anon (\d+)/mu.exec(stdout)?.[1]) / 2 ** 20));
            kernelKills = /^oom_kill (\d+)/mu.exec(stdout)?.[1] ?? '';
            const [running] = await sql<{ reads: number }>(url, `SELECT toUInt32(count()) AS reads FROM system.processes
                WHERE query LIKE '%analytics_events FINAL%' AND query NOT LIKE '%system.processes%'`);
            readsAtOnce = Math.max(readsAtOnce, running!.reads);
        } catch { unanswered += 1; }
        await new Promise(resolve => setTimeout(resolve, 1_000));
    }
    const state = JSON.parse(docker('inspect', '--format', '{{json .State}}', name));
    return { processMemoryMb, readsAtOnce, kernelKills, unanswered, running: state.Running, oomKilled: state.OOMKilled,
        upSeconds: Math.round((Date.now() - Date.parse(state.StartedAt)) / 1_000) };
}

/** The most memory this process held since it started. */
const peakMb = () => Math.round(Number(/^VmHWM:\s+(\d+)/mu.exec(fs.readFileSync('/proc/self/status', 'utf8'))?.[1]) / 1_024);

/** The Home's side: every part of an Insights page, over the longest range the App offers and over the whole time. */
async function readAsHome(url: string, until: number, storedEvents: number) {
    let received = 0;
    let largest = 0;
    const open = (address = url) => createClickHouseAnalyticsStore({ url: address, retentionDays: days + 2, fetch: async (input, init) => {
        const response = await fetch(input, init);
        const text = response.text.bind(response);
        return Object.assign(response, { text: async () => {
            const body = await text();
            received += body.length;
            largest = Math.max(largest, body.length);
            return body;
        } });
    } });
    const store = open();
    const window = (length: number) => ({ partition: primary, since: until - length * day, until });
    const steps = ['$pageview', 'signup_started', 'signup_completed', 'purchase'].map(event => ({ event }));
    const overview = (length: number, bucketMs: number) => readAnalyticsOverview(store,
        { ...window(length), bucketMs, limit: 10, includeVisitMetrics: true });
    const funnel = (length: number) => readAnalyticsFunnel(store, { ...window(length), steps, comparisonBucketMs: day });
    const breakdown = (length: number, dimension: Parameters<typeof store.queryBreakdown>[0]['dimension']) => () =>
        store.queryBreakdown({ ...window(length), dimension, limit: 10 });
    // Retention always covers 30 days.
    // Each part is a request of its own, so one that fails leaves the others running.
    const together = async (reads: readonly Promise<unknown>[]) => {
        for (const result of await Promise.allSettled(reads)) if (result.status === 'rejected') throw result.reason;
    };
    const page = (length: number) => () => together([overview(length, day), funnel(length), store.queryRetention(window(30)),
        store.queryLive({ partition: primary, until })]);
    const scheduled = (length: number) => () => together([page(length)(), ...Array.from({ length: 4 }, () => {
        // Scheduled Views are read by another process, each through a store of its own. Another address stands for it here.
        const view = open(`${url}?database=default`);
        return view.queryTrend({ ...window(length), bucketMs: day });
    })]);
    const parts = (length: number): (readonly [string, () => Promise<unknown>, people?: number])[] => [
        ['Overview against the time before', () => overview(length, day)],
        ['Funnel of 4 steps against the time before', () => funnel(length)],
        ['Retention', () => store.queryRetention(window(length))],
        ['Entry pages', breakdown(length, { kind: 'entry' })],
        ['Exit pages', breakdown(length, { kind: 'exit' })],
        ['Referrers', breakdown(length, { kind: 'referrer' })],
        ['Event names', () => store.listCatalog({ ...window(length), kind: 'names', limit: 50 })],
        ['Property keys', () => store.listCatalog({ ...window(length), kind: 'properties', limit: 10 })],
        ['Breakdown by a short property', breakdown(length, { kind: 'property', key: 'plan' })],
        ['Breakdown by a long property', breakdown(length, { kind: 'property', key: 'note' })],
        ['Choices of a long property', breakdown(length, { kind: 'property', key: 'note', scalarValues: true })],
        ['Referral channels', () => store.queryReferralChannels(window(length))],
        ['Export, first page', () => store.exportEvents({ ...window(length), limit: 99 })],
        ['Export, page in the middle', () => store.exportEvents({ ...window(length), limit: 99, offset: Math.floor(storedEvents / 4) })],
        ['Whole Product page, 1 person', page(length)],
        ['Whole Product page, 4 people', page(length), 4],
        ['Whole Product page beside 4 scheduled Views, 4 people', scheduled(length), 4],
    ];
    const lengths = [...new Set([30, days])];
    // The App asks for days. The Action behind it takes any step, so a script or an Agent can ask for one bucket a second.
    const finest = [[days, [['Trend by the second', () => store.queryTrend({ ...window(days), bucketMs: 1_000 })]]]] as const;
    for (const [length, reads] of [...lengths.map(each => [each, parts(each)] as const), ...finest]) {
        for (const [read, run, people = 1] of reads as ReturnType<typeof parts>) {
            if (!read.includes(args.only)) continue;
            const ms: number[] = [];
            const failures: string[] = [];
            let heap = 0;
            received = 0;
            largest = 0;
            const sampling = setInterval(() => { heap = Math.max(heap, process.memoryUsage().heapUsed); }, 50);
            for (let round = 0; round < Math.ceil(rounds / people); round += 1) {
                await Promise.all(Array.from({ length: people }, async () => {
                    const startedAt = performance.now();
                    try { await run(); ms.push(performance.now() - startedAt); }
                    catch (error) { failures.push(errorCode(error)); }
                }));
            }
            clearInterval(sampling);
            const failed = Object.fromEntries([...new Set(failures)].map(code => [code, failures.filter(other => other === code).length]));
            report({ events: storedEvents, days: length, read, passed: ms.length, failed, p50: percentile(ms, 0.5), p95: percentile(ms, 0.95),
                largestAnswerKb: Math.round(largest / 1_024), answersKb: Math.round(received / 1_024), heapMb: Math.round(heap / 2 ** 20),
                homePeakMb: peakMb() });
            if (failures.length && !(await fetch(new URL('/ping', url).href.replace(/\/\/.*@/u, '//')).catch(() => null))?.ok) {
                report({ phase: 'the store stopped during', read, days: length });
                return;
            }
        }
    }
    report({ phase: 'Home memory', heapLimitMb: Math.round(getHeapStatistics().heap_size_limit / 2 ** 20),
        peakMb: peakMb() });
}

const docker = (...input: string[]) => execFileSync('docker', input, { encoding: 'utf8' }).trim();
const name = `happier-analytics-benchmark-${randomBytes(4).toString('hex')}`;
async function run() {
    if (args.read) return readAsHome(args.read, Number(args.until), Number(args.stored));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
    try {
        const config = path.join(scratch, 'low-ram.xml');
        fs.writeFileSync(config, CLICKHOUSE_ANALYTICS_LOW_RAM_CONFIG);
        fs.chmodSync(scratch, 0o755);
        docker('run', '--detach', '--name', name, `--memory=${args.memory}`, `--cpus=${args.cpus}`, '--ulimit', 'nofile=262144:262144',
            '--publish', '127.0.0.1::8123', '--env', 'CLICKHOUSE_USER=benchmark', '--env', 'CLICKHOUSE_PASSWORD=benchmark',
            ...Object.entries(CLICKHOUSE_ANALYTICS_ENVIRONMENT).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
            '--volume', `${config}:${CLICKHOUSE_ANALYTICS_CONFIG_PATH}:ro`, ...(args.volume ? ['--volume', `${args.volume}:/var/lib/clickhouse`] : []), CLICKHOUSE_ANALYTICS_IMAGE);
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
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
