import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import type { RegistryCuration } from '@/registries/useRegistrySuggestions';

type RegistryItemIdentity = Pick<RegistryCatalogItemSummary, 'sourceId' | 'itemId'>;

export function storeRegistryCurationIdentity(item: RegistryItemIdentity): string {
  return JSON.stringify([item.sourceId, item.itemId]);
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
