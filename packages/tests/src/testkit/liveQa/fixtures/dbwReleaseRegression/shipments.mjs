import { setTimeout as sleep } from 'node:timers/promises';
import { spawnSync } from 'node:child_process';

const stop = new AbortController();
const composeProject = process.argv[2];
const finish = () => stop.abort();
process.stdin.once('end', finish);
process.stdin.once('data', finish);
process.stdin.resume();
process.once('SIGINT', finish);
process.once('SIGTERM', finish);

function locateWeb() {
  if (!/^[a-z0-9][a-z0-9_-]+$/.test(composeProject)) throw new Error('Harbor Compose project is invalid');
  const found = spawnSync('docker', ['ps', '--filter', `label=com.docker.compose.project=${composeProject}`,
    '--filter', 'label=com.docker.compose.service=web', '--format', '{{.ID}}'], { encoding: 'utf8' });
  const containerId = found.stdout?.trim();
  if (found.status !== 0 || !/^[a-f0-9]{12,64}$/.test(containerId)) return null;
  const assigned = spawnSync('docker', ['port', containerId, '3000/tcp'], { encoding: 'utf8' }).stdout?.trim();
  const port = /^127\.0\.0\.1:(\d+)$/.exec(assigned)?.[1];
  return port ? { containerId, endpoint: `http://127.0.0.1:${port}/shipments` } : null;
}

const metricPublisher = String.raw`
const pieces = [];
for await (const chunk of process.stdin) pieces.push(chunk);
const work = JSON.parse(Buffer.concat(pieces).toString('utf8'));
const input = process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT;
if (!input) { console.log(JSON.stringify({ collector: 'not_configured' })); process.exit(1); }
const endpoint = new URL(input);
if (!process.env.OTEL_EXPORTER_OTLP_METRICS_ENDPOINT)
  endpoint.pathname = endpoint.pathname.replace(/\/v1\/(traces|metrics)\/?$/, '').replace(/\/$/, '') + '/v1/metrics';
const authHeaders = process.env.OTEL_EXPORTER_OTLP_METRICS_HEADERS ?? process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '';
const headers = { 'content-type': 'application/json' };
for (const part of authHeaders.split(',')) {
  const split = part.indexOf('=');
  if (split > 0) headers[part.slice(0, split).trim()] = decodeURIComponent(part.slice(split + 1).trim());
}
const attribute = (key, value) => ({ key, value: typeof value === 'number' ? { intValue: String(value) } : { stringValue: value } });
const bounds = [0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5];
const nanos = epochMs => String(BigInt(epochMs) * 1000000n);
const rows = new Map([[200, []], [503, []]]);
for (const { status, elapsedMs } of work.samples) {
  const row = rows.get(status) ?? [];
  row.push(elapsedMs / 1000);
  rows.set(status, row);
}
const dataPoints = [...rows].map(([status, values]) => {
  const buckets = new Array(bounds.length + 1).fill(0);
  for (const value of values) {
    const bucket = bounds.findIndex(bound => value <= bound);
    buckets[bucket < 0 ? bounds.length : bucket]++;
  }
  return { startTimeUnixNano: nanos(work.since), timeUnixNano: nanos(work.until), count: String(values.length),
    sum: values.reduce((sum, value) => sum + value, 0), explicitBounds: bounds, bucketCounts: buckets.map(String),
    attributes: [attribute('http.request.method', 'GET'), attribute('http.route', '/shipments'), attribute('http.response.status_code', status)] };
});
const body = { resourceMetrics: [{ resource: { attributes: [attribute('service.name', 'harbor-dispatch'),
  attribute('service.instance.id', work.containerId)] }, scopeMetrics: [{ scope: { name: 'harbor-f16-real-request-metrics' },
  metrics: [{ name: 'http.server.request.duration', unit: 's', histogram: { aggregationTemporality: 1, dataPoints } }] }] }] };
try {
  const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(body),
    signal: AbortSignal.timeout(3500), redirect: 'error' });
  const result = await response.json().catch(() => ({}));
  console.log(JSON.stringify({ collector: response.status, rejected: Number(result.partialSuccess?.rejectedDataPoints ?? 0) }));
} catch { console.log(JSON.stringify({ collector: 'unreachable' })); }
`;

let previousContainer;
let startedAt = Date.now();
let samples = [];
function flush(until) {
  if (!composeProject || !previousContainer || samples.length === 0) return;
  const payload = JSON.stringify({ containerId: previousContainer, since: startedAt, until, samples });
  const output = spawnSync('docker', ['exec', '-i', previousContainer, 'node', '--input-type=module', '--eval', metricPublisher],
    { encoding: 'utf8', input: payload, timeout: 5000 });
  let collector = { collector: 'workload_unavailable' };
  try { collector = JSON.parse(output.stdout); } catch {}
  console.log(JSON.stringify({ state: 'f16_shipment_samples', since: startedAt, until, containerId: previousContainer,
    ok: samples.filter(sample => sample.status === 200).length, unavailable: samples.filter(sample => sample.status === 503).length,
    ...collector }));
  samples = [];
  startedAt = until;
}

try {
  while (!stop.signal.aborted) {
    const started = performance.now();
    const web = locateWeb();
    if (previousContainer && web?.containerId !== previousContainer) flush(Date.now());
    if (web?.containerId !== previousContainer) startedAt = Date.now();
    previousContainer = web?.containerId;
    try {
      if (web) {
        const requestStarted = performance.now();
        const signal = AbortSignal.any([stop.signal, AbortSignal.timeout(5000)]);
        const response = await fetch(web.endpoint, { redirect: 'manual', signal });
        await response.arrayBuffer();
        const elapsedMs = Math.round(performance.now() - requestStarted);
        if (composeProject) samples.push({ status: response.status, elapsedMs });
        else console.log(JSON.stringify({ at: new Date().toISOString(), status: response.status, elapsedMs }));
      }
    } catch (error) {
      if (!stop.signal.aborted && !composeProject) {
        console.log(JSON.stringify({ at: new Date().toISOString(), status: null,
          elapsedMs: Math.round(performance.now() - started) }));
      }
    }
    if (Date.now() - startedAt >= 5000) flush(Date.now());
    if (!stop.signal.aborted) {
      await sleep(Math.max(0, 1000 - (performance.now() - started)), undefined, { signal: stop.signal });
    }
  }
} catch (error) {
  if (!stop.signal.aborted) throw error;
} finally {
  flush(Date.now());
  process.stdin.pause();
}
