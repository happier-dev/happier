#!/usr/bin/env node
/**
 * U0 Benchmark Spike: SQLite WAL (node:sqlite) vs Single-Node Apache 2.0 ClickHouse
 * at 10k (parity oracle), 1M, and 10M events.
 *
 * Requires Node 24 and a disposable ClickHouse instance. To start the local fixture:
 *   docker compose -f scripts/benchmarks/analytics-store/docker-compose.yml up -d
 *
 * Usage:
 *   node scripts/benchmarks/analytics-store/benchmark.mjs --scale=10000 --parity
 *   node scripts/benchmarks/analytics-store/benchmark.mjs --scale=1000000
 *   node scripts/benchmarks/analytics-store/benchmark.mjs --scale=10000000
 */
import { DatabaseSync } from 'node:sqlite';
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, v] = a.replace(/^--/, '').split('=');
    return [k, v ?? 'true'];
  }),
);
const SCALE = Number(args.scale ?? 1_000_000);
const PARITY = args.parity === 'true';
const CH_URL = args.chUrl ?? 'http://127.0.0.1:18123';
const CH_DB = `analytics_bench_${randomBytes(8).toString('hex')}`;
const ITERATIONS = Number(args.iterations ?? (SCALE >= 10_000_000 ? 7 : 15));
const SKIP_SQLITE = args.skipSqlite === 'true';
const SKIP_CH = args.skipCh === 'true';

const BASE_MS = Date.UTC(2026, 11, 2, 12, 0, 0); // 2026-12-02T12:00:00Z
const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;
const DEPLOY_BOUNDARY_MS = BASE_MS - DAY_MS; // Release #11 = 24h ago
const HEAVY_PARTITION = 'environment:env-main';
const PARTITIONS = [HEAVY_PARTITION, 'environment:env-2', 'environment:env-3', 'environment:env-4', 'environment:env-5'];
const PATHS = Array.from({ length: 200 }, (_, i) => (i === 0 ? '/' : i === 1 ? '/pricing' : i === 2 ? '/docs' : i === 3 ? '/signup' : `/p/${i}`));
const CUSTOM_EVENTS = [
  'signup_started', 'signup_completed', 'checkout_started', 'purchase_completed',
  'feature_used', 'invite_sent', 'export_clicked', 'search_run', 'filter_applied',
  'project_created', 'deploy_triggered', 'api_key_created', 'webhook_added', 'plan_viewed',
  'docs_copied', 'theme_toggled', 'widget_added', 'alert_created', 'team_joined',
  'session_started', 'billing_opened', 'trial_started', 'feedback_sent', 'share_clicked', 'error_banner_seen',
];
const PLANS = ['free', 'pro', 'team', 'enterprise'];
const SOURCES = ['direct', 'github.com', 'google', 'x.com', 'news.ycombinator.com', 'reddit.com'];
const DEVICES = ['desktop', 'mobile', 'tablet'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function zipfIndex(r, n) {
  return Math.min(n - 1, Math.floor(Math.pow(r, 2.6) * n));
}

/** Deterministic batches for .project/plans/2026-12-02-native-analytics/PLAN.md §6. */
function* generateBatches(totalRows, batchSize) {
  const rand = mulberry32(20261202);
  const actorPool = Math.max(500, Math.floor(totalRows / 20));
  let emitted = 0;
  let seq = 0;

  while (emitted < totalRows) {
    const batch = [];
    while (batch.length < batchSize && emitted < totalRows) {
      const rPart = rand();
      const partition = rPart < 0.6 ? HEAVY_PARTITION : PARTITIONS[1 + Math.floor(((rPart - 0.6) / 0.4) * 4)];
      const at = BASE_MS - Math.floor(rand() * 30 * DAY_MS);
      const afterDeploy = at >= DEPLOY_BOUNDARY_MS;
      const actorNum = Math.floor(rand() * actorPool);
      const actorId = `u_${actorNum}`;
      const plan = PLANS[actorNum % PLANS.length];
      const source = SOURCES[zipfIndex(rand(), SOURCES.length)];
      const device = DEVICES[zipfIndex(rand(), DEVICES.length)];

      // 8% of triggers spawn a realistic 3-step funnel journey (with 18% conversion drop after release #11)
      if (rand() < 0.08 && emitted + 3 <= totalRows) {
        const t1 = at;
        const t2 = Math.min(BASE_MS - 1000, t1 + 30_000 + Math.floor(rand() * 180_000));
        const t3 = Math.min(BASE_MS - 500, t2 + 45_000 + Math.floor(rand() * 300_000));
        batch.push({
          partition, id: `e${++seq}`, at: t1, name: '$pageview', path: '/pricing', actorId,
          serviceName: 'web', serviceVersion: afterDeploy ? 'v1.4.2' : 'v1.4.1',
          properties: { plan, source, device },
        });
        emitted++;
        const step2Rate = afterDeploy ? 0.34 : 0.40;
        if (rand() < step2Rate && emitted < totalRows) {
          batch.push({
            partition, id: `e${++seq}`, at: t2, name: 'signup_completed', path: '/signup', actorId,
            serviceName: 'api', serviceVersion: afterDeploy ? 'v1.4.2' : 'v1.4.1',
            properties: { plan, source, device },
          });
          emitted++;
          const step3Rate = afterDeploy ? 0.41 : 0.50; // ~18% drop post-deploy
          if (rand() < step3Rate && emitted < totalRows) {
            batch.push({
              partition, id: `e${++seq}`, at: t3, name: 'purchase_completed', path: '/checkout', actorId,
              serviceName: 'api', serviceVersion: afterDeploy ? 'v1.4.2' : 'v1.4.1',
              properties: { plan, source, device },
            });
            emitted++;
          }
        }
        continue;
      }

      const isPageview = rand() < 0.65;
      const name = isPageview ? '$pageview' : CUSTOM_EVENTS[zipfIndex(rand(), CUSTOM_EVENTS.length)];
      const evPath = PATHS[zipfIndex(rand(), PATHS.length)];
      batch.push({
        partition, id: `e${++seq}`, at, name, path: evPath, actorId,
        serviceName: isPageview ? 'web' : 'api',
        serviceVersion: afterDeploy ? 'v1.4.2' : 'v1.4.1',
        properties: { plan, source, device },
      });
      emitted++;
    }
    yield batch;
  }
}

function percentile(sorted, p) {
  if (!sorted.length) return 0;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return Number(sorted[idx].toFixed(2));
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

async function timeQuery(fn, iterations) {
  const coldStart = performance.now();
  const sample = await fn();
  const coldMs = Number((performance.now() - coldStart).toFixed(2));
  const times = [];
  for (let i = 0; i < iterations; i++) {
    const t0 = performance.now();
    await fn();
    times.push(performance.now() - t0);
  }
  times.sort((a, b) => a - b);
  return { coldMs, p50Ms: percentile(times, 50), p95Ms: percentile(times, 95), sample };
}

function sqliteDiskBytes(dbPath) {
  let total = 0;
  for (const suffix of ['', '-wal', '-shm']) {
    const p = `${dbPath}${suffix}`;
    if (fs.existsSync(p)) total += fs.statSync(p).size;
  }
  return total;
}

function runSqliteQueries(db) {
  const since30d = BASE_MS - 30 * DAY_MS;
  const since7d = BASE_MS - 7 * DAY_MS;

  const qTrend = (since, until, bucketMs) => {
    const rows = db.prepare(`
      SELECT CAST(at / ? AS INTEGER) * ? AS bucket,
             COUNT(*) AS events,
             COUNT(DISTINCT actorId) AS uniqueActors
      FROM analyticsEvents
      WHERE partition = ? AND at >= ? AND at < ?
      GROUP BY bucket
      ORDER BY bucket
    `).all(bucketMs, bucketMs, HEAVY_PARTITION, since, until);
    const total = db.prepare(`
      SELECT COUNT(*) AS events, COUNT(DISTINCT actorId) AS uniqueActors
      FROM analyticsEvents
      WHERE partition = ? AND at >= ? AND at < ?
    `).get(HEAVY_PARTITION, since, until);
    return { totalEvents: total.events, uniqueActors: total.uniqueActors, buckets: rows.length };
  };

  const qBreakdownPath = (since, until) => db.prepare(`
    SELECT path AS k, COUNT(*) AS events, COUNT(DISTINCT actorId) AS uniqueActors
    FROM analyticsEvents
    WHERE partition = ? AND at >= ? AND at < ? AND path IS NOT NULL
    GROUP BY path
    ORDER BY events DESC, k ASC
    LIMIT 10
  `).all(HEAVY_PARTITION, since, until);

  const qBreakdownEvent = (since, until) => db.prepare(`
    SELECT name AS k, COUNT(*) AS events, COUNT(DISTINCT actorId) AS uniqueActors
    FROM analyticsEvents
    WHERE partition = ? AND at >= ? AND at < ?
    GROUP BY name
    ORDER BY events DESC, k ASC
    LIMIT 10
  `).all(HEAVY_PARTITION, since, until);

  const qBreakdownPlan = (since, until) => db.prepare(`
    SELECT json_extract(properties, '$.plan') AS k, COUNT(*) AS events, COUNT(DISTINCT actorId) AS uniqueActors
    FROM analyticsEvents
    WHERE partition = ? AND at >= ? AND at < ?
    GROUP BY k
    ORDER BY events DESC, k ASC
    LIMIT 10
  `).all(HEAVY_PARTITION, since, until);

  const qFunnel3 = (since, until) => {
    const rows = db.prepare(`
      WITH s1 AS (
        SELECT actorId, MIN(at) AS t1
        FROM analyticsEvents
        WHERE partition = ? AND at >= ? AND at < ? AND name = '$pageview' AND path = '/pricing' AND actorId IS NOT NULL
        GROUP BY actorId
      ),
      s2 AS (
        SELECT s1.actorId, s1.t1, MIN(e.at) AS t2
        FROM s1
        JOIN analyticsEvents e
          ON e.partition = ? AND e.actorId = s1.actorId AND e.name = 'signup_completed'
         AND e.at >= s1.t1 AND e.at < ?
        GROUP BY s1.actorId
      ),
      s3 AS (
        SELECT s2.actorId, s2.t2, MIN(e.at) AS t3
        FROM s2
        JOIN analyticsEvents e
          ON e.partition = ? AND e.actorId = s2.actorId AND e.name = 'purchase_completed'
         AND e.at >= s2.t2 AND e.at < ?
        GROUP BY s2.actorId
      )
      SELECT
        (SELECT COUNT(*) FROM s1) AS step1,
        (SELECT COUNT(*) FROM s2) AS step2,
        (SELECT COUNT(*) FROM s3) AS step3
    `).get(HEAVY_PARTITION, since, until, HEAVY_PARTITION, until, HEAVY_PARTITION, until);
    return { step1: rows.step1, step2: rows.step2, step3: rows.step3 };
  };

  const qDeployCompare = () => {
    const before = qFunnel3(DEPLOY_BOUNDARY_MS - DAY_MS, DEPLOY_BOUNDARY_MS);
    const after = qFunnel3(DEPLOY_BOUNDARY_MS, BASE_MS);
    return {
      beforeConv: before.step1 ? Number((before.step3 / before.step1).toFixed(4)) : 0,
      afterConv: after.step1 ? Number((after.step3 / after.step1).toFixed(4)) : 0,
      before, after,
    };
  };

  return {
    Q1_trend_7d: () => qTrend(since7d, BASE_MS, HOUR_MS),
    Q1_trend_30d: () => qTrend(since30d, BASE_MS, DAY_MS),
    Q2_breakdown_path_30d: () => qBreakdownPath(since30d, BASE_MS),
    Q2_breakdown_event_30d: () => qBreakdownEvent(since30d, BASE_MS),
    Q2_breakdown_prop_plan_30d: () => qBreakdownPlan(since30d, BASE_MS),
    Q3_funnel_3step_7d: () => qFunnel3(since7d, BASE_MS),
    Q3_funnel_3step_30d: () => qFunnel3(since30d, BASE_MS),
    Q4_deploy_compare_24h: () => qDeployCompare(),
  };
}

async function chQuery(sql, format = 'JSONEachRow') {
  const url = `${CH_URL}/?database=${CH_DB}&default_format=${format}`;
  const res = await fetch(url, { method: 'POST', body: sql });
  if (!res.ok) throw new Error(`ClickHouse error ${res.status}: ${await res.text()}`);
  const text = await res.text();
  if (format === 'JSONEachRow') {
    return text.trim() ? text.trim().split('\n').map((l) => JSON.parse(l)) : [];
  }
  return text;
}

async function chExec(sql) {
  const res = await fetch(`${CH_URL}/`, { method: 'POST', body: sql });
  if (!res.ok) throw new Error(`ClickHouse exec error ${res.status}: ${await res.text()}`);
}

function chContainerRssMb() {
  try {
    const out = execFileSync('docker', ['stats', '--no-stream', '--format', '{{.MemUsage}}', 'happier-analytics-bench-ch'], { encoding: 'utf8' }).trim();
    return out;
  } catch {
    return 'unknown';
  }
}

function buildChQueries() {
  const since30d = BASE_MS - 30 * DAY_MS;
  const since7d = BASE_MS - 7 * DAY_MS;

  const qTrend = async (since, until, bucketMs) => {
    const rows = await chQuery(`
      SELECT intDiv(toUnixTimestamp64Milli(at), ${bucketMs}) * ${bucketMs} AS bucket,
             count() AS events,
             uniqExact(actor_id) AS uniqueActors
      FROM analytics_events
      WHERE partition = '${HEAVY_PARTITION}'
        AND at >= fromUnixTimestamp64Milli(${since}) AND at < fromUnixTimestamp64Milli(${until})
      GROUP BY bucket
      ORDER BY bucket
    `);
    const [total] = await chQuery(`
      SELECT count() AS events, uniqExact(actor_id) AS uniqueActors
      FROM analytics_events
      WHERE partition = '${HEAVY_PARTITION}'
        AND at >= fromUnixTimestamp64Milli(${since}) AND at < fromUnixTimestamp64Milli(${until})
    `);
    return { totalEvents: Number(total.events), uniqueActors: Number(total.uniqueActors), buckets: rows.length };
  };

  const qBreakdown = (expr) => async (since, until) => {
    const rows = await chQuery(`
      SELECT ${expr} AS k, count() AS events, uniqExact(actor_id) AS uniqueActors
      FROM analytics_events
      WHERE partition = '${HEAVY_PARTITION}'
        AND at >= fromUnixTimestamp64Milli(${since}) AND at < fromUnixTimestamp64Milli(${until})
      GROUP BY k
      ORDER BY events DESC, k ASC
      LIMIT 10
    `);
    return rows.map((r) => ({ k: r.k, events: Number(r.events), uniqueActors: Number(r.uniqueActors) }));
  };

  const qFunnel3 = async (since, until) => {
    const [row] = await chQuery(`
      SELECT
        countIf(level >= 1) AS step1,
        countIf(level >= 2) AS step2,
        countIf(level >= 3) AS step3
      FROM (
        SELECT
          actor_id,
          windowFunnel(${until - since})(
            toUInt64(toUnixTimestamp64Milli(at)),
            name = '$pageview' AND path = '/pricing',
            name = 'signup_completed',
            name = 'purchase_completed'
          ) AS level
        FROM analytics_events
        WHERE partition = '${HEAVY_PARTITION}'
          AND at >= fromUnixTimestamp64Milli(${since}) AND at < fromUnixTimestamp64Milli(${until})
          AND actor_id != ''
          AND (
            (name = '$pageview' AND path = '/pricing')
            OR name = 'signup_completed'
            OR name = 'purchase_completed'
          )
        GROUP BY actor_id
      )
    `);
    return { step1: Number(row.step1), step2: Number(row.step2), step3: Number(row.step3) };
  };

  const qDeployCompare = async () => {
    const before = await qFunnel3(DEPLOY_BOUNDARY_MS - DAY_MS, DEPLOY_BOUNDARY_MS);
    const after = await qFunnel3(DEPLOY_BOUNDARY_MS, BASE_MS);
    return {
      beforeConv: before.step1 ? Number((before.step3 / before.step1).toFixed(4)) : 0,
      afterConv: after.step1 ? Number((after.step3 / after.step1).toFixed(4)) : 0,
      before, after,
    };
  };

  return {
    Q1_trend_7d: () => qTrend(since7d, BASE_MS, HOUR_MS),
    Q1_trend_30d: () => qTrend(since30d, BASE_MS, DAY_MS),
    Q2_breakdown_path_30d: () => qBreakdown('path')(since30d, BASE_MS),
    Q2_breakdown_event_30d: () => qBreakdown('name')(since30d, BASE_MS),
    Q2_breakdown_prop_plan_30d: () => qBreakdown("properties['plan']")(since30d, BASE_MS),
    Q3_funnel_3step_7d: () => qFunnel3(since7d, BASE_MS),
    Q3_funnel_3step_30d: () => qFunnel3(since30d, BASE_MS),
    Q4_deploy_compare_24h: () => qDeployCompare(),
  };
}

function reportCleanupFailure(resource, error) {
  console.error(`${resource} cleanup failed:`, error);
  process.exitCode = 1;
}

async function benchSqlite() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'happier-analytics-sqlite-'));
  const dbPath = path.join(dir, 'analytics.db');
  let db;
  try {
    db = new DatabaseSync(dbPath);
    return await measureSqlite(db, dbPath);
  } finally {
    try {
      db?.close();
    } catch (error) {
      reportCleanupFailure('SQLite connection', error);
    }
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (error) {
      reportCleanupFailure(`SQLite scratch directory ${dir}`, error);
    }
  }
}

async function measureSqlite(db, dbPath) {
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA cache_size = -64000;
    PRAGMA temp_store = MEMORY;
    PRAGMA mmap_size = 268435456;
    CREATE TABLE analyticsEvents (
      partition TEXT NOT NULL,
      id TEXT NOT NULL,
      at INTEGER NOT NULL,
      name TEXT NOT NULL,
      path TEXT,
      actorId TEXT,
      serviceName TEXT,
      serviceVersion TEXT,
      properties TEXT,
      PRIMARY KEY (partition, id)
    );
    CREATE INDEX analyticsEventsTime ON analyticsEvents (partition, at);
    CREATE INDEX analyticsEventsNameTime ON analyticsEvents (partition, name, at);
    CREATE INDEX analyticsEventsActorTime ON analyticsEvents (partition, actorId, at) WHERE actorId IS NOT NULL;
  `);

  const insertStmt = db.prepare(`
    INSERT INTO analyticsEvents (partition, id, at, name, path, actorId, serviceName, serviceVersion, properties)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);

  const batchTimes = [];
  const t0 = performance.now();
  for (const batch of generateBatches(SCALE, 10_000)) {
    const bt0 = performance.now();
    db.exec('BEGIN');
    for (const e of batch) {
      insertStmt.run(e.partition, e.id, e.at, e.name, e.path, e.actorId, e.serviceName, e.serviceVersion, JSON.stringify(e.properties));
    }
    db.exec('COMMIT');
    batchTimes.push(performance.now() - bt0);
  }
  const ingestSec = (performance.now() - t0) / 1000;
  batchTimes.sort((a, b) => a - b);

  const queries = runSqliteQueries(db);
  const queryResults = {};
  for (const [name, fn] of Object.entries(queries)) {
    queryResults[name] = await timeQuery(fn, ITERATIONS);
  }

  const diskBytes = sqliteDiskBytes(dbPath);
  const rssMb = Number((process.memoryUsage().rss / (1024 * 1024)).toFixed(1));

  return {
    engine: 'sqlite_wal',
    scale: SCALE,
    ingestSec: Number(ingestSec.toFixed(2)),
    ingestEventsPerSec: Math.round(SCALE / ingestSec),
    ingestBatchP95Ms: percentile(batchTimes, 95),
    diskMb: Number((diskBytes / (1024 * 1024)).toFixed(1)),
    rssMb,
    queries: queryResults,
  };
}

async function benchClickhouse() {
  await chExec(`
    CREATE TABLE ${CH_DB}.analytics_events (
      partition LowCardinality(String),
      id String,
      at DateTime64(3, 'UTC'),
      name LowCardinality(String),
      path String,
      actor_id String,
      service_name LowCardinality(String),
      service_version LowCardinality(String),
      properties Map(String, String)
    )
    ENGINE = MergeTree
    PARTITION BY toYYYYMM(at)
    ORDER BY (partition, name, toStartOfHour(at), actor_id, at)
    SETTINGS index_granularity = 8192
  `);

  const idleMem = chContainerRssMb();
  const batchTimes = [];
  const t0 = performance.now();
  for (const batch of generateBatches(SCALE, 25_000)) {
    const bt0 = performance.now();
    const lines = batch.map((e) => JSON.stringify({
      partition: e.partition,
      id: e.id,
      at: e.at,
      name: e.name,
      path: e.path ?? '',
      actor_id: e.actorId ?? '',
      service_name: e.serviceName ?? '',
      service_version: e.serviceVersion ?? '',
      properties: e.properties,
    })).join('\n');
    const res = await fetch(`${CH_URL}/?database=${CH_DB}&query=${encodeURIComponent('INSERT INTO analytics_events FORMAT JSONEachRow')}`, {
      method: 'POST',
      body: lines,
    });
    if (!res.ok) throw new Error(`ClickHouse ingest error ${res.status}: ${await res.text()}`);
    batchTimes.push(performance.now() - bt0);
  }
  const ingestSec = (performance.now() - t0) / 1000;
  batchTimes.sort((a, b) => a - b);
  const postIngestMem = chContainerRssMb();

  const queries = buildChQueries();
  const queryResults = {};
  for (const [name, fn] of Object.entries(queries)) {
    queryResults[name] = await timeQuery(fn, ITERATIONS);
  }
  const postQueryMem = chContainerRssMb();

  const [disk] = await chQuery(`
    SELECT sum(bytes_on_disk) AS diskBytes, sum(data_uncompressed_bytes) AS rawBytes
    FROM system.parts
    WHERE database = '${CH_DB}' AND table = 'analytics_events' AND active = 1
  `);

  return {
    engine: 'clickhouse_single_node',
    scale: SCALE,
    ingestSec: Number(ingestSec.toFixed(2)),
    ingestEventsPerSec: Math.round(SCALE / ingestSec),
    ingestBatchP95Ms: percentile(batchTimes, 95),
    diskMb: Number((Number(disk.diskBytes) / (1024 * 1024)).toFixed(1)),
    rawUncompressedMb: Number((Number(disk.rawBytes) / (1024 * 1024)).toFixed(1)),
    memIdle: idleMem,
    memPostIngest: postIngestMem,
    memPostQuery: postQueryMem,
    queries: queryResults,
  };
}

function assertParity(sq, ch) {
  const mismatches = [];
  for (const key of Object.keys(sq.queries)) {
    const a = JSON.stringify(sq.queries[key].sample);
    const b = JSON.stringify(ch.queries[key].sample);
    if (a !== b) mismatches.push({ query: key, sqlite: sq.queries[key].sample, clickhouse: ch.queries[key].sample });
  }
  if (mismatches.length) {
    console.error('PARITY MISMATCH:', JSON.stringify(mismatches, null, 2));
    process.exit(1);
  }
  console.log(`PARITY OK: all ${Object.keys(sq.queries).length} queries matched identically at ${SCALE} events.`);
}

async function runClickhouse() {
  await chExec(`CREATE DATABASE ${CH_DB}`);
  try {
    return await benchClickhouse();
  } finally {
    try {
      await chExec(`DROP DATABASE ${CH_DB}`);
    } catch (error) {
      reportCleanupFailure(`ClickHouse scratch database ${CH_DB}`, error);
    }
  }
}

async function main() {
  if (PARITY && (SKIP_SQLITE || SKIP_CH)) throw new Error('Parity requires both SQLite and ClickHouse.');
  const sqlite = SKIP_SQLITE ? null : await benchSqlite();
  const clickhouse = SKIP_CH ? null : await runClickhouse();
  if (PARITY) assertParity(sqlite, clickhouse);

  const summary = { scale: SCALE, sqlite, clickhouse };
  console.log(JSON.stringify(summary, (k, v) => (k === 'sample' && !PARITY ? undefined : v), 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
