import type { RegistryItemSummaryV1 } from '@happier-dev/protocol/registries';
import type {
  MarketplaceCatalogDiscoveryV1,
  MarketplaceCatalogReferenceV1,
} from '@happier-dev/protocol/marketplace';
import type { RegistryProjectSuggestion } from '@/registries/registryProjectSuggestions';
import { storeEditorialGroupKey } from '../catalog/storeEditorialIdentity';
import type { Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries/registrySourcesV1';
import type { StoreKind } from '../catalog/storeKinds';

type DiscoveryItem = MarketplaceCatalogDiscoveryV1['items'][number];
type DiscoveryJob = MarketplaceCatalogDiscoveryV1['jobs'][number];

/** The kind a Discover choice belongs to, from its native reference only. */
export type StoreDiscoverKind = StoreKind | Wave2CommunityArtifactKindV1;

export type StoreDiscoverItem = Readonly<{
  /** The full canonical reference: one item per page, distinct refs with the same title stay distinct. */
  key: string;
  id: string;
  sourceId: string;
  reference: MarketplaceCatalogReferenceV1;
  kind: StoreDiscoverKind;
  title: string;
  description: string | null;
}>;

export type StoreDiscoverJob = Readonly<{
  id: string;
  sourceId: string;
  title: string;
  description: string;
  glyph: string;
  /** Admitted choices only; an editorial group without one is not a way. */
  ways: number;
  kinds: readonly StoreDiscoverKind[];
  groups: readonly Readonly<{
    title: string;
    description: string | null;
    items: readonly StoreDiscoverItem[];
  }>[];
}>;

export type StoreDiscoverSection = Readonly<{
  id: string;
  sourceId: string | null;
  categoryId: string | null;
  title: string | null;
  description: string | null;
  items: readonly StoreDiscoverItem[];
  /** Every member of the category, before this page's dedupe: what its own page lists. */
  total: number;
  deferred?: true;
}>;

export type StoreDiscoverPage = Readonly<{
  featured: Readonly<{ item: StoreDiscoverItem; reason: string }> | null;
  suggestions: readonly (StoreDiscoverItem & Readonly<{ because: RegistryProjectSuggestion['because'] }>)[];
  jobs: readonly StoreDiscoverJob[];
  sections: readonly StoreDiscoverSection[];
}>;

type CurationPage = Readonly<{
  sourceId: string;
  discovery: MarketplaceCatalogDiscoveryV1;
}>;
type HeldSuggestion = RegistryProjectSuggestion;

export function storeDiscoverKind(
  reference: MarketplaceCatalogReferenceV1,
): StoreDiscoverKind {
  switch (reference.type) {
    case 'registryItem':
      return reference.kind;
    case 'providerContribution':
      return 'provider';
    case 'agentContribution':
      return 'agent';
    case 'software':
      return 'software';
  }
}

function encodeReferencePart(value: string): string {
  return `${value.length}:${value}`;
}

function referenceKey(reference: MarketplaceCatalogReferenceV1): string {
  switch (reference.type) {
    case 'registryItem':
      return reference.version === undefined
        ? `r|${encodeReferencePart(reference.kind)}|${encodeReferencePart(reference.sourceId)}|${encodeReferencePart(reference.itemId)}`
        : `r|${encodeReferencePart(reference.kind)}|${encodeReferencePart(reference.sourceId)}|${encodeReferencePart(reference.itemId)}|v:${encodeReferencePart(reference.version)}`;
    case 'providerContribution':
      return `p|${encodeReferencePart(reference.contributionKey)}`;
    case 'agentContribution':
      return `a|${encodeReferencePart(reference.targetKey)}`;
    case 'software':
      return `s|${JSON.stringify(reference.value)}`;
  }
}

function place(sourceId: string, item: DiscoveryItem): StoreDiscoverItem {
  const kind = storeDiscoverKind(item.reference);
  return {
    key: referenceKey(item.reference),
    id: item.id,
    sourceId,
    reference: item.reference,
    kind,
    title: item.title,
    description: item.description?.trim() || null,
  };
}

export function storeDiscoverRegistryItem(summary: RegistryItemSummaryV1): StoreDiscoverItem {
  return place(summary.sourceId, { id: summary.itemId, title: summary.title,
    ...(summary.description === undefined ? {} : { description: summary.description }),
    reference: { type: 'registryItem', kind: summary.kind, sourceId: summary.sourceId, itemId: summary.itemId,
      ...(summary.version === undefined ? {} : { version: summary.version }) } });
}

function placeSelected(
  sourceId: string,
  items: readonly DiscoveryItem[],
  neededIds: ReadonlySet<string>,
): Map<string, StoreDiscoverItem> {
  const placed = new Map<string, StoreDiscoverItem>();
  if (neededIds.size === 0) return placed;
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i]!;
    if (neededIds.has(item.id)) {
      placed.set(item.id, place(sourceId, item));
    }
  }
  return placed;
}

function placeAll(sourceId: string, items: readonly DiscoveryItem[]): Map<string, StoreDiscoverItem> {
  const placed = new Map<string, StoreDiscoverItem>();
  for (const item of items) {
    placed.set(item.id, place(sourceId, item));
  }
  return placed;
}

function projectJob(
  sourceId: string,
  job: DiscoveryJob,
  items: ReadonlyMap<string, StoreDiscoverItem>,
): StoreDiscoverJob {
  const kinds: StoreDiscoverKind[] = [];
  const seenKinds = new Set<StoreDiscoverKind>();
  let ways = 0;
  const groups = job.groups.map((group) => {
    const groupItems: StoreDiscoverItem[] = [];
    for (let i = 0; i < group.items.length; i += 1) {
      const item = items.get(group.items[i]!);
      if (!item) continue;
      groupItems.push(item);
      ways += 1;
      if (!seenKinds.has(item.kind)) {
        seenKinds.add(item.kind);
        kinds.push(item.kind);
      }
    }
    return {
      title: group.title,
      description: group.description?.trim() || null,
      items: groupItems,
    };
  });
  return {
    id: job.id,
    sourceId,
    title: job.title,
    description: job.description,
    glyph: job.glyph,
    ways,
    kinds,
    groups,
  };
}

/**
 * Discover's order and dedupe (S40 §9): featured → suggestions → jobs → Happier picks → categories. An item's
 * first placement wins; a job's marks preview its choices and never consume them. Nothing is padded or invented:
 * an absent featured, an empty job or a fully placed category simply leaves its slot out.
 */
export function projectStoreDiscover(
  curation: readonly CurationPage[],
  held: readonly HeldSuggestion[],
): StoreDiscoverPage {
  const placed = new Set<string>();
  const claim = (item: StoreDiscoverItem): boolean => {
    if (placed.has(item.key)) return false;
    placed.add(item.key);
    return true;
  };
  const placedByPage = curation.map((page) => ({
    page,
    items: placeAll(page.sourceId, page.discovery.items),
  }));
  let featured: StoreDiscoverPage['featured'] = null;
  for (const { page, items } of placedByPage) {
    const chosen = page.discovery.featured;
    const projected = chosen ? items.get(chosen.item) : undefined;
    if (!chosen || !projected) continue;
    if (claim(projected)) featured = { item: projected, reason: chosen.reason };
    break;
  }
  const suggestions = held
    .map((suggestion) => ({ ...place(suggestion.sourceId, suggestion.item), because: suggestion.because }))
    .filter(claim);
  const jobs = listStoreDiscoverJobsFromPlaced(placedByPage);
  const picks: StoreDiscoverItem[] = [];
  const categories: StoreDiscoverSection[] = [];
  for (const { page, items } of placedByPage) {
    const categorized = new Set(
      page.discovery.categories.flatMap((category) => category.items),
    );
    for (const item of items.values())
      if (!categorized.has(item.id) && claim(item)) picks.push(item);
    for (const category of page.discovery.categories) {
      const members = category.items.flatMap((id) => items.get(id) ?? []);
      categories.push({
        id: `category:${storeEditorialGroupKey(page.sourceId, category.id)}`,
        sourceId: page.sourceId,
        categoryId: category.id,
        title: category.title,
        description: category.description?.trim() || null,
        items: members.filter(claim),
        total: members.length,
      });
    }
  }
  const sections = [
    ...(picks.length > 0
      ? [
          {
            id: 'picks',
            sourceId: null,
            categoryId: null,
            title: null,
            description: null,
            items: picks,
            total: picks.length,
          },
        ]
      : []),
    ...categories.filter((section) => section.items.length > 0),
  ];
  return { featured, suggestions, jobs, sections };
}

/** Every admitted item of one category or job, for its own page (no dedupe against Discover). */
export function findStoreDiscoverCategory(
  curation: readonly CurationPage[],
  categoryId: string,
  sourceId?: string | null,
): (StoreDiscoverSection & Readonly<{ sourceId: string; categoryId: string }>) | null {
  let matchedPage: CurationPage | null = null;
  let matchedCategory: MarketplaceCatalogDiscoveryV1['categories'][number] | null = null;
  for (let i = 0; i < curation.length; i += 1) {
    const page = curation[i]!;
    if (sourceId !== undefined && page.sourceId !== sourceId) continue;
    const category = page.discovery.categories.find((candidate) => candidate.id === categoryId);
    if (!category) continue;
    if (matchedPage !== null) return null;
    matchedPage = page;
    matchedCategory = category;
  }
  if (!matchedPage || !matchedCategory) return null;
  const neededIds = new Set(matchedCategory.items);
  const items = placeSelected(matchedPage.sourceId, matchedPage.discovery.items, neededIds);
  const members: StoreDiscoverItem[] = [];
  for (let i = 0; i < matchedCategory.items.length; i += 1) {
    const item = items.get(matchedCategory.items[i]!);
    if (item) members.push(item);
  }
  return {
    id: `category:${storeEditorialGroupKey(matchedPage.sourceId, matchedCategory.id)}`,
    sourceId: matchedPage.sourceId,
    categoryId: matchedCategory.id,
    title: matchedCategory.title,
    description: matchedCategory.description?.trim() || null,
    items: members,
    total: members.length,
    ...(matchedCategory.deferred ? { deferred: matchedCategory.deferred } : {}),
  };
}

export function findStoreDiscoverJob(
  curation: readonly CurationPage[],
  jobId: string,
  sourceId?: string | null,
): StoreDiscoverJob | null {
  let matchedPage: CurationPage | null = null;
  let matchedJob: DiscoveryJob | null = null;
  for (let i = 0; i < curation.length; i += 1) {
    const page = curation[i]!;
    if (sourceId !== undefined && page.sourceId !== sourceId) continue;
    const job = page.discovery.jobs.find((candidate) => candidate.id === jobId);
    if (!job) continue;
    if (matchedPage !== null) return null;
    matchedPage = page;
    matchedJob = job;
  }
  if (!matchedPage || !matchedJob) return null;
  const neededIds = new Set<string>();
  for (let i = 0; i < matchedJob.groups.length; i += 1) {
    const groupItems = matchedJob.groups[i]!.items;
    for (let j = 0; j < groupItems.length; j += 1) {
      neededIds.add(groupItems[j]!);
    }
  }
  return projectJob(
    matchedPage.sourceId,
    matchedJob,
    placeSelected(matchedPage.sourceId, matchedPage.discovery.items, neededIds),
  );
}

function listStoreDiscoverJobsFromPlaced(
  placedByPage: readonly Readonly<{ page: CurationPage; items: ReadonlyMap<string, StoreDiscoverItem> }>[],
): readonly StoreDiscoverJob[] {
  const placed = new Set<string>();
  return placedByPage.flatMap(({ page, items }) =>
    page.discovery.jobs
      .map((job) => projectJob(page.sourceId, job, items))
      .filter((job) => {
        if (job.ways === 0) return false;
        // Copies of an editorial job share its identity and native choices; a genuinely different
        // choice remains source-qualified even when its editorial id and words are the same.
        const key = JSON.stringify([job.id, job.title, job.description, job.glyph,
          job.groups.map(group => [group.title, group.description, group.items.map(item => item.key)])]);
        if (placed.has(key)) return false;
        placed.add(key);
        return true;
      }),
  );
}

export function listStoreDiscoverJobs(
  curation: readonly CurationPage[],
): readonly StoreDiscoverJob[] {
  return listStoreDiscoverJobsFromPlaced(
    curation.map((page) => ({ page, items: placeAll(page.sourceId, page.discovery.items) })),
  );
}
