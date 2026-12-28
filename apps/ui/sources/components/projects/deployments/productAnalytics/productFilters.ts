import type {
  CollectionConditionEdit,
  CollectionConditionField,
  CollectionConditionModel,
  CollectionConditionValueOption,
} from '@happier-dev/plugin-ui/components';
import { t } from '@/text';

import {
  PRODUCT_FILTER_DIMENSIONS,
  readProductPropertySelection,
  removeProductFilter,
  setProductFilter,
  type ProductAnalyticsData,
  type ProductBreakdownList,
  type ProductFilter,
  type ProductFilterDimension,
} from './productAnalyticsModel';

/** The Release dimension is stated by its own quick chip, so it never becomes a token as well (DESIGN "One filter pattern"). */
export const PRODUCT_STATED_FILTER_DIMENSIONS: ReadonlySet<string> =
  new Set<ProductFilterDimension>(['release']);

const rowIdOf = (dimension: string, operator: string) =>
  JSON.stringify([dimension, operator]);

function optionsOf(
  ...lists: readonly ProductBreakdownList[]
): CollectionConditionValueOption[] {
  const seen = new Map<string, CollectionConditionValueOption>();
  for (const list of lists)
    for (const row of list.rows) {
      if (!seen.has(row.key))
        seen.set(row.key, {
          value: row.key,
          label: row.key,
          ...(row.value === null ? {} : { count: row.value }),
        });
    }
  return [...seen.values()];
}

/**
 * The page's filters as the shared condition model: a property per dimension, `is` / `is not`, and only values the
 * store returned as filter facts. A value that is filtered on but no longer in the window still reads as itself.
 */
export function buildProductConditionModel(
  data: Pick<ProductAnalyticsData, 'breakdowns' | 'releases' | 'surfaces'> | null,
  filters: readonly ProductFilter[],
  shown: Partial<Record<ProductFilterDimension, ProductBreakdownList>> = {},
): CollectionConditionModel {
  const b = data?.breakdowns;
  const values: Readonly<
    Record<ProductFilterDimension, CollectionConditionValueOption[]>
  > = {
    page: b ? optionsOf(b.pages.top, b.pages.entry, b.pages.exit) : [],
    source: b ? optionsOf(b.sources.referrers) : [],
    utmSource: b ? optionsOf(b.sources.utmSource) : [],
    campaign: b ? optionsOf(b.sources.campaign) : [],
    event: b ? optionsOf(b.events.events) : [],
    device: (b?.devices.kinds ?? []).map((kind) => ({
      value: kind.id,
      label: t(`deploymentTelemetry.product.cards.deviceKinds.${kind.id}`),
    })),
    browser: b ? optionsOf(b.devices.browser) : [],
    os: b ? optionsOf(b.devices.os) : [],
    release: (data?.releases ?? []).map((release) => ({
      value: release,
      label: release,
    })),
    service: (data?.surfaces ?? []).map((surface) => ({
      value: surface,
      label: surface,
    })),
  };
  const fields = PRODUCT_FILTER_DIMENSIONS.map(
    (dimension): CollectionConditionField => {
      const list = shown[dimension];
      const options = list ? optionsOf(list) : values[dimension];
      const active = filters.find((filter) => filter.dimension === dimension);
      const kept =
        active && !options.some((option) => option.value === active.value)
          ? [...options, { value: active.value, label: String(active.value) }]
          : options;
      return {
        id: dimension,
        label: t(`deploymentTelemetry.product.filter.dimensions.${dimension}`),
        kind: 'domain',
        operators: ['is', 'is_not'],
        valueOptions: kept,
      };
    },
  );
  const property = filters.find((filter) => filter.dimension === 'property');
  fields.push({
    id: 'property',
    label: property?.key ?? t('deploymentTelemetry.product.cards.columns.property'),
    kind: 'domain',
    operators: ['is', 'is_not'],
    valueOptions: property ? [{
      value: { key: property.key, value: property.value },
      label: JSON.stringify(property.value),
    }] : [],
  });
  const byId = new Map(fields.map((field) => [field.id, field]));
  return {
    availableFields: fields,
    rows: filters.map((filter) => ({
      id: rowIdOf(filter.dimension, filter.operator),
      fieldId: filter.dimension,
      field: byId.get(filter.dimension)!,
      operator: filter.operator,
      values: [filter.dimension === 'property'
        ? { key: filter.key, value: filter.value }
        : filter.value],
      available: true,
    })),
  };
}

function filterDimension(value: unknown): ProductFilter['dimension'] | null {
  if (value === 'property') return value;
  return (PRODUCT_FILTER_DIMENSIONS as readonly unknown[]).includes(value)
    ? value as ProductFilterDimension
    : null;
}

function dimensionOfRow(rowId: string): ProductFilter['dimension'] | null {
  try {
    const parsed: unknown = JSON.parse(rowId);
    return filterDimension(Array.isArray(parsed) ? parsed[0] : null);
  } catch {
    return null;
  }
}

function filterOf(
  condition: Extract<CollectionConditionEdit, { type: 'add' }>['condition'],
): ProductFilter | null {
  const dimension = filterDimension(condition.fieldId);
  const { operator } = condition;
  const value = condition.values[0];
  if (!dimension || (operator !== 'is' && operator !== 'is_not')) return null;
  if (dimension === 'property') {
    const selected = readProductPropertySelection(value);
    return selected ? { dimension, operator, ...selected } : null;
  }
  return typeof value === 'string' ? { dimension, operator, value } : null;
}

/** One edit of the shared filter menu or a token, applied to the page's one-per-dimension filters. */
export function applyProductConditionEdit(
  filters: readonly ProductFilter[],
  edit: CollectionConditionEdit,
): readonly ProductFilter[] {
  switch (edit.type) {
    case 'clear':
      return filters.length === 0 ? filters : [];
    case 'remove': {
      const dimension = dimensionOfRow(edit.rowId);
      return dimension ? removeProductFilter(filters, dimension) : filters;
    }
    case 'add':
    case 'change': {
      const next = filterOf(edit.condition);
      if (next) return setProductFilter(filters, next);
      const dimension = filterDimension(edit.condition.fieldId);
      return dimension && edit.condition.values.length === 0
        ? removeProductFilter(filters, dimension)
        : filters;
    }
  }
}
