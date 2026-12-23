import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { chromium, expect } from '@playwright/test';
import {
    buildAccountStoredContentCompatibilityHttpHeadersV1,
    CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION,
} from '@happier-dev/protocol/clientCompatibility/accountStoredContentCompatibilityV1';
import { normalizeUsageQuery, usageQueryToAnalyticsRequest } from '@happier-dev/protocol/inputs/usageQuery';
import {
    UsageAnalyticsQueryBatchRequestSchema, UsageAnalyticsQueryRequestSchema, UsageEventIngestRequestSchema,
} from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { formatTokenCount } from '@happier-dev/protocol/usage/usageFormatting';
import { withLiveUsageAccount } from '../../../src/testkit/liveQa/usageLiveAccount.mjs';
import { buildAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/buildAuthBootstrapStorageSnapshot.ts';
import { gotoDomContentLoadedWithRetries, waitForAuthenticatedRouteUi } from '../../../src/testkit/uiE2e/pageNavigation.ts';
import { installAuthBootstrapStorageSnapshot } from '../../../src/testkit/uiE2e/readLegacyAuthSecretFromLocalStorage.ts';

const { values } = parseArgs({ options: {
    'bed-url': { type: 'string' }, 'app-url': { type: 'string' }, 'app-revision': { type: 'string' }, 'cdp-url': { type: 'string' },
} });

function originUrl(value) {
    const url = new URL(value);
    assert.equal(url.href, `${url.origin}/`);
    return url;
}

const home = originUrl(values['bed-url']);
assert.equal(home.protocol, 'https:');
const app = originUrl(values['app-url'] ?? home.href);
assert(['https:', 'http:'].includes(app.protocol), 'Use the approved QA App origin');
assert.match(values['app-revision'], /^[a-f0-9]{40}$/u);
const cdp = originUrl(values['cdp-url']);
assert(cdp.protocol === 'http:' && cdp.hostname === '127.0.0.1' && cdp.port,
    'Use a loopback CDP endpoint from the managed QA browser');
const emit = (step, facts = {}) => console.log(JSON.stringify({ step, ...facts }));

await withLiveUsageAccount({
    app, home, label: 'live-usage-pinned-widgets', emit, prepareDaemon: async () => ({}),
}, async ({ auth, accountId, serverId, machineId, act }) => {
    const layoutId = randomUUID();
    const area = { serverId, accountId, owner: { kind: 'corePage', pageId: 'usage', area: 'main' } };
    const surface = { ...area, owner: { ...area.owner, layoutId } };
    await act('widgets.area.layout.create', { surface: area, layoutId, name: 'Disposable pinned periods' }, true);
    const catalog = await act('widgets.catalog.list', { surface });
    const descriptor = catalog.entries?.find(row => row.definition.kind === 'builtin' && row.definition.id === 'usage_period_summary');
    assert.equal(descriptor?.availability, 'available');

    const now = Date.now();
    const pins = [13, 29].map((total, index) => {
        const observedAt = now - (index + 2) * 86_400_000;
        return { total, observedAt, project: randomUUID(), period: { startMs: observedAt - 60_000, endMs: observedAt + 60_000 } };
    });
    const events = pins.map(({ observedAt, project, total }) => UsageEventIngestRequestSchema.parse({
        subject: { kind: 'native', machineId, agent: { pluginId: 'happier.agent.codex', localId: 'codex' },
            sourceRootKey: randomUUID(), nativeSessionKey: randomUUID() },
        observedAt, agentId: 'codex', source: 'signed-qa-project-batch', scope: 'turn_delta',
        projectKey: project, externalKey: randomUUID(), isCumulative: false,
        tokens: { input: total, output: 0, reasoning: 0, cacheRead: 0, cacheWrite: 0, total },
        cost: { reportedUsd: null, estimatedUsd: null, currency: 'USD', costSource: 'none' },
    }));
    const headers = buildAccountStoredContentCompatibilityHttpHeadersV1(CURRENT_ACCOUNT_STORED_CONTENT_COMPATIBILITY_DECLARATION);
    const signedPost = async (path, body) => {
        const response = await fetch(new URL(path, home), { method: 'POST', redirect: 'error',
            headers: { ...headers, authorization: `Bearer ${auth.token}`, 'content-type': 'application/json' },
            body: JSON.stringify(body) });
        assert.equal(response.status, 200);
        return response.json();
    };
    assert.equal((await signedPost('/v2/usage-events/batch', { events })).acknowledgedCount, events.length);
    const signedTotals = await Promise.all(pins.map(async ({ period, project, total }) => {
        const query = usageQueryToAnalyticsRequest(normalizeUsageQuery({ period, projects: [project], metric: 'tokens' }), now);
        const result = await signedPost('/v2/usage/query', query);
        assert.equal(result.totals?.tokens?.total, total, 'The independent signed total must match each pin');
        return result.totals.tokens.total;
    }));

    const placed = [];
    for (const pin of [pins[0], pins[1], pins[0]]) {
        const id = randomUUID();
        const fields = { period: pin.period, projects: [pin.project], agents: [], machines: [], sources: [],
            session: null, costBasis: 'auto', metric: 'tokens', breakdown: [] };
        const bindings = Object.fromEntries(descriptor.fields.filter(({ path }) => Object.hasOwn(fields, path))
            .map(({ path }) => [path, { kind: 'value', value: fields[path] }]));
        await act('widgets.item.add', { surface, instance: { v: 1, id, definition: descriptor.definition, bindings } }, true);
        placed.push({ id, total: pin.total });
    }

    const browser = await chromium.connectOverCDP(cdp.href);
    try {
        const context = await browser.newContext({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
        try {
            const page = await context.newPage();
            const storageScope = `usage-pins-${randomUUID()}`;
            await installAuthBootstrapStorageSnapshot(page, buildAuthBootstrapStorageSnapshot({
                serverUrl: home.origin, serverIdentityId: serverId, auth, mode: 'dataKey', storageScope,
            }));
            const profile = page.waitForResponse(response => {
                const url = new URL(response.url());
                return url.origin === home.origin && url.pathname === '/v1/account/profile' && response.status() === 200;
            }, { timeout: 120_000 });
            void profile.catch(() => undefined);
            const observed = [];
            const pinIndex = query => pins.findIndex(pin => query.filters?.projectKeys?.includes(pin.project)
                && query.dateRange?.startMs === pin.period.startMs && query.dateRange?.endMs === pin.period.endMs);
            const observe = request => {
                if (request.method() !== 'POST') return;
                const url = new URL(request.url());
                if (url.origin !== home.origin) return;
                if (url.pathname === '/v2/usage/query-batch') {
                    const batch = UsageAnalyticsQueryBatchRequestSchema.safeParse(request.postDataJSON());
                    if (batch.success) {
                        const matches = batch.data.queries.map(pinIndex).filter(index => index >= 0);
                        if (matches.length) observed.push({ batch: true, matches: matches.sort() });
                    }
                } else if (url.pathname === '/v2/usage/query') {
                    const single = UsageAnalyticsQueryRequestSchema.safeParse(request.postDataJSON());
                    if (single.success && pinIndex(single.data) >= 0) observed.push({ batch: false, matches: [pinIndex(single.data)] });
                }
            };
            page.on('request', observe);
            const url = new URL('/settings/usage', app);
            url.search = new URLSearchParams({ server: home.href, happier_hmr: '0',
                happier_storage_scope: storageScope, layoutId, metric: 'tokens' });
            await gotoDomContentLoadedWithRetries(page, url.href);
            await waitForAuthenticatedRouteUi({ page, targetUrl: url.href,
                expectedPathname: '/settings/usage', requiredTestIds: ['usage-page.header', 'usage-views'] });
            assert((await (await profile).json()).id === accountId, 'The mounted App must open the disposable Account');
            for (const { id, total } of placed) {
                await expect(page.getByTestId(`usage-area.widget.${id}.body`))
                    .toContainText(formatTokenCount(total, 'en-US'), { timeout: 45_000 });
            }
            page.off('request', observe);
            emit('mounted_pins_request_census', { widgets: placed.length, signedTotals, observed, appRevision: values['app-revision'] });
            assert.deepEqual(observed, [{ batch: true, matches: [0, 1] }], 'The two distinct pins and one alias must share one request');
        } finally {
            await context.close();
        }
    } finally {
        await browser.close();
    }
});
