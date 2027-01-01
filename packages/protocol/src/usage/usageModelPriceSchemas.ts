import { createAnswerReadSchema } from '../json/storedReadSchema.js';
import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';

/** Immutable vendored LiteLLM revision, shared by lightweight projection facts. */
export const BUNDLED_USAGE_MODEL_PRICE_REVISION = '5e9ef2bae176e182d0a736806b892675d9893cd2';
export const LITELLM_MODEL_PRICE_URL = 'https://raw.githubusercontent.com/BerriAI/litellm/main/model_prices_and_context_window.json';

/** Exact price identities only; vendor/platform-specific tariffs remain distinct.
 * Haiku's API alias and snapshot name the same model:
 * https://platform.claude.com/docs/en/models/haiku-5-5/migration-guide
 * Meta's Contributor API identifiers omit the snapshot's `meta/` namespace:
 * https://dev.meta.ai/docs/pricing-rate-limits#muse-spark
 */
export function canonicalUsageModelPriceId(modelId: string | null | undefined): string | null {
  if (!modelId?.trim()) return null;
  const current = modelId.trim();
  // Claude emits transcript bookkeeping under this sentinel, never a priced model.
  if (current === '<synthetic>') return null;
  switch (current) {
    case 'claude-haiku-4-5-20251001': return 'claude-haiku-4-5';
    case 'muse-spark-1.2-contributor':
    case 'muse-spark-1.3-contributor': return `meta/${current}`;
    default: return current;
  }
}

const rate = lazyZodSchema(() => z.number().check(z.nonnegative()));
export const UsageModelPriceRatesSchema = lazyZodSchema(() => z.strictObject({
  inputUsdPerMillion: rate, outputUsdPerMillion: rate,
  cacheReadUsdPerMillion: z.optional(rate), cacheWriteUsdPerMillion: z.optional(rate), reasoningUsdPerMillion: z.optional(rate),
}));
export type UsageModelPriceRates = z.infer<typeof UsageModelPriceRatesSchema>;
export const UsageModelPriceEntrySchema = lazyZodSchema(() => (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(UsageModelPriceRatesSchema, {
  provider: z.optional(z.string().check(z.minLength(1))), sourceUrl: z.optional(z.string().check(z.url())),
})));
export const UsageModelPriceProvenanceSchema = lazyZodSchema(() => z.strictObject({
  source: z.literal('litellm'), origin: z.enum(['bundled', 'fetched', 'cached']),
  asOfMs: z.number().check(z.int(), z.nonnegative()), revision: z.string().check(z.minLength(1)),
  fetchStatus: z.enum(['ready', 'disabled', 'error']), errorCode: z.optional(z.string().check(z.minLength(1))),
}));
export type UsageModelPriceProvenance = z.infer<typeof UsageModelPriceProvenanceSchema>;
export const UsageModelPriceCatalogSchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), models: z.record(z.string().check(z.trim(), z.minLength(1)), UsageModelPriceEntrySchema),
  provenance: UsageModelPriceProvenanceSchema,
}));
export const UsageModelPriceCatalogAnswerSchema: typeof UsageModelPriceCatalogSchema =
  createAnswerReadSchema(UsageModelPriceCatalogSchema);
export type UsageModelPriceCatalog = z.infer<typeof UsageModelPriceCatalogSchema>;

const retainedCatalogs = new WeakSet<UsageModelPriceCatalog>();

/** Freeze a freshly owned catalog so repeated pricing can share its exact fingerprint. */
export function retainUsageModelPriceCatalog(catalog: UsageModelPriceCatalog): UsageModelPriceCatalog {
    if (retainedCatalogs.has(catalog)) return catalog;
    for (const tariff of Object.values(catalog.models)) Object.freeze(tariff);
    Object.freeze(catalog.models);
    Object.freeze(catalog.provenance);
    Object.freeze(catalog);
    retainedCatalogs.add(catalog);
    return catalog;
}

/**
 * Build an immutable retained catalog whose `models` record decodes and deep-freezes on first read,
 * so importing a bundled snapshot pays zero expansion time or memory until a price is looked up.
 */
export function createLazyRetainedUsageModelPriceCatalog(
    v: UsageModelPriceCatalog['v'],
    provenance: UsageModelPriceProvenance,
    loadModels: () => UsageModelPriceCatalog['models'],
): UsageModelPriceCatalog {
    let decoded: UsageModelPriceCatalog['models'] | null = null;
    const frozenProvenance = Object.freeze({ ...provenance });
    const catalog = Object.freeze(Object.defineProperties(
        { v, provenance: frozenProvenance },
        {
            models: {
                enumerable: true,
                configurable: false,
                get(): UsageModelPriceCatalog['models'] {
                    if (decoded === null) {
                        const loaded = loadModels();
                        for (const tariff of Object.values(loaded)) Object.freeze(tariff);
                        decoded = Object.freeze(loaded);
                    }
                    return decoded;
                },
            },
        },
    ) as UsageModelPriceCatalog);
    retainedCatalogs.add(catalog);
    return catalog;
}

export function isRetainedUsageModelPriceCatalog(catalog: UsageModelPriceCatalog): boolean {
  return retainedCatalogs.has(catalog);
}
export const UsageModelPriceOverrideSchema = lazyZodSchema(() => z.discriminatedUnion('kind', [
  (<T extends z.ZodMiniObject>(schema: T) => z.core.clone(schema, { ...schema._zod.def, catchall: z.never() }) as z.ZodMiniObject<T['shape'], z.core.$strict>)(z.extend(z.omit(UsageModelPriceRatesSchema, { reasoningUsdPerMillion: true }), { kind: z.literal('rates') })),
  z.strictObject({ kind: z.literal('map'), modelId: z.string().check(z.trim(), z.minLength(1)) }),
]));
function hasPriceMappingCycle(modelId: string | null, nextModelId: (id: string) => string | null): boolean {
  const seen = new Set<string>();
  for (let id = modelId; id !== null; id = nextModelId(id)) {
    if (seen.has(id)) return true;
    seen.add(id);
  }
  return false;
}

// Zod records intentionally omit __proto__; reject it instead of acknowledging a lost setting.
export const UsageModelPriceOverridesV1Schema = lazyZodSchema(() => (<I extends z.core.$ZodType, O extends z.core.$ZodType>(input: I, output: O) => new z.ZodMiniPipe({ type: 'pipe', in: input, out: output }) as z.ZodMiniPipe<I, O>)(z.transform((value, context) => {
  if (value !== null && typeof value === 'object' && Object.hasOwn(value, '__proto__')) {
    context.issues.push({ code: 'custom', path: ['__proto__'], message: 'Reserved record key', input: context.value });
  }
  return value;
}), z.record(z.string().check(z.trim(), z.minLength(1)), UsageModelPriceOverrideSchema).check(z.superRefine((overrides, context) => {
    for (const id of Object.keys(overrides)) {
      if (hasPriceMappingCycle(id, current => {
        const override = Object.hasOwn(overrides, current) ? overrides[current] : undefined;
        return override?.kind === 'map' ? override.modelId : null;
      })) {
        context.addIssue({ code: 'custom', path: [id], message: 'Model price mappings must not contain a cycle' });
      }
    }
  }))));
export type UsageModelPriceOverridesV1 = z.infer<typeof UsageModelPriceOverridesV1Schema>;

export interface ResolvedUsageModelPrice {
  modelId: string;
  rates: UsageModelPriceRates;
  source: 'catalog' | 'override' | 'mapping';
  mappedFrom?: string;
}

/** Read pre-fix alias keys without maintaining a second override authority.
 * If both spellings were edited, the canonical key wins consistently for every reader.
 */
export function readUsageModelPriceOverride(modelId: string | null | undefined, overrides: UsageModelPriceOverridesV1): UsageModelPriceOverridesV1[string] | null {
  const canonical = canonicalUsageModelPriceId(modelId);
  if (canonical === null) return null;
  if (Object.hasOwn(overrides, canonical)) return overrides[canonical]!;
  const alias = Object.keys(overrides).sort().find(id => canonicalUsageModelPriceId(id) === canonical);
  return alias === undefined ? null : overrides[alias]!;
}

/** Keep older stored settings readable while new writes reject cycles in the effective identity graph. */
export const UsageModelPriceOverridesMutationSchema = lazyZodSchema(() =>
  UsageModelPriceOverridesV1Schema.check(z.superRefine((overrides, context) => {
    for (const id of Object.keys(overrides)) {
      if (hasPriceMappingCycle(canonicalUsageModelPriceId(id), current => {
        const override = readUsageModelPriceOverride(current, overrides);
        return override?.kind === 'map' ? canonicalUsageModelPriceId(override.modelId) : null;
      })) {
        context.addIssue({ code: 'custom', path: [id], message: 'Model price mappings must not contain a cycle' });
      }
    }
  })));

/** Explicit user mappings win. Catalog selection can retain the original rows used by the lookup. */
export function resolveUsageModelPrice(modelId: string | null | undefined, catalog: UsageModelPriceCatalog,
  overrides: UsageModelPriceOverridesV1 = {},
  onCatalogEntry?: (id: string, entry: UsageModelPriceCatalog['models'][string]) => void): ResolvedUsageModelPrice | null {
  let current = canonicalUsageModelPriceId(modelId);
  if (current === null) return null;
  const original = modelId!.trim();
  const seen = new Set<string>();
  let mapped = false;
  while (true) {
    if (seen.has(current)) return null;
    seen.add(current);
    const override = readUsageModelPriceOverride(current, overrides);
    if (override?.kind === 'rates') return { modelId: current, rates: override, source: mapped ? 'mapping' : 'override',
      ...(mapped ? { mappedFrom: original } : {}) };
    if (override?.kind === 'map') {
      const target = canonicalUsageModelPriceId(override.modelId);
      if (target === null) return null;
      current = target; mapped = true; continue;
    }
    // A fetched catalog can retain only the vendor snapshot spelling.
    const catalogId = !Object.hasOwn(catalog.models, current) && current === 'claude-haiku-4-5'
      ? 'claude-haiku-4-5-20251001' : current;
    const rates = Object.hasOwn(catalog.models, catalogId) ? catalog.models[catalogId] : undefined;
    if (rates) {
      onCatalogEntry?.(catalogId, rates);
      return { modelId: current, rates, source: mapped ? 'mapping' : 'catalog', ...(mapped ? { mappedFrom: original } : {}) };
    }
    // Retain the existing fallback only after exact overrides and catalog tariffs.
    const alias = /^(openai|anthropic)\/(.+)$/.exec(current);
    const entry = alias && Object.hasOwn(catalog.models, alias[2]!) ? catalog.models[alias[2]!] : undefined;
    if (alias && entry && entry.provider === alias[1]) {
      onCatalogEntry?.(alias[2]!, entry);
      current = canonicalUsageModelPriceId(alias[2]!)!;
      continue;
    }
    const baseId: string | null = current.endsWith('[1m]') ? current.slice(0, -4).trim() : null;
    const base = baseId && Object.hasOwn(catalog.models, baseId) ? catalog.models[baseId] : undefined;
    if (baseId && base?.provider === 'anthropic') {
      onCatalogEntry?.(baseId, base);
      current = canonicalUsageModelPriceId(baseId)!;
      continue;
    }
    return null;
  }
}
