import { bundledUsageModelPriceCatalog, canonicalUsageModelPriceId, readUsageModelPriceOverride, resolveUsageModelPrice,
    type ResolvedUsageModelPrice, type UsageModelPriceCatalog, type UsageModelPriceOverridesV1 } from '@happier-dev/protocol/usage/usageModelPriceCatalog';
import { UsageModelPriceOverridesMutationSchema } from '@happier-dev/protocol/usage/usageModelPriceSchemas';
import { estimateUsageModelCost } from '@happier-dev/protocol/usage/usageCost';
import { resolveUsageTokenCategories } from '@happier-dev/protocol/usage/usageTokenCategories';
import { addUsageMeasurements, resolveUsageMeasuredTokens } from '@happier-dev/protocol/usage/usageAggregation';
import type { UsageQueryResultSlice } from '@happier-dev/protocol/usage/resolveUsagePageAggregation';

export interface UsagePriceEditorRow {
    modelId: string | null;
    override: UsageModelPriceOverridesV1[string] | null;
    catalogPrice: UsageModelPriceCatalog['models'][string] | null;
    effectivePrice: ResolvedUsageModelPrice | null;
    unpricedTokens: number | null;
}

export interface UsagePriceEditorModel {
    provenance: UsageModelPriceCatalog['provenance'];
    rows: ReadonlyArray<UsagePriceEditorRow>;
    mappingTargets: ReadonlyArray<string>;
}

function observedModelIds(slice: UsageQueryResultSlice, overrides: UsageModelPriceOverridesV1): Set<string | null> {
    const accounting = slice.accounting;
    const rows = accounting?.contributions ?? accounting?.summary?.pricing?.totals?.groups ?? [];
    const ids = new Set<string | null>();
    for (const row of rows) ids.add(canonicalUsageModelPriceId(row.modelId));
    for (const row of accounting?.breakdowns?.model ?? []) ids.add(canonicalUsageModelPriceId(row.key === 'unknown' ? null : row.key));
    for (const id of Object.keys(overrides)) ids.add(canonicalUsageModelPriceId(id));
    return ids;
}

export function buildUsagePriceSummary(slice: UsageQueryResultSlice, overrides: UsageModelPriceOverridesV1) {
    const catalog = slice.accounting?.priceCatalog ?? bundledUsageModelPriceCatalog;
    let unpriced = 0;
    for (const id of observedModelIds(slice, overrides)) {
        if (id !== null && !resolveUsageModelPrice(id, catalog, overrides)) unpriced++;
    }
    return { provenance: catalog.provenance, unpriced };
}

/** Display-only projection: money and token-category decisions stay Protocol-owned. */
export function buildUsagePriceEditorModel(slice: UsageQueryResultSlice, overrides: UsageModelPriceOverridesV1,
    catalog: UsageModelPriceCatalog = slice.accounting?.priceCatalog ?? bundledUsageModelPriceCatalog): UsagePriceEditorModel {
    const unpriced = new Map<string | null, number | null>();
    const accumulate = (modelId: string | null, tokens: Parameters<typeof resolveUsageMeasuredTokens>[0]) => {
        const id = canonicalUsageModelPriceId(modelId);
        unpriced.set(id, addUsageMeasurements(unpriced.get(id) ?? null, resolveUsageMeasuredTokens(tokens).total));
    };
    const contributions = slice.accounting?.contributions;
    if (contributions) {
        for (const row of contributions) {
            if (!estimateUsageModelCost(row.modelId, row.tokenCategories ?? resolveUsageTokenCategories(row.tokens, null), catalog, overrides)) {
                accumulate(row.modelId, row.tokens);
            }
        }
    } else {
        for (const group of slice.accounting?.summary?.pricing?.totals?.groups ?? []) {
            if (!estimateUsageModelCost(group.modelId, group.categories, catalog, overrides)) accumulate(group.modelId, group.tokens);
        }
    }
    const rows = [...observedModelIds(slice, overrides)].sort((left, right) => (left ?? '').localeCompare(right ?? '')).map(modelId => ({
        modelId,
        override: readUsageModelPriceOverride(modelId, overrides),
        catalogPrice: resolveUsageModelPrice(modelId, catalog)?.rates ?? null,
        effectivePrice: resolveUsageModelPrice(modelId, catalog, overrides),
        unpricedTokens: unpriced.has(modelId) ? unpriced.get(modelId)! : 0,
    }));
    return { provenance: catalog.provenance, rows,
        mappingTargets: [...new Set([...Object.keys(catalog.models), ...Object.keys(overrides)]
            .map(id => canonicalUsageModelPriceId(id)).filter(id => id !== null))].sort() };
}

export interface UsageModelPriceSettingsIntent {
    actionId: 'settings.set';
    input: { anchor: 'usage.modelPrices'; value: UsageModelPriceOverridesV1 };
}

/** The consumer executes this through ordinary Account settings Actions; no second writer. */
export function createUsageModelPriceSettingsIntent(current: UsageModelPriceOverridesV1,
    edit: Readonly<{ modelId: string; override: UsageModelPriceOverridesV1[string] | null }>): UsageModelPriceSettingsIntent {
    const modelId = canonicalUsageModelPriceId(edit.modelId);
    if (!modelId) throw new Error('Model identifier is required');
    const next = { ...current };
    for (const id of Object.keys(next)) {
        if (canonicalUsageModelPriceId(id) === modelId) delete next[id];
    }
    if (edit.override !== null) {
        const override = edit.override.kind === 'map'
            ? { ...edit.override, modelId: canonicalUsageModelPriceId(edit.override.modelId)! } : edit.override;
        Object.defineProperty(next, modelId, { value: override, enumerable: true, configurable: true, writable: true });
    }
    return { actionId: 'settings.set', input: { anchor: 'usage.modelPrices', value: UsageModelPriceOverridesMutationSchema.parse(next) } };
}
