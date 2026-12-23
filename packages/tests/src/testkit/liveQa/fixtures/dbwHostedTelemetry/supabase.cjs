const { readFileSync } = require('node:fs');
const { createServer } = require('node:http');
const { randomBytes } = require('node:crypto');
const { setTimeout: delay } = require('node:timers/promises');
const { Pool } = require('pg');
const postgres = new Pool({ connectionString:readFileSync(process.env.DATABASE_URL_FILE, 'utf8').trim(), ssl:{ ca:"-----BEGIN CERTIFICATE-----\nMIIDxDCCAqygAwIBAgIUbLxMod62P2ktCiAkxnKJwtE9VPYwDQYJKoZIhvcNAQEL\nBQAwazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5l\ndyBDYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJh\nc2UgUm9vdCAyMDIxIENBMB4XDTIxMDQyODEwNTY1M1oXDTMxMDQyNjEwNTY1M1ow\nazELMAkGA1UEBhMCVVMxEDAOBgNVBAgMB0RlbHdhcmUxEzARBgNVBAcMCk5ldyBD\nYXN0bGUxFTATBgNVBAoMDFN1cGFiYXNlIEluYzEeMBwGA1UEAwwVU3VwYWJhc2Ug\nUm9vdCAyMDIxIENBMIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEAqQXW\nQyHOB+qR2GJobCq/CBmQ40G0oDmCC3mzVnn8sv4XNeWtE5XcEL0uVih7Jo4Dkx1Q\nDmGHBH1zDfgs2qXiLb6xpw/CKQPypZW1JssOTMIfQppNQ87K75Ya0p25Y3ePS2t2\nGtvHxNjUV6kjOZjEn2yWEcBdpOVCUYBVFBNMB4YBHkNRDa/+S4uywAoaTWnCJLUi\ncvTlHmMw6xSQQn1UfRQHk50DMCEJ7Cy1RxrZJrkXXRP3LqQL2ijJ6F4yMfh+Gyb4\nO4XajoVj/+R4GwywKYrrS8PrSNtwxr5StlQO8zIQUSMiq26wM8mgELFlS/32Uclt\nNaQ1xBRizkzpZct9DwIDAQABo2AwXjALBgNVHQ8EBAMCAQYwHQYDVR0OBBYEFKjX\nuXY32CztkhImng4yJNUtaUYsMB8GA1UdIwQYMBaAFKjXuXY32CztkhImng4yJNUt\naUYsMA8GA1UdEwEB/wQFMAMBAf8wDQYJKoZIhvcNAQELBQADggEBAB8spzNn+4VU\ntVxbdMaX+39Z50sc7uATmus16jmmHjhIHz+l/9GlJ5KqAMOx26mPZgfzG7oneL2b\nVW+WgYUkTT3XEPFWnTp2RJwQao8/tYPXWEJDc0WVQHrpmnWOFKU/d3MqBgBm5y+6\njB81TU/RG2rVerPDWP+1MMcNNy0491CTL5XQZ7JfDJJ9CCmXSdtTl4uUQnSuv/Qx\nCea13BX2ZgJc7Au30vihLhub52De4P/4gonKsNHYdbWjg7OWKwNv/zitGDVDB9Y2\nCMTyZKG3XEu5Ghl1LEnI3QmEKsqaCLv12BnVjbkSeZsMnevJPs1Ye6TjjJwdik5P\no/bKiIz+Fq8=\n-----END CERTIFICATE-----", rejectUnauthorized:true } });
const query = 'SELECT label AS marker FROM public.dbw_invoices WHERE id=$1';
const engines = { postgresql: {
    read: async () => (await postgres.query(query, [2])).rows,
} };
const attributes = values => Object.entries(values).map(([key, value]) => ({
    key,
    value: typeof value === 'string' ? { stringValue: value } : { intValue: String(value) },
}));
const id = bytes => randomBytes(bytes).toString('hex');
const clock = () => BigInt(Date.now()) * 1_000_000n;
const options = { postgresql: { issue: 'SupabaseArrivalUnavailable1218', model: 'supabase-1218-estimator' } };

async function report({ engine, route, start, end, failed, alternate }) {
    const base = (process.env.OTEL_EXPORTER_OTLP_ENDPOINT ?? '').replace(/\/$/, '');
    const endpoint = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT ?? (base && `${base}/v1/traces`);
    if (!endpoint) return { accepted: false };
    const headers = { 'content-type': 'application/json' };
    for (const binding of (process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '').split(',')) {
        const index = binding.indexOf('=');
        if (index > 0) headers[binding.slice(0, index).trim()] = decodeURIComponent(binding.slice(index + 1).trim());
    }
    const { issue, model } = options[engine];
    const traceId = id(16);
    const spanId = id(8);
    const timing = { startTimeUnixNano: String(start), endTimeUnixNano: String(end) };
    const request = {
        traceId, spanId, name: `GET ${route}`, kind: 2, ...timing, status: { code: failed ? 2 : 1 },
        attributes: attributes({ 'http.request.method': 'GET', 'http.route': route, 'http.response.status_code': failed ? 503 : 200 }),
    };
    if (failed) request.events = [{ name: 'exception', timeUnixNano: String(end), attributes: attributes({
        'exception.type': issue, 'exception.message': issue,
        'exception.stacktrace': `${issue}\n    at refreshArrival (/fixture-browser.js:8:23)`,
        'exception.escaped': 'true',
    }) }];
    const child = {
        traceId, spanId: id(8), parentSpanId: spanId, name: `Estimate ${engine} arrival`, kind: 3, ...timing,
        attributes: attributes({ 'gen_ai.operation.name': 'chat', 'gen_ai.provider.name': 'openai',
            'gen_ai.request.model': alternate ? 'supabase-1218-control' : model, 'gen_ai.usage.input_tokens': 100, 'gen_ai.usage.output_tokens': 30,
            'gen_ai.usage.cache_read.input_tokens': 0, 'gen_ai.usage.cache_creation.input_tokens': 0,
            'gen_ai.usage.reasoning.output_tokens': 0 }),
    };
    const database = {
        traceId, spanId: id(8), parentSpanId: spanId, name: 'SELECT dbw_invoices', kind: 3, ...timing,
        attributes: attributes({ 'db.system.name': 'postgresql', 'db.namespace': 'postgres',
            'db.operation.name': 'SELECT', 'db.query.text': query, 'db.query.parameter.1': 'supabase-1218-owned-marker' }),
    };
    const resource = { attributes: attributes({ 'service.name': `supabase-qa-1218-${engine}`, 'service.version': '1.0.0' }) };
    try {
        const response = await fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({
            resourceSpans: [{ resource, scopeSpans: [{ scope: { name: 'dbw-supabase-1218-disposable' }, spans: failed ? [request] : [request, database, child] }] }],
        }) });
        await response.arrayBuffer();
        return { accepted: response.ok, traceId };
    } catch { return { accepted: false }; }
}

function page(engine) {
    return `<!doctype html><meta charset="utf-8"><title>Supabase 1218 dispatch</title>
<h1>Supabase 1218 dispatch</h1><p id="shipment"></p><button id="refresh">Refresh arrivals</button>
<p role="status" id="status"></p><script src="/fixture-browser.js"></script>`;
}

const script = `
const engine = window.location.pathname.split('/')[1];
const names = ${JSON.stringify(Object.fromEntries(Object.entries(options).map(([engine, value]) => [engine, value.issue])))};
addEventListener('error', event => {
    if (event.error?.name !== names[engine]) return;
    fetch('/' + engine + '/browser-error', { method: 'POST' }).then(response => {
        document.querySelector('#status').textContent = response.ok ? 'Exception recorded' : 'Exception delivery failed';
    });
});
document.querySelector('#refresh').addEventListener('click', () => {
    const error = new Error(names[engine]);
    error.name = names[engine];
    throw error;
});
fetch('/' + engine + '/shipments').then(response => response.json()).then(data => {
    document.querySelector('#shipment').textContent = data.rows[0].marker;
});`;

function json(res, body) {
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
}

createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname === '/health') { res.end('ready'); return; }
    if (url.pathname === '/fixture-browser.js') {
        res.setHeader('content-type', 'application/javascript');
        res.end(script);
        return;
    }
    const [, engine, action] = url.pathname.split('/');
    if (!Object.hasOwn(engines, engine)) { res.writeHead(404).end(); return; }
    if (!action) { res.setHeader('content-type', 'text/html'); res.end(page(engine)); return; }
    try {
        const store = engines[engine];
        if (req.method === 'GET' && ['shipments', 'key-flow'].includes(action)) {
            const start = clock();
            const rows = await store.read();
            const slow = url.searchParams.get('slow');
            if (slow === 'strong') await delay(2500);
            else if (slow === 'yes') await delay(240);
            const telemetry = await report({ engine, route: url.pathname, start, end: clock(), alternate: url.searchParams.has('alternate') });
            json(res, { engine, rows, telemetry });
            return;
        }
        if (req.method === 'POST' && action === 'browser-error') {
            const start = clock();
            await store.read();
            const telemetry = await report({ engine, route: `/${engine}/arrival`, start, end: clock(), failed: true });
            res.writeHead(telemetry.accepted ? 204 : 503).end();
            return;
        }
    } catch (error) {
        console.error(`fixture action ${action} for ${engine} failed (${error.code ?? error.name})`);
        res.writeHead(503).end();
        return;
    }
    res.writeHead(404).end();
}).listen(3000, '0.0.0.0');
