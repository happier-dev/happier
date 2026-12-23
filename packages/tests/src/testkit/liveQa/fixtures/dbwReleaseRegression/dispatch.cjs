const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL_FILE
    ? readFileSync(process.env.DATABASE_URL_FILE, 'utf8').trim()
    : process.env.DATABASE_URL;
const shipments = new Pool({ connectionString });
const attributes = (values) => Object.entries(values).map(([key, value]) => ({
    key, value: typeof value === 'string' ? { stringValue: value } : { intValue: String(value) },
}));
const identifier = (bytes) => randomBytes(bytes).toString('hex');

async function sendTrace(route, failures = {}) {
    const base = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '').replace(/\/$/, '');
    const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? (base && `${base}/v1/traces`);
    if (!endpoint) return false;
    const headers = { 'content-type': 'application/json' };
    for (const binding of (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '').split(',')) {
        const index = binding.indexOf('=');
        if (index > 0) headers[binding.slice(0, index).trim()] = decodeURIComponent(binding.slice(index + 1).trim());
    }
    const traceId = identifier(16);
    const spanId = identifier(8);
    const end = BigInt(Date.now()) * 1_000_000n;
    const start = end - BigInt(failures.slow ? 850_000_000 : 43_000_000);
    const timing = { startTimeUnixNano: String(start), endTimeUnixNano: String(end) };
    const exception = 'DispatchETAUnavailable';
    const request = {
        traceId, spanId, name: `GET ${route}`, kind: 2, ...timing, status: { code: failures.browser ? 2 : 1 },
        attributes: attributes({ 'http.request.method': 'GET', 'http.route': route, 'http.response.status_code': failures.browser ? 500 : 200 }),
    };
    if (failures.browser) request.events = [{ name: 'exception', timeUnixNano: String(end), attributes: attributes({
        'exception.type': exception, 'exception.message': exception,
        'exception.stacktrace': `${exception}\n    at refreshEstimate (/dispatch.js:9:15)`,
        'exception.escaped': 'true',
    }) }];
    const estimate = { traceId, spanId: identifier(8), parentSpanId: spanId, name: 'Summarize arrival estimate', kind: 3, ...timing,
        attributes: attributes({ 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'openai',
            'gen_ai.request.model': 'gpt-4o-mini', 'gen_ai.usage.input_tokens': 132, 'gen_ai.usage.output_tokens': 41 }) };
    const payload = { resourceSpans: [{ resource: { attributes: attributes({ 'service.name': 'harbor-dispatch' }) },
        scopeSpans: [{ scope: { name: failures.browser ? 'app.browser.errors' : 'harbor-dispatch' }, spans: [request, estimate] }] }] };
    try {
        const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify(payload) });
        await response.arrayBuffer();
        return response.ok;
    } catch { return false; }
}

createServer(async (req, res) => {
    const route = new URL(req.url, 'http://localhost').pathname;
    if (req.method === 'GET' && route === '/health') { res.end('ready'); return; }
    if (req.method === 'GET' && route === '/shipments') {
        try {
            const result = await shipments.query('SELECT tracking_code, destination, status FROM public.shipments ORDER BY id');
            res.setHeader('content-type', 'application/json');
            res.end(JSON.stringify({ shipments: result.rows }));
            void sendTrace('/shipments');
        } catch { res.writeHead(503).end(); }
        return;
    }
    res.writeHead(404).end();
}).listen(3000, '0.0.0.0');
