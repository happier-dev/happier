const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { context, trace, SpanKind, SpanStatusCode } = require('@opentelemetry/api');
const { NodeSDK } = require('@opentelemetry/sdk-node');
const { BatchSpanProcessor } = require('@opentelemetry/sdk-trace-base');
const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-proto');

const uri = readFileSync(process.env.DATABASE_URL_FILE, 'utf8').trim();
const engine = new URL(uri).protocol === 'mysql:' ? 'mysql' : 'postgresql';
const title = engine === 'mysql' ? 'RailwayMySQLArrivalUnavailable' : 'RailwayPostgresArrivalUnavailable';
const query = 'SELECT marker FROM dbw_shipments WHERE id = 1';
// The existing Railway fixture declares encrypted transport without a provider trust chain.
const ssl = { rejectUnauthorized: false };
const pool = engine === 'mysql'
    ? require('mysql2/promise').createPool({ uri, ssl })
    : new (require('pg').Pool)({ connectionString: uri, ssl });
const read = engine === 'mysql' ? async () => (await pool.query(query))[0] : async () => (await pool.query(query)).rows;

const accepted = new Set();
class ObservedTraceExporter extends OTLPTraceExporter {
    export(records, callback) {
        super.export(records, result => {
            if (result.code === 0) for (const record of records) accepted.add(record.spanContext().traceId);
            callback(result);
        });
    }
}
const processor = new BatchSpanProcessor(new ObservedTraceExporter());
const sdk = new NodeSDK({ spanProcessors: [processor] });
sdk.start();
const tracer = trace.getTracer('dbw-railway-telemetry-fixture');

// Database attributes belong to the query's own client span: on the request span they make it a query, not an endpoint.
async function measuredRead(request) {
    const span = tracer.startSpan('SELECT dbw_shipments', { kind: SpanKind.CLIENT,
        attributes: { 'db.system.name': engine, 'db.operation.name': 'SELECT', 'db.query.text': query } },
    trace.setSpan(context.active(), request));
    try { return await read(); }
    finally { span.end(); }
}

const browser = `
const engine = location.pathname.split('/')[1];
const title = ${JSON.stringify(title)};
window.addEventListener('error', async event => {
    if (event.error?.message !== title) return;
    const response = await fetch('/' + engine + '/browser-error', { method: 'POST' });
    document.querySelector('#receipt').textContent = response.ok ? 'Exception recorded' : 'Exception delivery failed';
});
document.querySelector('button').addEventListener('click', () => { throw new Error(title); });
fetch('/' + engine + '/shipments').then(response => response.json()).then(data => {
    document.querySelector('#shipment').textContent = data.rows[0].marker;
});`;

createServer(async (request, response) => {
    const path = new URL(request.url, 'http://fixture').pathname;
    if (path === '/health') { response.end('ready'); return; }
    if (path === '/fixture-browser.js') {
        response.setHeader('content-type', 'application/javascript');
        response.end(browser);
        return;
    }
    if (path === `/${engine}/`) {
        response.setHeader('content-type', 'text/html');
        response.end('<!doctype html><meta charset="utf-8"><title>Railway shipments</title><p id="shipment"></p>'
            + '<button>Refresh arrivals</button><p role="status" id="receipt"></p><script src="/fixture-browser.js"></script>');
        return;
    }
    const failed = request.method === 'POST' && path === `/${engine}/browser-error`;
    if (!failed && (request.method !== 'GET' || ![`/${engine}/shipments`, `/${engine}/key-flow`].includes(path))) {
        response.writeHead(404).end();
        return;
    }
    const method = failed ? 'POST' : 'GET';
    const span = tracer.startSpan(`${method} ${path}`, { kind: SpanKind.SERVER,
        attributes: { 'http.request.method': method, 'http.route': path } });
    const { traceId } = span.spanContext();
    try {
        const rows = await measuredRead(span);
        if (failed) {
            span.recordException(new Error(title));
            span.setStatus({ code: SpanStatusCode.ERROR });
        }
        span.setAttribute('http.response.status_code', failed ? 503 : 200);
        span.end();
        await processor.forceFlush();
        const delivered = accepted.delete(traceId);
        if (failed) response.writeHead(delivered ? 204 : 503).end();
        else {
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify({ rows, telemetry: { accepted: delivered, traceId } }));
        }
    } catch (error) {
        span.end();
        console.error(`fixture action ${path.split('/').at(-1)} for ${engine} failed (${error.code ?? error.name})`);
        response.writeHead(503).end();
    }
}).listen(3000, '0.0.0.0');
