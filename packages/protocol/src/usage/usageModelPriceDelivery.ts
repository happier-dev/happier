import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { UsageModelPriceCatalogSchema, UsageModelPriceProvenanceSchema, resolveUsageModelPrice, type UsageModelPriceCatalog } from './usageModelPriceSchemas.js';

export const UsageModelPriceReadInputSchema = lazyZodSchema(() => z.strictObject({
  modelIds: z.optional(z.array(z.string().check(z.trim(), z.minLength(1)))),
  includeCatalog: z.optional(z.literal(true)),
}));
export type UsageModelPriceReadInput = z.infer<typeof UsageModelPriceReadInputSchema>;

const UsageModelPriceSummarySchema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), modelCount: z.number().check(z.int(), z.nonnegative()), provenance: UsageModelPriceProvenanceSchema,
}));
export const UsageModelPriceReadResultSchema = lazyZodSchema(() => z.union([
  UsageModelPriceCatalogSchema, UsageModelPriceSummarySchema,
]));
export type UsageModelPriceReadResult = z.infer<typeof UsageModelPriceReadResultSchema>;

export function selectUsageModelPriceCatalog(catalog: UsageModelPriceCatalog, modelIds: readonly string[]): UsageModelPriceCatalog {
  const rows: Array<readonly [string, UsageModelPriceCatalog['models'][string]]> = [];
  const retainEntry = (id: string, entry: UsageModelPriceCatalog['models'][string]) => {
    rows.push([id, entry]);
  };
  for (const id of modelIds) {
    if (Object.hasOwn(catalog.models, id)) retainEntry(id, catalog.models[id]!);
    // Keep fallback entries only when the lookup resolves.
    const start = rows.length;
    if (!resolveUsageModelPrice(id, catalog, undefined, retainEntry)) rows.length = start;
  }
  return { ...catalog, models: Object.fromEntries(rows) };
}

export function projectUsageModelPriceDelivery(catalog: UsageModelPriceCatalog, input: UsageModelPriceReadInput): UsageModelPriceReadResult {
  if (input.modelIds !== undefined) return selectUsageModelPriceCatalog(catalog, input.modelIds);
  // The bundled catalog lazily decodes models. Action delivery needs an ordinary JSON data property.
  if (input.includeCatalog) return { v: catalog.v, models: catalog.models, provenance: catalog.provenance };
  return { v: 1, modelCount: Object.keys(catalog.models).length, provenance: catalog.provenance };
}
