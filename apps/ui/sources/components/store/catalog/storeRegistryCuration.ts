import { HAPPIER_PICKS_SOURCE_ID } from '@happier-dev/protocol/registries';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import type { RegistryCuration } from '@/registries/useRegistrySuggestions';
import { storeEditorialGroupKey } from './storeEditorialIdentity';

type RegistryItemIdentity = Pick<RegistryCatalogItemSummary, 'kind' | 'sourceId' | 'itemId'>;

export function storeRegistryCurationIdentity(item: RegistryItemIdentity): string {
  return JSON.stringify([item.kind, item.sourceId, item.itemId]);
}

type StoreCuratedCategory = Readonly<{
  key: string;
  title: string;
  description?: string;
  category: Readonly<{ categoryId: string; catalogSourceId: string; total: number }>;
}>;

/** Use the latest edition of each section and the first section listing an item in editorial order. */
export function storeCuratedRegistryCategories(pages: RegistryCuration['curation']) {
  const categories = new Map<string, StoreCuratedCategory & { members: Set<string> }>();
  for (const page of pages) {
    const referencesById = new Map(page.discovery.items.map(item => [item.id, item.reference]));
    for (const category of page.discovery.categories) {
      const members = new Set<string>();
      for (const id of category.items) {
        const reference = referencesById.get(id);
        // The rail has a dedicated group for the first-party picks source.
        if (reference?.type === 'registryItem' && reference.sourceId !== HAPPIER_PICKS_SOURCE_ID) {
          members.add(storeRegistryCurationIdentity(reference));
        }
      }
      const key = storeEditorialGroupKey(page.sourceId, category.id);
      categories.set(key, {
        key,
        title: category.title,
        ...(category.description ? { description: category.description } : {}),
        category: { categoryId: category.id, catalogSourceId: page.sourceId, total: category.items.length },
        members,
      });
    }
  }
  const categoryByIdentity = new Map<string, StoreCuratedCategory>();
  for (const category of categories.values()) {
    for (const identity of category.members) {
      if (!categoryByIdentity.has(identity)) categoryByIdentity.set(identity, category);
    }
  }
  return { categories, categoryByIdentity };
}

/** A registry item's first editorial entry owns its row, including when it has no sentence. */
export function* storeCuratedRegistryItems(
  pages: RegistryCuration['curation'],
  kind: RegistryCatalogItemSummary['kind'],
): IterableIterator<RegistryCatalogItemSummary> {
  const seen = new Set<string>();
  for (const page of pages) {
    for (const item of page.discovery.items) {
      const reference = item.reference;
      if (reference.type !== 'registryItem' || reference.kind !== kind) continue;
      const identity = storeRegistryCurationIdentity(reference);
      if (seen.has(identity)) continue;
      seen.add(identity);
      yield {
        sourceId: reference.sourceId,
        itemId: reference.itemId,
        kind,
        title: item.title,
        ...(item.description === undefined ? {} : { description: item.description }),
        ...(reference.version === undefined ? {} : { version: reference.version }),
        flags: { pick: true },
      };
    }
  }
}
