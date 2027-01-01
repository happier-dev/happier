import { describe, expect, it } from 'vitest';
import { bundledUsageModelPriceCatalog, BUNDLED_USAGE_MODEL_PRICE_REVISION, canonicalUsageModelPriceId, parseLiteLlmModelPriceCatalog, resolveUsageModelPrice, UsageModelPriceOverridesV1Schema } from './usageModelPriceCatalog.js';
import { estimateUsageModelCost, repriceUsageAnalyticsResponse } from './usageCost.js';
import { UsageAnalyticsQueryResponseSchema } from './usageAnalyticsContracts.js';
import { UsageModelPriceCatalogSchema, createLazyRetainedUsageModelPriceCatalog, isRetainedUsageModelPriceCatalog, retainUsageModelPriceCatalog } from './usageModelPriceSchemas.js';
import { projectUsageModelPriceDelivery } from './usageModelPriceDelivery.js';
import { decodePackedUsageModelPriceModels, LITELLM_BUNDLED_SNAPSHOT, packUsageModelPriceSnapshot } from './usageModelPriceSnapshot.js';

describe('canonical model price catalog', () => {
  it('publishes the vendored revision without loading catalog data in projection consumers', () => {
    expect(BUNDLED_USAGE_MODEL_PRICE_REVISION).toBe(bundledUsageModelPriceCatalog.provenance.revision);
  });
  it('publishes the vendored snapshot as a valid catalog without re-parsing it on every load', () => {
    expect(UsageModelPriceCatalogSchema.parse(LITELLM_BUNDLED_SNAPSHOT)).toEqual(LITELLM_BUNDLED_SNAPSHOT);
    expect(bundledUsageModelPriceCatalog.models).toBe(LITELLM_BUNDLED_SNAPSHOT.models);
  });
  it.each(['muse-spark-1.2-contributor', 'muse-spark-1.3-contributor'])(
    'prices the exact Meta API wire identifier %s from the vendor tariff', modelId => {
      const tokens = { total: 15_769, input: 15_754, output: 10, reasoning: 5, cacheRead: 0, cacheWrite: 0 };
      const estimate = estimateUsageModelCost(modelId, tokens, bundledUsageModelPriceCatalog);
      expect(estimate?.price).toMatchObject({ modelId: `meta/${modelId}`, source: 'catalog' });
      expect(estimate?.estimatedUsd).toBeCloseTo(0.0015784, 10);
    },
  );
  it('treats synthetic transcript sentinels as no model while preserving exact real model ids', () => {
    expect(canonicalUsageModelPriceId(' <synthetic> ')).toBeNull();
    expect(canonicalUsageModelPriceId('third-party/MODEL-snapshot')).toBe('third-party/MODEL-snapshot');
    const rates = { kind: 'rates' as const, inputUsdPerMillion: 0, outputUsdPerMillion: 0 };
    expect(resolveUsageModelPrice('<synthetic>', bundledUsageModelPriceCatalog, { '<synthetic>': rates })).toBeNull();
    expect(resolveUsageModelPrice('custom', bundledUsageModelPriceCatalog,
      { custom: { kind: 'map', modelId: '<synthetic>' } })).toBeNull();
    expect(resolveUsageModelPrice('custom', bundledUsageModelPriceCatalog, { custom: rates })?.rates).toEqual(rates);
  });

  it('retains exact vendor and extended-context tariffs before legacy fallback aliases', () => {
    const base = { inputUsdPerMillion: 3, outputUsdPerMillion: 15, provider: 'anthropic' };
    const extended = { ...base, inputUsdPerMillion: 6 };
    const vendor = { ...base, inputUsdPerMillion: 9 };
    const catalog = { ...bundledUsageModelPriceCatalog, models: {
      'claude-sonnet-4-6': base, 'claude-sonnet-4-6[1m]': extended, 'anthropic/claude-sonnet-4-6': vendor,
    } };
    expect(resolveUsageModelPrice('claude-sonnet-4-6[1m]', catalog)?.rates).toEqual(extended);
    expect(resolveUsageModelPrice('anthropic/claude-sonnet-4-6', catalog)?.rates).toEqual(vendor);
    const override = { kind: 'rates' as const, inputUsdPerMillion: 12, outputUsdPerMillion: 15 };
    expect(resolveUsageModelPrice('claude-sonnet-4-6[1m]', catalog,
      { 'claude-sonnet-4-6[1m]': override })?.rates).toEqual(override);
    const fallback = { ...catalog, models: { 'claude-sonnet-4-6': base } };
    expect(resolveUsageModelPrice('claude-sonnet-4-6[1m]', fallback)?.rates).toEqual(base);
    expect(resolveUsageModelPrice('anthropic/claude-sonnet-4-6', fallback)?.rates).toEqual(base);
  });

  it('shares Haiku snapshot and alias overrides when repricing history without changing reported money', () => {
    const alias = 'claude-haiku-4-5';
    const dated = 'claude-haiku-4-5-20251001';
    const rates = { kind: 'rates' as const, inputUsdPerMillion: 20, outputUsdPerMillion: 40 };
    const tokens = { total: 1_000_000, input: 1_000_000, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    const cost = { reportedUsd: 4, estimatedUsd: 1, currency: 'USD' };
    const raw = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { tokens: { ...tokens, total: 2_000_000, input: 2_000_000 }, cost, eventCount: 2 },
      contributions: [alias, dated].map((modelId, i) => ({ id: String(i), observedAtMs: 10, machineId: null, sessionId: null,
        turnId: null, agentId: 'claude', projectKey: null, workspaceId: null, source: 'native', modelId, tokens, tokenCategories: tokens, cost })) });
    for (const overrideId of [alias, dated]) {
      const overrides = { [overrideId]: rates };
      expect(resolveUsageModelPrice(alias, bundledUsageModelPriceCatalog, overrides)).toMatchObject({ source: 'override', rates });
      expect(resolveUsageModelPrice(dated, bundledUsageModelPriceCatalog, overrides)).toMatchObject({ source: 'override', rates });
      const result = repriceUsageAnalyticsResponse(raw, bundledUsageModelPriceCatalog, overrides, 'api_equivalent');
      expect(result.contributions?.map(row => row.cost.apiEquivalentUsd)).toEqual([20, 20]);
      expect(result.totals.cost.apiEquivalentUsd).toBe(40);
      expect(result.contributions?.map(row => row.cost.reportedUsd)).toEqual([4, 4]);
    }
    // A pre-fix Account can contain both spellings. The canonical entry wins for both.
    const conflicts = { [alias]: rates, [dated]: { ...rates, inputUsdPerMillion: 99 } };
    expect([alias, dated].map(id => estimateUsageModelCost(id, tokens, bundledUsageModelPriceCatalog, conflicts)?.total))
      .toEqual([20, 20]);
    const mapped = { [dated]: { kind: 'map' as const, modelId: 'gpt-5.4' },
      'gpt-5.4': rates };
    expect([alias, dated].map(id => estimateUsageModelCost(id, tokens, bundledUsageModelPriceCatalog, mapped)?.total))
      .toEqual([20, 20]);
    expect(resolveUsageModelPrice('claude-haiku-4-5-20990101', bundledUsageModelPriceCatalog)).toBeNull();
    expect(resolveUsageModelPrice('vertex_ai/claude-haiku-4-5', bundledUsageModelPriceCatalog)?.modelId).toBe('vertex_ai/claude-haiku-4-5');
  });

  it('preserves the provider-qualified Haiku snapshot in selected delivery', () => {
    const modelId = 'anthropic/claude-haiku-4-5-20251001';
    const snapshotId = 'claude-haiku-4-5-20251001';
    const aliasId = 'claude-haiku-4-5';
    const snapshot = { inputUsdPerMillion: 1, outputUsdPerMillion: 5, provider: 'anthropic' };
    const alias = { ...snapshot, inputUsdPerMillion: 2 };
    const exact = { ...snapshot, inputUsdPerMillion: 3 };
    const override = { kind: 'rates' as const, inputUsdPerMillion: 4, outputUsdPerMillion: 5 };
    const overrides = { [modelId]: override };
    for (const [models, expectedRates] of [
      [{ [snapshotId]: snapshot }, snapshot],
      [{ [snapshotId]: snapshot, [aliasId]: alias }, alias],
      [{ [snapshotId]: snapshot, [aliasId]: alias, [modelId]: exact }, exact],
      [{ [snapshotId]: { ...snapshot, provider: 'openai' }, [aliasId]: alias }, null],
    ] as const) {
      const catalog = { ...bundledUsageModelPriceCatalog, models };
      const selected = UsageModelPriceCatalogSchema.parse(projectUsageModelPriceDelivery(catalog, { modelIds: [modelId] }));
      const expected = resolveUsageModelPrice(modelId, catalog);
      expect(expected?.rates ?? null).toEqual(expectedRates);
      expect(resolveUsageModelPrice(modelId, selected)).toEqual(expected);
      expect(resolveUsageModelPrice(modelId, selected, overrides)?.rates).toEqual(override);
    }
  });

  it('projects standard text-token rates from the heterogeneous public file without inventing cache prices', () => {
    const catalog = parseLiteLlmModelPriceCatalog({ sample_spec: {}, model: { mode: 'chat', input_cost_per_token: 0.000002,
      output_cost_per_token: 0.00001, cache_read_input_token_cost: 0.0000002, input_cost_per_token_above_200k_tokens: 9 },
      image: { mode: 'image_generation', input_cost_per_token: 1, output_cost_per_token: 2 },
      malformed: { mode: 'chat', input_cost_per_token: -1, output_cost_per_token: 1 },
      ' ': { mode: 'chat', input_cost_per_token: 1, output_cost_per_token: 1 },
    }, bundledUsageModelPriceCatalog.provenance);
    expect(Object.keys(catalog.models)).toEqual(['model']);
    expect(catalog.models.model).toMatchObject({ inputUsdPerMillion: 2, outputUsdPerMillion: 10 });
    expect(catalog.models.model?.cacheReadUsdPerMillion).toBeCloseTo(0.2);
    expect(resolveUsageModelPrice('malformed', catalog)).toBeNull();
    const tokens = { total: 1_000_000, input: 0, output: 0, cacheRead: 0, cacheWrite: 1_000_000, reasoning: 0 };
    expect(estimateUsageModelCost('model', tokens, catalog)).toBeNull();
    expect(() => parseLiteLlmModelPriceCatalog({ model: { mode: 'chat', input_cost_per_token: -1, output_cost_per_token: 1 } }, catalog.provenance)).toThrow();
  });

  it('keeps unknown models unpriced and applies explicit mappings and overrides without fuzzy matching', () => {
    expect(resolveUsageModelPrice('future-gpt-5.4', bundledUsageModelPriceCatalog)).toBeNull();
    const overrides = UsageModelPriceOverridesV1Schema.parse({ custom: { kind: 'map', modelId: 'gpt-5.4' },
      'gpt-5.4': { kind: 'rates', inputUsdPerMillion: 7, outputUsdPerMillion: 11, cacheReadUsdPerMillion: 0 } });
    expect(resolveUsageModelPrice('custom', bundledUsageModelPriceCatalog, overrides)).toMatchObject({ source: 'mapping', modelId: 'gpt-5.4',
      rates: { inputUsdPerMillion: 7, outputUsdPerMillion: 11, cacheReadUsdPerMillion: 0 } });
    expect(UsageModelPriceOverridesV1Schema.safeParse({ a: { kind: 'map', modelId: 'b' }, b: { kind: 'map', modelId: 'a' } }).success).toBe(false);
    // Zod's record projection omits this reserved key; reject rather than silently lose a setting.
    expect(UsageModelPriceOverridesV1Schema.safeParse(Object.fromEntries([
      ['__proto__', { kind: 'rates', inputUsdPerMillion: 7, outputUsdPerMillion: 11 }],
    ])).success).toBe(false);
  });

  it('retains reported money and explicitly unpriced token populations rather than making unknown history zero dollars', () => {
    const tokens = { total: 10, input: 10, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0 };
    const cost = { reportedUsd: 4, estimatedUsd: 2, currency: 'EUR', costSource: 'provider_reported' };
    const raw = UsageAnalyticsQueryResponseSchema.parse({ v: 1,
      totals: { tokens, cost, eventCount: 1 }, contributions: [{ id: 'row', observedAtMs: 10, machineId: 'machine',
        sessionId: null, turnId: null, agentId: null, projectKey: null, workspaceId: null, source: 'native', modelId: 'unknown', tokens, cost }] });
    const unpriced = repriceUsageAnalyticsResponse(raw, bundledUsageModelPriceCatalog, {}, 'api_equivalent');
    expect(unpriced.totals.cost.apiEquivalentUsd).toBeUndefined();
    expect(unpriced.costPresentation).toBeUndefined();
    expect(unpriced.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'unpriced', amountUsd: null, tokens }),
      expect.objectContaining({ kind: 'reported', amountUsd: 4, currency: 'EUR' })]));
    const priced = repriceUsageAnalyticsResponse(raw, bundledUsageModelPriceCatalog, { unknown: { kind: 'map', modelId: 'gpt-5.4' } }, 'api_equivalent');
    expect(priced.totals.cost.reportedUsd).toBe(4);
    expect(priced.totals.cost.estimatedUsd).toBe(2);
    expect(priced.costPresentation).toMatchObject({ effectiveUsd: 0.000025, currency: 'USD' });
    expect(priced.costFacts).toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'api_equivalent', amountUsd: 0.000025, currency: 'USD' })]));
  });

  it('re-prices aggregate cache value from current tariffs rather than preserving a write-time savings figure', () => {
    const tokens = { total: 1_100_000, input: 1_000_000, output: 0, cacheRead: 100_000, cacheWrite: 0, reasoning: 0 };
    const cost = { reportedUsd: 0, estimatedUsd: 3.03, currency: 'USD', costSource: 'pricing_estimate' };
    const raw = UsageAnalyticsQueryResponseSchema.parse({ v: 1, totals: { tokens, cost, eventCount: 1 },
      insights: { activeDays: 1, longestStreakDays: 1, sessionsUsed: 1, messagesUsed: 1, modelsTried: 1, favoriteModelChangeCount: 0, cacheSavingsUsd: 999 },
      contributions: [{ id: 'cache-row', observedAtMs: 10, machineId: null, sessionId: null, turnId: null, agentId: null,
        projectKey: null, workspaceId: null, source: 'native', modelId: 'claude-sonnet-4-6', tokens, tokenCategories: tokens, cost }] });
    const result = repriceUsageAnalyticsResponse(raw, bundledUsageModelPriceCatalog,
      { 'claude-sonnet-4-6': { kind: 'rates', inputUsdPerMillion: 30, outputUsdPerMillion: 15, cacheReadUsdPerMillion: 3 } });
    expect(result.insights?.cacheSavingsUsd).toBe(2.7);
  });

  it('keeps the bundled snapshot lazy until models are read and round-trips the packed table losslessly', () => {
    const modelsDescriptor = Object.getOwnPropertyDescriptor(LITELLM_BUNDLED_SNAPSHOT, 'models');
    expect(typeof modelsDescriptor?.get).toBe('function');
    expect(modelsDescriptor?.enumerable).toBe(true);
    expect(isRetainedUsageModelPriceCatalog(bundledUsageModelPriceCatalog)).toBe(true);

    let loadCalls = 0;
    const lazy = createLazyRetainedUsageModelPriceCatalog(1, LITELLM_BUNDLED_SNAPSHOT.provenance, () => {
      loadCalls += 1;
      return { 'demo-model': { inputUsdPerMillion: 1, outputUsdPerMillion: 2, provider: 'demo' } };
    });
    expect(loadCalls).toBe(0);
    expect(Object.keys(lazy)).toEqual(['v', 'provenance', 'models']);
    expect(Object.isFrozen(lazy)).toBe(true);
    expect(isRetainedUsageModelPriceCatalog(lazy)).toBe(true);
    expect(retainUsageModelPriceCatalog(lazy)).toBe(lazy);
    expect(loadCalls).toBe(0);

    const firstModels = lazy.models;
    expect(loadCalls).toBe(1);
    expect(lazy.models).toBe(firstModels);
    expect(loadCalls).toBe(1);
    expect(Object.isFrozen(firstModels)).toBe(true);
    expect(Object.isFrozen(firstModels['demo-model'])).toBe(true);

    const sampleCatalog = {
      v: 1 as const,
      provenance: LITELLM_BUNDLED_SNAPSHOT.provenance,
      models: {
        'model-minimal': { inputUsdPerMillion: 0, outputUsdPerMillion: 1.5 },
        'model-zero-optionals': {
          inputUsdPerMillion: 0,
          outputUsdPerMillion: 0,
          cacheReadUsdPerMillion: 0,
          cacheWriteUsdPerMillion: 0,
          reasoningUsdPerMillion: 0,
          provider: 'anthropic',
          sourceUrl: 'https://example.test/pricing',
        },
        'model-full': {
          inputUsdPerMillion: 3,
          outputUsdPerMillion: 15,
          cacheReadUsdPerMillion: 0.3,
          cacheWriteUsdPerMillion: 3.75,
          reasoningUsdPerMillion: 20,
          provider: 'anthropic',
          sourceUrl: 'https://example.test/pricing',
        },
      },
    };
    const packed = packUsageModelPriceSnapshot(sampleCatalog);
    expect(decodePackedUsageModelPriceModels(packed)).toEqual(sampleCatalog.models);
    expect(decodePackedUsageModelPriceModels(packUsageModelPriceSnapshot({ ...sampleCatalog, models: {} }))).toEqual({});
    expect(() => packUsageModelPriceSnapshot({
      ...sampleCatalog,
      models: { '': { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } },
    })).toThrow(/delimiter or key/i);
    expect(() => packUsageModelPriceSnapshot({
      ...sampleCatalog,
      models: { 'bad|id': { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } },
    })).toThrow(/delimiter/i);
    expect(() => packUsageModelPriceSnapshot({
      ...sampleCatalog,
      models: { 'bad;id': { inputUsdPerMillion: 1, outputUsdPerMillion: 2 } },
    })).toThrow(/delimiter/i);
  });
});
