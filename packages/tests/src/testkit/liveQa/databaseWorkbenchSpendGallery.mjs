import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { withDatabaseWorkbenchTelemetryFixture } from './databaseWorkbench.telemetryFixture.mjs';

const prices = {
    'gpt-4o': { kind: 'rates', inputUsdPerMillion: 2.5, outputUsdPerMillion: 10 },
    'gpt-4o-mini': { kind: 'rates', inputUsdPerMillion: 0.15, outputUsdPerMillion: 0.6 },
};

/** Runs inside the deployed workload, where the real deployment bound its collector address and key. */
async function sendModelCalls() {
    const { randomBytes } = await import('node:crypto');
    const text = (key, stringValue) => ({ key, value: { stringValue } });
    const count = (key, value) => ({ key, value: { intValue: String(value) } });
    const id = bytes => randomBytes(bytes).toString('hex');
    const nanos = milliseconds => (BigInt(Math.round(milliseconds)) * 1_000_000n).toString();
    const now = Date.now();
    const spans = [];
    for (const [route, model, calls, input, output] of [
        ['/invoices/:id/summary', 'gpt-4o', 24, 11800, 760], ['/support/reply', 'gpt-4o-mini', 60, 3200, 410],
    ]) {
        for (let index = 0; index < calls; index++) {
            const started = now - 2_000 - index * (540_000 / calls);
            const traceId = id(16);
            const request = { traceId, spanId: id(8), name: `POST ${route}`, kind: 2, startTimeUnixNano: nanos(started - 900),
                endTimeUnixNano: nanos(started), attributes: [text('http.request.method', 'POST'), text('http.route', route),
                    count('http.response.status_code', 200)] };
            spans.push(request, { traceId, spanId: id(8), parentSpanId: request.spanId, name: `chat ${model}`, kind: 3,
                startTimeUnixNano: nanos(started - 800), endTimeUnixNano: nanos(started - 50), attributes: [
                    text('gen_ai.provider.name', 'openai'), text('gen_ai.operation.name', 'chat'), text('gen_ai.response.model', model),
                    count('gen_ai.usage.input_tokens', input + index * 13), count('gen_ai.usage.output_tokens', output + index * 3),
                    ...['cache_read.input', 'cache_creation.input', 'reasoning.output'].map(kind => count(`gen_ai.usage.${kind}_tokens`, 0)),
                ] });
        }
    }
    const exact = process.env.OTEL_EXPORTER_OTLP_TRACES_ENDPOINT;
    const endpoint = new URL(exact ?? process.env.OTEL_EXPORTER_OTLP_ENDPOINT);
    if (!exact) endpoint.pathname = endpoint.pathname.replace(/\/$/u, '') + '/v1/traces';
    const headers = { 'content-type': 'application/json' };
    for (const pair of (process.env.OTEL_EXPORTER_OTLP_TRACES_HEADERS ?? process.env.OTEL_EXPORTER_OTLP_HEADERS ?? '').split(',')) {
        const split = pair.indexOf('=');
        if (split > 0) headers[pair.slice(0, split).trim()] = decodeURIComponent(pair.slice(split + 1).trim());
    }
    const response = await fetch(endpoint, { method: 'POST', headers, redirect: 'error', body: JSON.stringify({ resourceSpans: [{
        resource: { attributes: [text('service.name', 'billing-api'), text('service.version', '1.42.0'),
            text('service.instance.id', process.env.HOSTNAME ?? id(8))] }, scopeSpans: [{ spans }] }] }) });
    const rejected = Number((await response.json()).partialSuccess?.rejectedSpans ?? 0);
    if (response.status !== 200 || rejected) throw new Error(`Collector answered ${response.status}, ${rejected} spans rejected`);
}

function runInWorkload(container) {
    return new Promise((resolve, reject) => {
        const child = spawn('docker', ['exec', '-i', container, 'node', '--input-type=module', '-'], { stdio: ['pipe', 'ignore', 'pipe'] });
        let errors = '';
        child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
        child.once('error', reject);
        child.once('close', code => code === 0 ? resolve() : reject(new Error(`Model calls were not recorded: ${errors.slice(-400)}`)));
        child.stdin.end(`${sendModelCalls}\nawait sendModelCalls();\n`);
    });
}

/** Telemetry → LLM calls of a deployed app, with its own recorded calls and the person's own prices. */
export async function captureDatabaseWorkbenchSpend(resources, { mountedFrames, report }) {
    const unwrap = value => value?.liveExecution?.result ?? value?.execution?.result ?? value?.value ?? value?.result ?? value;
    const action = async (...args) => unwrap(await resources.action(...args));
    await withDatabaseWorkbenchTelemetryFixture({ ...resources, action }, { label: 'Spend', report, appLlmCost: true },
        async ({ sourceId, environmentId, container }) => {
            await runInWorkload(container);
            await action('settings.set', { anchor: 'usage.modelPrices', value: prices }, { onMachine: false, change: true });
            await mountedFrames(({ page, open, frames }) => frames.scene(page, 'deployment-cost', async () => {
                await open(`/deployments/${encodeURIComponent(sourceId)}`, { deploymentEnvironment: environmentId });
                const id = testId => page.getByTestId(testId).filter({ visible: true }).last();
                await id('project-deployments.environment.tab:telemetry').click();
                const calls = id('project-deployments.telemetry.tab:llmCalls');
                const more = id('project-deployments.telemetry.tab.more');
                await calls.or(more).first().waitFor();
                if (!await calls.isVisible()) await more.click();
                await calls.or(page.getByText('LLM calls', { exact: true }).filter({ visible: true })).last().click();
                const cost = id('project-deployments.telemetry.llm.costFacts').getByText(/\$\s?0\.[1-9]|\$\s?[1-9]/u).filter({ visible: true }).first();
                await cost.waitFor();
                await id('project-deployments.telemetry.llm.daily').getByText(/gpt-4o/iu).filter({ visible: true }).first().waitFor();
                const amount = await cost.innerText();
                assert.ok(amount);
                return { anchor: cost, observed: { amount } };
            }));
        });
}
