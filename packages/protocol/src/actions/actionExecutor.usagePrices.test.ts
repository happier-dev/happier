import { describe, expect, it, vi } from 'vitest';
import { type ActionExecutorContext, type ActionExecutorDeps } from './actionExecutor.js';
import { createActionExecutorWithEmptyAutomationPort } from './executor/actionAutomationAdmission.testkit.js';
import { API_TOKEN_FULL_GRANT_V1 } from '../auth/apiTokenGrant.js';
import { bundledUsageModelPriceCatalog } from '../usage/usageModelPriceCatalog.js';
import { UsageModelPriceCatalogSchema } from '../usage/usageModelPriceSchemas.js';
import { EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES, measureExternalActionResultResponseEnvelopeUtf8BytesV1 } from './externalActionLimits.js';
import { getActionSpec } from './actionSpecs.js';
import { ActionSurfaceSchema, type ActionSurfaces } from './metadata.js';
import { USAGE_PRICE_ACTION_IDS } from '../usage/usageActionIdsV1.js';
import { projectUsageModelPriceDelivery } from '../usage/usageModelPriceDelivery.js';
import { resolveUsageModelPrice } from '../usage/usageModelPriceSchemas.js';

describe('model price Action delivery', () => {
  it('keeps canonical vendor and dated-alias pricing available in a selected model catalog', () => {
    const prices = UsageModelPriceCatalogSchema.parse({ v: 1, models: {
      model: { inputUsdPerMillion: 2, outputUsdPerMillion: 4, provider: 'openai' },
      'claude-haiku-4-5-20251001': { inputUsdPerMillion: 1, outputUsdPerMillion: 5, provider: 'anthropic' },
    }, provenance: { source: 'litellm', origin: 'fetched', asOfMs: 1, revision: 'aliases', fetchStatus: 'ready' } });
    const modelIds = ['openai/model', 'claude-haiku-4-5'];
    const selected = UsageModelPriceCatalogSchema.parse(projectUsageModelPriceDelivery(prices, { modelIds }));
    expect(modelIds.map(id => resolveUsageModelPrice(id, selected))).toEqual(modelIds.map(id => resolveUsageModelPrice(id, prices)));
  });

  it.each(Object.values(USAGE_PRICE_ACTION_IDS))('%s preserves pricing for a single qualified Haiku snapshot', async actionId => {
    const modelId = 'anthropic/claude-haiku-4-5-20251001';
    const rates = { inputUsdPerMillion: 1, outputUsdPerMillion: 5, provider: 'anthropic' };
    const catalog = { ...bundledUsageModelPriceCatalog, models: {
      'claude-haiku-4-5-20251001': rates,
      'vertex_ai/claude-haiku-4-5-20251001': { ...rates, inputUsdPerMillion: 2 },
    } };
    const executor = createActionExecutorWithEmptyAutomationPort({ usageActions: {
      query: async () => { throw new Error('Price reads do not query private Usage'); },
      prices: { get: async selection => projectUsageModelPriceDelivery(catalog, selection), refresh: async () => catalog },
    } } as ActionExecutorDeps);

    const result = await executor.execute(actionId, { modelIds: [modelId] }, { surface: 'cli', authority: 'present_user' });
    if (!result.ok) throw new Error(result.errorCode);
    const selected = UsageModelPriceCatalogSchema.parse(result.result);
    expect(resolveUsageModelPrice(modelId, selected)).toEqual(resolveUsageModelPrice(modelId, catalog));
    expect(resolveUsageModelPrice('vertex_ai/claude-haiku-4-5-20251001', selected)).toBeNull();
  });

  const catalog = bundledUsageModelPriceCatalog;
  const executor = createActionExecutorWithEmptyAutomationPort({ usageActions: {
    query: async () => { throw new Error('Price reads do not query private Usage'); },
    prices: { get: async selection => projectUsageModelPriceDelivery(catalog, selection), refresh: async () => catalog },
  } } as ActionExecutorDeps);

  it.each(Object.values(USAGE_PRICE_ACTION_IDS))('%s returns the same price summary and exact selections on every enabled surface', async actionId => {
    // Pi truncates tool output at 50 KiB. This is its existing boundary, not a new Usage limit.
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(catalog)).toBeGreaterThan(50 * 1024);
    const modelIds = Object.keys(catalog.models).slice(0, 2);
    const spec = getActionSpec(actionId);
    const surfaces = (Object.keys(ActionSurfaceSchema.shape) as (keyof ActionSurfaces)[]).filter(surface => spec.surfaces[surface]);
    for (const surface of surfaces) {
      const context: ActionExecutorContext = surface === 'api'
        ? { surface, authority: 'account_automation', externalActionCredential: {
          accountId: 'owner', principalId: 'token', credentialId: 'token', grant: API_TOKEN_FULL_GRANT_V1,
        } }
        : surface === 'plugin'
          ? { surface, authority: 'account_automation', actionCaller: {
            kind: 'plugin', pluginId: 'acme.pricing', contributionLocalId: 'pricing',
          } }
          : { surface, authority: 'present_user' };
      const fullCatalogParse = vi.spyOn(UsageModelPriceCatalogSchema, 'safeParse');
      const summary = await executor.execute(actionId, {}, context).finally(() => {
        const extraParses = fullCatalogParse.mock.calls.length;
        fullCatalogParse.mockRestore();
        expect(extraParses, 'extra full catalog parses after the admitted price read').toBe(0);
      });
      expect(summary.ok, `${surface}: ${summary.ok ? 'ok' : summary.errorCode}`).toBe(true);
      if (!summary.ok) throw new Error('Expected public price summary');
      expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(summary.result)).toBeLessThan(50 * 1024);
      expect(summary.result).toEqual({ v: 1, modelCount: Object.keys(catalog.models).length, provenance: catalog.provenance });
      expect(spec.outputSchema!.safeParse(summary.result).success).toBe(true);
      const selected = await executor.execute(actionId, { modelIds: [...modelIds, 'missing-model'] }, context);
      expect(selected.ok).toBe(true);
      if (!selected.ok) throw new Error('Expected exact selected prices');
      expect(UsageModelPriceCatalogSchema.parse(selected.result)).toEqual({ ...catalog,
        models: Object.fromEntries(modelIds.map(id => [id, catalog.models[id]])) });
      const missing = await executor.execute(actionId, { modelIds: ['toString', '__proto__'] }, context);
      expect(missing).toEqual({ ok: true, result: { ...catalog, models: {} } });
    }
  });

  it.each(Object.values(USAGE_PRICE_ACTION_IDS))('%s returns the full catalog when explicitly selected', async actionId => {
    expect(measureExternalActionResultResponseEnvelopeUtf8BytesV1(catalog)).toBeLessThan(EXTERNAL_ACTION_RESPONSE_MAX_SERIALIZED_BYTES);
    for (const surface of ['ui', 'cli', 'agent', 'mcp'] as const) {
      const result = await executor.execute(actionId, { includeCatalog: true }, { surface, authority: 'present_user' });
      expect(result.ok, result.ok ? undefined : result.errorCode).toBe(true);
      if (result.ok) expect(UsageModelPriceCatalogSchema.parse(result.result)).toEqual(catalog);
    }
  });
});
