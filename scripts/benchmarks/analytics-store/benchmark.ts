/**
 * Capacity of hosted Analytics: reads and ingest at the same time, through the store the product uses,
 * on the ClickHouse image and configuration it ships. Starts its own container and removes it.
 *
 *   node --conditions=happier-source --import ./packages/cli-common/registerSourceRuntime.mjs \
 *     scripts/benchmarks/analytics-store/benchmark.ts [--events=1000000,10000000] [--rounds=12] [--memory=2g] [--cpus=2]
 *     [--days=88] [--share=0.5] [--wide] [--volume=name] [--name=container] [--only=text]
 *
 * --days spreads the events over that many days, --share puts that part of them in the Environment being read, and
 * --wide gives them many distinct pages, referrers, events and long property values.
 * --volume keeps the events in that Docker volume, and a later run with it reads them without loading again.
 * --only measures just the reads whose name contains that text.
 * Milestones in one run share the final history. Use --events=1000000 alone to measure 1M over the full history.
 * The reads run in a process of their own, as in a Home, so its memory is seen apart from the writer's.
 *
 * It loads as fast as it can, then reads while 100 events a second arrive. 10 million events take about
 * 1.5 GB of disk and half an hour.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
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
    volume: { type: 'string' }, name: { type: 'string' }, only: { type: 'string', default: '' },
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
type Refusal = { query: string; code: string | null; limit?: string; reason: string };

function refusal(query: string, error: unknown, reason?: string): Refusal {
    const storeError = error as { clickhouseCode?: string | null; code?: string };
    const limit = /Memory limit \(([^)]+)\)/iu.exec(reason ?? '')?.[1];
    return {
        query, limit: limit && `memory (${limit})`,
        code: storeError?.clickhouseCode ?? storeError?.code ?? null,
        reason: reason ?? String(error),
    };
}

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
        const [history] = await sql<{
            earliest: string; latest: string; primaryEarliest: string; primaryLatest: string; primaryEvents: number;
        }>(url, `SELECT toUnixTimestamp64Milli(min(at)) AS earliest, toUnixTimestamp64Milli(max(at)) AS latest,
            toUnixTimestamp64Milli(minIf(at, partition = '${primary}')) AS primaryEarliest,
            toUnixTimestamp64Milli(maxIf(at, partition = '${primary}')) AS primaryLatest,
            toUInt32(countIf(partition = '${primary}')) AS primaryEvents FROM analytics_events FINAL`);
        const { earliest, latest, primaryEarliest, primaryLatest, primaryEvents } = history!;
        const iso = (at: string) => new Date(Number(at)).toISOString();
        report({ phase: 'history', milestone, stored, earliest: iso(earliest), latest: iso(latest),
            primaryEvents, primaryEarliest: primaryEvents ? iso(primaryEarliest) : null,
            primaryLatest: primaryEvents ? iso(primaryLatest) : null });
        let reading = true;
        const mixedFrom = stored;
        const mixedAt = performance.now();
        // Pace the benchmark writer at about 100 events per second.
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
        if (exitCode !== 0) throw new Error(`Benchmark reader exited with ${exitSignal ?? exitCode}`);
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
    // The store exposes the exception code. Its HTTP response also names the limit that fired.
    type ReadStats = { started: number; reported: number; rows: number; bytes: number };
    const diagnostic = new AsyncLocalStorage<{ stats: ReadStats; reason?: string }>();
    const open = (address = url) => createClickHouseAnalyticsStore({ url: address, retentionDays: days + 2, fetch: async (input, init) => {
        const detail = diagnostic.getStore();
        function transportError(error: unknown): never {
            if (detail && init?.signal?.reason?.name === 'TimeoutError') detail.reason = 'ClickHouse HTTP request timed out';
            throw error;
        }
        // Count actual SELECT starts at the transport, including the fallback queries.
        const reading = typeof init?.body === 'string' && /^\s*(SELECT|WITH)\b/iu.test(init.body);
        if (reading && detail) detail.stats.started++;
        const response = await fetch(input, init).catch(transportError);
        const summary = reading && detail ? response.headers.get('X-ClickHouse-Summary') : null;
        if (summary && detail) {
            const { read_rows, read_bytes } = JSON.parse(summary);
            if (read_rows !== undefined && read_bytes !== undefined) {
                detail.stats.reported++;
                detail.stats.rows += Number(read_rows);
                detail.stats.bytes += Number(read_bytes);
            }
        }
        const text = response.text.bind(response);
        return Object.assign(response, { text: async () => {
            const body = await text().catch(transportError);
            if (detail && (!response.ok || response.headers.has('X-ClickHouse-Exception-Code'))) {
                detail.reason = body.trim().split('\n', 1)[0] || `HTTP ${response.status}`;
            }
            received += body.length;
            largest = Math.max(largest, body.length);
            return body;
        } });
    } });
    const store = open();
    // A second address stands for the saved-View executor's independent read line.
    const view = open(`${url}?database=default`);
    const window = (length: number) => ({ partition: primary, since: until - length * day, until });
    const steps = ['$pageview', 'signup_started', 'signup_completed', 'purchase'].map(event => ({ event }));
    const overviewInput = (length: number) => ({ ...window(length), bucketMs: day, limit: 10, includeVisitMetrics: true as const });
    const funnelInput = (length: number) => ({ ...window(length), steps, comparisonBucketMs: day });
    const breakdown = (length: number, dimension: Parameters<typeof store.queryBreakdown>[0]['dimension']) => () =>
        store.queryBreakdown({ ...window(length), dimension, limit: 10 });
    type Observe = <T>(query: string, run: () => Promise<T>) => Promise<T>;
    const overview = async (length: number, observe: Observe) => {
        const result = await readAnalyticsOverview({
            ...store,
            queryOverviewTrends: input => observe('Overview trends', () => store.queryOverviewTrends!(input)),
            queryOverviewVisits: input => observe('Overview visits', () => store.queryOverviewVisits!(input)),
            queryOverviewBreakdowns: input => observe('Overview batched breakdowns', () => store.queryOverviewBreakdowns!(input)),
            queryBreakdown: input => observe(`Overview ${input.dimension.kind}`, () => store.queryBreakdown(input)),
        }, overviewInput(length));
        // A null card is a failed read even when the overview itself resolves. The store refusal is captured above.
        for (const [card, value] of Object.entries(result.breakdowns)) {
            if (value === null) await observe(`Overview ${card}`, async () => { throw new Error('Overview returned a null card'); }).catch(() => {});
        }
    };
    const funnel = (length: number, observe: Observe) => readAnalyticsFunnel({
        queryFunnel: input => {
            const period = input.until === until ? 'current' : 'previous';
            const query = input.bucketMs === undefined ? 'Funnel' : 'Funnel trend';
            return observe(`${query} (${period})`, () => store.queryFunnel(input));
        },
    }, funnelInput(length));
    // Each page part runs independently. Retention always covers 30 days.
    const page = (length: number) => (observe: Observe) => Promise.allSettled([
        overview(length, observe), funnel(length, observe),
        observe('Retention', () => store.queryRetention(window(30))),
        observe('Live', () => store.queryLive({ partition: primary, until })),
    ]);
    const single = (query: string, run: () => Promise<unknown>) => (observe: Observe) => observe(query, run);
    type Workload = readonly [read: string, run: (observe: Observe) => Promise<unknown>, people?: number, scheduled?: number];
    const part = (query: string, run: () => Promise<unknown>): Workload => [query, single(query, run)];
    const parts = (length: number): Workload[] => [
        ['Overview against the time before', observe => overview(length, observe)],
        ['Funnel of 4 steps against the time before', observe => funnel(length, observe)],
        part('Retention', () => store.queryRetention(window(length))),
        part('Entry pages', breakdown(length, { kind: 'entry' })),
        part('Exit pages', breakdown(length, { kind: 'exit' })),
        part('Referrers', breakdown(length, { kind: 'referrer' })),
        part('Event names', () => store.listCatalog({ ...window(length), kind: 'names', limit: 50 })),
        part('Property keys', () => store.listCatalog({ ...window(length), kind: 'properties', limit: 10 })),
        part('Breakdown by a short property', breakdown(length, { kind: 'property', key: 'plan' })),
        part('Breakdown by a long property', breakdown(length, { kind: 'property', key: 'note' })),
        part('Choices of a long property', breakdown(length, { kind: 'property', key: 'note', scalarValues: true })),
        part('Referral channels', () => store.queryReferralChannels(window(length))),
        part('Export, first page', () => store.exportEvents({ ...window(length), limit: 99 })),
        part('Export, page in the middle', () => store.exportEvents({ ...window(length), limit: 99, offset: Math.floor(storedEvents / 4) })),
        ['Whole Product page, 1 person', page(length)],
        ['Whole Product page, 4 people', page(length), 4],
        ['Whole Product page beside 4 scheduled trends, 4 people', page(length), 4, 4],
    ];
    const lengths = [...new Set([30, days])];
    // The App asks for days. The Action behind it takes any step, so a script or an Agent can ask for one bucket a second.
    const finest: readonly [number, Workload[]] = [days, [
        part('Trend by the second', () => store.queryTrend({ ...window(days), bucketMs: 1_000 })),
    ]];
    type Attempt = { ms: number; failures: Refusal[]; stats: ReadStats };
    async function time(run: Workload[1]): Promise<Attempt> {
        const startedAt = performance.now();
        const failures = new Map<string, Refusal>();
        const pending: Promise<void>[] = [];
        const stats: ReadStats = { started: 0, reported: 0, rows: 0, bytes: 0 };
        const observe: Observe = (query, call) => {
            const detail: { stats: ReadStats; reason?: string } = { stats };
            const result = diagnostic.run(detail, call);
            pending.push(result.then(() => {}, error => {
                if (!failures.has(query)) failures.set(query, refusal(query, error, detail.reason));
            }));
            return result;
        };
        let rejected = false;
        let error: unknown;
        try { await run(observe); }
        catch (cause) { rejected = true; error = cause; }
        // A rejected composite read can leave its sibling queries and fallback running.
        for (const settled of pending) await settled;
        failures.delete('Overview batched breakdowns'); // The fallback decides whether cards succeeded.
        if (rejected && !failures.size) failures.set('Read', refusal('Read', error));
        return { ms: performance.now() - startedAt, failures: [...failures.values()], stats };
    }
    function timings(attempts: readonly Attempt[]) {
        const passed = attempts.filter(attempt => !attempt.failures.length).map(attempt => attempt.ms);
        const refused = attempts.filter(attempt => attempt.failures.length);
        const counts = new Map<string, Refusal & { count: number }>();
        for (const { failures } of refused) {
            for (const failure of failures) {
                const key = JSON.stringify([failure.query, failure.code, failure.limit ?? failure.reason]);
                const previous = counts.get(key);
                if (previous) previous.count++;
                else counts.set(key, { ...failure, count: 1 });
            }
        }
        const refusedMs = refused.map(attempt => attempt.ms);
        const stats = attempts.reduce((total, { stats }) => ({
            started: total.started + stats.started, reported: total.reported + stats.reported,
            rows: total.rows + stats.rows, bytes: total.bytes + stats.bytes,
        }), { started: 0, reported: 0, rows: 0, bytes: 0 });
        return { attempts: attempts.length, passed: passed.length, readsStarted: stats.started, readsWithSummary: stats.reported,
            rowsRead: stats.reported ? stats.rows : null, bytesRead: stats.reported ? stats.bytes : null,
            p50: percentile(passed, 0.5), p95: percentile(passed, 0.95),
            refusedP50: percentile(refusedMs, 0.5), refusedP95: percentile(refusedMs, 0.95), failed: [...counts.values()] };
    }
    for (const [length, reads] of [...lengths.map(each => [each, parts(each)] as const), finest]) {
        for (const [read, run, people = 1, scheduled = 0] of reads) {
            if (!read.includes(args.only)) continue;
            const pages: Attempt[] = [];
            const trends: Attempt[] = [];
            let heap = 0;
            received = 0;
            largest = 0;
            const sampling = setInterval(() => { heap = Math.max(heap, process.memoryUsage().heapUsed); }, 50);
            for (let first = 0; first < rounds; first += people) {
                await Promise.all([
                    ...Array.from({ length: Math.min(people, rounds - first) }, async () => { pages.push(await time(run)); }),
                    ...Array.from({ length: scheduled }, async () => {
                        trends.push(await time(single('Scheduled trend', () => view.queryTrend({ ...window(length), bucketMs: day }))));
                    }),
                ]);
            }
            clearInterval(sampling);
            const context = { events: storedEvents, days: length, read };
            report({ ...context, ...timings(pages), heapMb: Math.round(heap / 2 ** 20), homePeakMb: peakMb(),
                largestAnswerKb: Math.round(largest / 1_024), answersKb: Math.round(received / 1_024) });
            if (scheduled) report({ ...context, read: 'Scheduled trends beside 4 people', ...timings(trends) });
            if ([...pages, ...trends].some(attempt => attempt.failures.length)
                && !(await fetch(new URL('/ping', url).href.replace(/\/\/.*@/u, '//')).catch(() => null))?.ok) {
                report({ phase: 'the store stopped during', read, days: length });
                return;
            }
        }
    }
    report({ phase: 'Home memory', heapLimitMb: Math.round(getHeapStatistics().heap_size_limit / 2 ** 20),
        peakMb: peakMb() });
}

const docker = (...input: string[]) => execFileSync('docker', input, { encoding: 'utf8' }).trim();
const name = args.name ?? `happier-analytics-benchmark-${randomBytes(4).toString('hex')}`;
async function run() {
    if (args.read) return readAsHome(args.read, Number(args.until), Number(args.stored));
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), `${name}-`));
    let started = false;
    try {
        const config = path.join(scratch, 'low-ram.xml');
        fs.writeFileSync(config, CLICKHOUSE_ANALYTICS_LOW_RAM_CONFIG);
        fs.chmodSync(scratch, 0o755);
        docker('run', '--detach', '--name', name, `--memory=${args.memory}`, `--cpus=${args.cpus}`, '--ulimit', 'nofile=262144:262144',
            '--publish', '127.0.0.1::8123', '--env', 'CLICKHOUSE_USER=benchmark', '--env', 'CLICKHOUSE_PASSWORD=benchmark',
            ...Object.entries(CLICKHOUSE_ANALYTICS_ENVIRONMENT).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
            '--volume', `${config}:${CLICKHOUSE_ANALYTICS_CONFIG_PATH}:ro`, ...(args.volume ? ['--volume', `${args.volume}:/var/lib/clickhouse`] : []), CLICKHOUSE_ANALYTICS_IMAGE);
        started = true;
        const address = docker('port', name, '8123/tcp').split('\n')[0]!;
        for (let attempt = 0; ; attempt += 1) {
            if ((await fetch(`http://${address}/ping`).catch(() => null))?.ok) break;
            if (attempt === 60) throw new Error(docker('logs', '--tail', '20', name));
            await new Promise(resolve => setTimeout(resolve, 1_000));
        }
        const url = `http://benchmark:benchmark@${address}/`;
        const [engine] = await sql<{ version: string }>(url, 'SELECT version() AS version');
        const limits = JSON.parse(docker('inspect', '--format', '{{json .HostConfig}}', name));
        report({ phase: 'store ready', version: engine!.version, image: CLICKHOUSE_ANALYTICS_IMAGE,
            memoryBytes: limits.Memory, cpus: limits.NanoCpus / 1e9, share: Number(args.share), historyDays: days });
        await measure(url);
    } finally {
        if (started) docker('rm', '--force', '--volumes', name);
        fs.rmSync(scratch, { recursive: true, force: true });
    }
}

run().catch(error => {
    console.error(error);
    process.exitCode = 1;
});
