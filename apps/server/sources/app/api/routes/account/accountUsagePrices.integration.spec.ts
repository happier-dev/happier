import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { Response as HttpResponse, fetch as httpFetch } from 'undici';
import { bundledUsageModelPriceCatalog } from '@happier-dev/protocol';
import { UsageAnalyticsQueryBatchResponseSchema } from '@happier-dev/protocol/usage/usageAnalyticsContracts';
import { UsageModelPriceCatalogSchema } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { setHomeSettings } from '@/app/home/settings/homeSettings';
import { USAGE_MODEL_PRICE_CACHE_KEY as cacheKey } from '@/app/usage/usageModelPriceCatalog';
import { seedCountedUsageEvents } from '@/app/usage/counted/usageCount.testkit';
import { settleUsageCount } from '@/app/usage/counted/usageCount';
import { db } from '@/storage/db';
import { observeSqliteRequests } from '@/testkit/observeSqliteRequests';
import { createLightSqliteHarness, type LightSqliteHarness } from '@/testkit/lightSqliteHarness';
import { withAuthenticatedTestApp } from '../../testkit/sqliteFastify';
import { registerAccountUsageRoutes } from './registerAccountUsageRoutes';

// HTTP and DNS are genuine system boundaries; catalog parsing, network policy and storage stay real.
vi.mock('undici', async (importOriginal) => ({ ...await importOriginal<typeof import('undici')>(), fetch: vi.fn() }));
vi.mock('node:dns/promises', () => ({ lookup: vi.fn(async () => [{ address: '185.199.108.133', family: 4 }]) }));

const rawCatalog = { 'catalog-model': { mode: 'chat', input_cost_per_token: 0.000002, output_cost_per_token: 0.000004 } };

describe('Account Usage public model prices', () => {
    let harness: LightSqliteHarness;
    beforeAll(async () => { harness = await createLightSqliteHarness({ tempDirPrefix: 'happier-price-catalog-', initAuth: false, initEncrypt: true }); }, 120_000);
    afterAll(async () => { await harness.close(); });
    afterEach(async () => {
        harness.resetEnv();
        vi.mocked(httpFetch).mockReset();
        await harness.resetDbTables([() => db.simpleCache.deleteMany(), () => db.homeAdministrationEvent.deleteMany(),
            () => db.homeSettings.deleteMany(), () => db.usageEvent.deleteMany(), () => db.session.deleteMany(),
            () => db.account.deleteMany()]);
    });

    it('reads bundled prices without an outbound effect and obeys the server fetch-disabled setting on Refresh', async () => {
        const account = await db.account.create({ data: { publicKey: 'price-disabled' } });
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'false';
        await db.simpleCache.create({ data: { key: cacheKey, value: JSON.stringify({
            ...bundledUsageModelPriceCatalog, models: { 'cached-only-model': { inputUsdPerMillion: 123, outputUsdPerMillion: 123 } },
            provenance: { ...bundledUsageModelPriceCatalog.provenance, origin: 'fetched', revision: 'cached-only' },
        }) } });
        vi.mocked(httpFetch).mockRejectedValue(new Error('Unexpected outbound request'));
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const initial = await app.inject({ method: 'GET', url: '/v1/account/usage/prices', headers });
            expect(initial.statusCode).toBe(200);
            expect(initial.json().models).toEqual(bundledUsageModelPriceCatalog.models);
            expect(initial.json().provenance).toMatchObject({ origin: 'bundled', fetchStatus: 'disabled' });
            const disabled = await app.inject({ method: 'POST', url: '/v1/account/usage/prices/refresh', headers, payload: {} });
            expect(disabled.statusCode).toBe(200);
            expect(disabled.json().provenance).toMatchObject({ origin: 'bundled', fetchStatus: 'disabled' });
            expect(httpFetch).not.toHaveBeenCalled();
            expect(JSON.parse((await db.simpleCache.findUniqueOrThrow({ where: { key: cacheKey } })).value).provenance.revision).toBe('cached-only');
            process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'true';
            const reenabled = await app.inject({ method: 'GET', url: '/v1/account/usage/prices', headers });
            expect(reenabled.json()).toMatchObject({ models: { 'cached-only-model': { inputUsdPerMillion: 123 } },
                provenance: { origin: 'cached', fetchStatus: 'ready', revision: 'cached-only' } });
            expect(httpFetch).not.toHaveBeenCalled();
        });
    });

    it('uses the prices Happier brings once they are newer than the last Refresh', async () => {
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'true';
        const account = await db.account.create({ data: { publicKey: 'price-older-refresh' } });
        await db.simpleCache.create({ data: { key: cacheKey, value: JSON.stringify({
            ...bundledUsageModelPriceCatalog, models: { 'catalog-model': { inputUsdPerMillion: 1, outputUsdPerMillion: 1 } },
            provenance: { ...bundledUsageModelPriceCatalog.provenance, origin: 'fetched', revision: 'older-refresh',
                asOfMs: bundledUsageModelPriceCatalog.provenance.asOfMs - 1 },
        }) } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const prices = await app.inject({ method: 'GET', url: '/v1/account/usage/prices', headers: { 'x-test-user-id': account.id } });
            expect(prices.json().provenance).toMatchObject({ origin: 'bundled', revision: bundledUsageModelPriceCatalog.provenance.revision });
        });
    });

    it('serves mixed activity and totals with one catalog payload per stored version', async () => {
        process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'true';
        const account = await db.account.create({ data: { publicKey: 'price-version-query', encryptionMode: 'plain' } });
        const session = await db.session.create({ data: { accountId: account.id, tag: 'price-version-query',
            encryptionMode: 'plain', metadata: '{}' } });
        const startMs = Date.UTC(2026, 0, 1);
        const nextDayMs = Date.UTC(2026, 0, 2);
        for (const [at, tokens] of [[startMs + 1, 1_000_000], [nextDayMs + 1, 17]] as const) {
            await seedCountedUsageEvents({ data: { accountId: account.id, sessionId: session.id,
                observedAt: new Date(at), agentId: 'codex', modelId: 'catalog-model',
                source: 'runtime', scope: 'turn_delta', isCumulative: false, inputTokens: tokens,
                outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 0,
                totalTokens: tokens, reportedCostUsd: 9, estimatedCostUsd: 7, costSource: 'provider_reported',
                metadata: { usageAccounting: { path: 'runtime', status: 'available', historyComplete: true } } } });
        }

        await settleUsageCount(account.id);

        // A prior Home writer may have been ahead of this Home's clock.
        const initialVersion = new Date(Date.now() + 60_000);
        await db.simpleCache.create({ data: { key: cacheKey, updatedAt: initialVersion, value: JSON.stringify({
            v: 1, models: { 'catalog-model': { inputUsdPerMillion: 2, outputUsdPerMillion: 4 } },
            provenance: { source: 'litellm', origin: 'fetched', asOfMs: Date.now(), revision: 'same-upstream-revision', fetchStatus: 'ready' },
        }) } });

        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const headers = { 'x-test-user-id': account.id };
            const query = async () => {
                let payloadReads = 0;
                let cacheReads = 0;
                const stop = observeSqliteRequests({ after(request, result) {
                    if (request.model !== 'SimpleCache') return;
                    cacheReads++;
                    if (result && typeof result === 'object' && 'value' in result) payloadReads++;
                } });
                try {
                    const response = await app.inject({ method: 'POST', url: '/v2/usage/query-batch', headers, payload: {
                        queries: [
                            { dateRange: { startMs, endMs: nextDayMs }, granularity: 'day', includeActivity: true,
                                activityResolution: 'both', includePriceCatalog: true, costMode: 'api_equivalent' },
                            { dateRange: { startMs: nextDayMs }, granularity: 'day', includeActivity: false,
                                includePriceCatalog: true },
                        ],
                        includeContributions: false, contributionQueries: [],
                    } });
                    expect(response.statusCode).toBe(200);
                    const batch = UsageAnalyticsQueryBatchResponseSchema.parse(response.json());
                    expect(batch.results).toHaveLength(2);
                    const [activitySlice, totalsSlice] = batch.results;
                    if (!activitySlice || !('value' in activitySlice) || !totalsSlice || !('value' in totalsSlice)) {
                        throw new Error('Expected successful activity and totals slices');
                    }
                    expect(activitySlice.value.totals.tokens.total).toBe(1_000_000);
                    expect(activitySlice.value.summary?.accountingCalendar?.value.periodSummary.totals.tokens).toBe(1_000_000);
                    expect(activitySlice.value.totals.cost).toMatchObject({ reportedUsd: 9, estimatedUsd: 7 });
                    expect(totalsSlice.value.totals.tokens.total).toBe(17);
                    expect(totalsSlice.value.summary?.accountingCalendar).toBeUndefined();
                    const inputRate = batch.priceCatalog?.models['catalog-model']?.inputUsdPerMillion;
                    expect(activitySlice.value.totals.cost.apiEquivalentUsd ?? null).toBe(inputRate ?? null);
                    return { inputRate,
                        priceStatus: batch.priceCatalog?.provenance.fetchStatus, cacheReads, payloadReads };
                } finally { stop(); }
            };
            expect.soft(await query()).toEqual({ inputRate: 2, priceStatus: 'ready', cacheReads: 2, payloadReads: 1 });
            expect.soft(await query()).toEqual({ inputRate: 2, priceStatus: 'ready', cacheReads: 1, payloadReads: 0 });

            vi.mocked(httpFetch).mockResolvedValueOnce(new HttpResponse(JSON.stringify({
                'catalog-model': { ...rawCatalog['catalog-model'], input_cost_per_token: 0.000005 },
            }), { status: 200, headers: { etag: 'same-upstream-revision' } }));
            const refreshed = await app.inject({ method: 'POST', url: '/v1/account/usage/prices/refresh', headers, payload: {} });
            expect(refreshed.statusCode).toBe(200);
            const next = await db.simpleCache.findUniqueOrThrow({ where: { key: cacheKey }, select: { updatedAt: true } });
            expect.soft(next.updatedAt.getTime()).toBeGreaterThan(initialVersion.getTime());
            expect.soft(await query()).toEqual({ inputRate: 5, priceStatus: 'ready', cacheReads: 2, payloadReads: 1 });
            expect.soft(await query()).toEqual({ inputRate: 5, priceStatus: 'ready', cacheReads: 1, payloadReads: 0 });

            process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED = 'false';
            expect(await query()).toEqual({ inputRate: undefined, priceStatus: 'disabled', cacheReads: 0, payloadReads: 0 });
        });
    });

    it('applies the Home price switch on the next GET without selecting sealed secrets or governance', async () => {
        const owner = await db.account.create({ data: { publicKey: 'price-flag-owner', homeRole: 'owner', status: 'active' } });
        delete process.env.HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED;
        const writeFlag = (expectedRevision: number, enabled: boolean) => setHomeSettings({
            actorAccountId: owner.id, write: { expectedRevision, values: { HAPPIER_USAGE_MODEL_PRICE_FETCH_ENABLED: enabled },
                ...(expectedRevision === 0 ? { secrets: { HAPPIER_AUTH_EMAIL_SMTP_PASSWORD: { replace: 'smtp-fixture' } } } : {}),
            },
        });
        expect((await writeFlag(0, false)).status).toBe('applied');
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async app => {
            const read = async () => {
                const models: string[] = [];
                let selectsEncryptedSecrets = false;
                const stop = observeSqliteRequests({ before(request) {
                    if (request.model === 'HomeSettings' || request.model === 'HomeGovernancePolicy' || request.model === 'SimpleCache') {
                        models.push(request.model);
                    }
                    if (request.model !== 'HomeSettings') return;
                    const args = request.args as { select?: { encryptedSecrets?: boolean } } | undefined;
                    selectsEncryptedSecrets ||= args?.select === undefined || args.select.encryptedSecrets === true;
                } });
                try {
                    const result = await app.inject({ method: 'GET', url: '/v1/account/usage/prices', headers: { 'x-test-user-id': owner.id } });
                    expect(result.statusCode).toBe(200);
                    return { catalog: UsageModelPriceCatalogSchema.parse(result.json()), models, selectsEncryptedSecrets };
                } finally { stop(); }
            };
            const disabled = await read();
            expect(disabled.catalog.provenance.fetchStatus).toBe('disabled');
            expect.soft(disabled.models).toEqual(['HomeSettings']);
            expect.soft(disabled.selectsEncryptedSecrets).toBe(false);

            expect((await writeFlag(1, true)).status).toBe('applied');
            for (let i = 0; i < 2; i++) {
                const enabled = await read();
                expect(enabled.catalog.provenance.fetchStatus).toBe(bundledUsageModelPriceCatalog.provenance.fetchStatus);
                expect.soft(enabled.models).not.toContain('HomeGovernancePolicy');
                expect.soft(enabled.models.length).toBeLessThanOrEqual(2);
                expect.soft(enabled.selectsEncryptedSecrets).toBe(false);
            }
            expect(httpFetch).not.toHaveBeenCalled();
        });
    });

    it('falls back with error provenance for HTTP, network and invalid-file failures, then recovers and preserves cached prices', async () => {
        const account = await db.account.create({ data: { publicKey: 'price-recovery' } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const refresh = () => app.inject({ method: 'POST', url: '/v1/account/usage/prices/refresh', headers, payload: {} });
            for (const failure of ['http', 'network', 'invalid'] as const) {
                if (failure === 'network') vi.mocked(httpFetch).mockRejectedValueOnce(new Error('network failure'));
                else vi.mocked(httpFetch).mockResolvedValueOnce(new HttpResponse(failure === 'http' ? '{}' : '{"garbage":true}', { status: failure === 'http' ? 503 : 200 }));
                const result = await refresh();
                expect(result.statusCode).toBe(200);
                expect(result.json().provenance).toMatchObject({ origin: 'bundled', fetchStatus: 'error' });
                expect(result.json().provenance.errorCode).toBe(failure === 'http' ? 'http_503' : failure === 'network' ? 'outbound_transport_failed' : 'invalid_catalog');
            }
            const malformed = { mode: 'chat', input_cost_per_token: -1, output_cost_per_token: 1 };
            vi.mocked(httpFetch).mockResolvedValueOnce(new HttpResponse(JSON.stringify({ ...rawCatalog, malformed }), { status: 200, headers: { etag: 'catalog-v1' } }));
            const recovered = await refresh();
            expect(recovered.statusCode).toBe(200);
            expect(recovered.json()).toMatchObject({ models: { 'catalog-model': { inputUsdPerMillion: 2, outputUsdPerMillion: 4 } },
                provenance: { origin: 'fetched', fetchStatus: 'ready', revision: 'catalog-v1' } });
            expect(recovered.json().models).not.toHaveProperty('malformed');
            const [url, init] = vi.mocked(httpFetch).mock.calls.at(-1)!;
            expect(String(url)).toBe('https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json');
            expect(init).toMatchObject({ redirect: 'manual' });
            expect(init?.headers).toBeUndefined();
            expect(init?.body).toBeUndefined();
            expect(await db.simpleCache.findUnique({ where: { key: cacheKey } })).not.toBeNull();
            vi.mocked(httpFetch).mockResolvedValueOnce(new HttpResponse(JSON.stringify({ malformed }), { status: 200 }));
            const allInvalid = await refresh();
            expect(allInvalid.json()).toMatchObject({ models: recovered.json().models,
                provenance: { origin: 'cached', fetchStatus: 'error', revision: 'catalog-v1', errorCode: 'invalid_catalog' } });
            vi.mocked(httpFetch).mockRejectedValueOnce(new Error('offline again'));
            const offline = await refresh();
            expect(offline.json()).toMatchObject({ models: recovered.json().models, provenance: { origin: 'cached', fetchStatus: 'error' } });
            const read = await app.inject({ method: 'GET', url: '/v1/account/usage/prices', headers });
            expect(read.json()).toMatchObject({ models: recovered.json().models, provenance: { origin: 'cached', fetchStatus: 'error' } });
        });
    });

    it.each(['failure', 'success'] as const)('keeps the successful catalog when the overlapping %s settles last', async (settlesLast) => {
        const account = await db.account.create({ data: { publicKey: 'price-overlap' } });
        await withAuthenticatedTestApp(registerAccountUsageRoutes, async (app) => {
            const headers = { 'x-test-user-id': account.id };
            const refresh = () => app.inject({ method: 'POST', url: '/v1/account/usage/prices/refresh', headers, payload: {} });
            const response = (revision: string, inputRate: number) => new HttpResponse(JSON.stringify({
                'catalog-model': { ...rawCatalog['catalog-model'], input_cost_per_token: inputRate },
            }), { status: 200, headers: { etag: revision } });
            vi.mocked(httpFetch).mockResolvedValueOnce(response('old', 0.000002));
            const seeded = await refresh();
            expect(seeded.statusCode).toBe(200);
            expect(UsageModelPriceCatalogSchema.parse(seeded.json()).provenance.revision).toBe('old');

            let entered!: () => void;
            let settle!: (result: HttpResponse) => void;
            const enteredFetch = new Promise<void>(resolve => { entered = resolve; });
            const heldResponse = new Promise<HttpResponse>(resolve => { settle = resolve; });
            const failure = new HttpResponse('{}', { status: 503 });
            const success = response('new', 0.000005);
            vi.mocked(httpFetch).mockImplementationOnce(() => {
                entered();
                return heldResponse;
            }).mockResolvedValueOnce(settlesLast === 'failure' ? success : failure);
            const delayed = refresh();
            await enteredFetch;
            try {
                const first = await refresh();
                expect(first.statusCode).toBe(200);
                expect(UsageModelPriceCatalogSchema.parse(first.json()).provenance.revision)
                    .toBe(settlesLast === 'failure' ? 'new' : 'old');
            } finally {
                settle(settlesLast === 'failure' ? failure : success);
            }
            const settled = await delayed;
            const read = await app.inject({ method: 'GET', url: '/v1/account/usage/prices', headers });
            for (const result of [read, settled]) {
                expect(result.statusCode).toBe(200);
                expect(UsageModelPriceCatalogSchema.parse(result.json())).toMatchObject({
                    models: { 'catalog-model': { inputUsdPerMillion: 5 } },
                    provenance: { fetchStatus: 'ready', revision: 'new' },
                });
            }
        });
    });
});
