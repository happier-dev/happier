import { z } from '../zodRuntimePolicy.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { RegistryItemSummaryV1Schema, RegistryItemV1Schema } from './registryItemsV1.js';
import { RegistryFetchErrorV1, type RegistryListPageV1 } from './registryListV1.js';
import type { RegistryKindV1 } from './registrySourcesV1.js';

/** An inline payload is admitted only after selection. Community discovery omits it. */
export const HappierCatalogV1Schema = lazyZodSchema(() => z.strictObject({
  v: z.literal(1), kind: z.literal('happier-catalog'),
  items: z.array(z.strictObject({ summary: RegistryItemSummaryV1Schema, payload: z.optional(z.unknown()) })),
}).check(z.refine(catalog => new Set(catalog.items.map(({ summary }) => JSON.stringify([summary.kind, summary.itemId]))).size
  === catalog.items.length, 'Catalog item identifiers must be unique within each kind')));
export type HappierCatalogV1 = z.infer<typeof HappierCatalogV1Schema>;

export function isHappierCatalogV1Envelope(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'kind' in value && value.kind === 'happier-catalog';
}

export function parseHappierCatalogV1(value: unknown): HappierCatalogV1 {
  const parsed = HappierCatalogV1Schema.safeParse(value);
  if (!parsed.success) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  return parsed.data;
}

export function bindHappierCatalogItemV1(value: unknown, request: Readonly<{
  sourceId: string; kind: RegistryKindV1; itemId: string; version?: string; creatorProfile?: true; listingDetails?: true;
}>) {
  const parsed = RegistryItemV1Schema.safeParse(value);
  if (!parsed.success || parsed.data.summary.kind !== request.kind || parsed.data.summary.itemId !== request.itemId
    || parsed.data.creatorProfile !== undefined && request.creatorProfile !== true
    || parsed.data.listingDetails !== undefined && request.listingDetails !== true
    || request.version !== undefined && parsed.data.summary.version !== request.version) {
    throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  }
  return { ...parsed.data, summary: { ...parsed.data.summary, sourceId: request.sourceId } };
}

export function listHappierCatalogV1(catalog: HappierCatalogV1, scope: Readonly<{
  sourceId: string; kind: RegistryKindV1; fetchedAt: number; query?: string;
}>): RegistryListPageV1 {
  const query = scope.query?.trim().toLocaleLowerCase();
  const items = catalog.items.map(item => item.summary)
    .filter(summary => summary.kind === scope.kind && (!query
      || `${summary.title} ${summary.description ?? ''} ${summary.itemId}`.toLocaleLowerCase().includes(query)))
    .map(summary => ({ ...summary, sourceId: scope.sourceId }));
  return { sourceId: scope.sourceId, status: { state: 'ok', fetchedAt: scope.fetchedAt }, items, total: items.length, nextCursor: null };
}

/** Published identity includes kind, even when two kinds share an item id. */
export function selectHappierCatalogItemV1(items: readonly HappierCatalogV1['items'][number][], scope: Readonly<{
  kind: RegistryKindV1; itemId: string;
}>) {
  return items.find(({ summary }) => summary.kind === scope.kind && summary.itemId === scope.itemId);
}

export function readInlineHappierCatalogItemV1(catalog: HappierCatalogV1, scope: Readonly<{
  sourceId: string; kind: RegistryKindV1; itemId: string; version?: string; fetchedAt: number;
}>) {
  const item = selectHappierCatalogItemV1(catalog.items, scope);
  return bindHappierCatalogItemV1({ ...item, fetchedAt: scope.fetchedAt }, scope);
}
