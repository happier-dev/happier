import type { DeploymentTemplateV1 } from '@happier-dev/protocol/registries';
import type { MarketplaceCatalogReferenceV1 } from '@happier-dev/protocol/marketplace';
import { parseDocument } from 'yaml';

/** A catalog pin identifies template content rather than an App release. */
const CATALOG_PIN = /^(?:sha\d+:)?[0-9a-f]{7,}$/i;

/**
 * What an App's listing says about its version and source. A template catalog's index is where the listing came from,
 * not the App's own project: it is named as the source rather than linked as though it were the App.
 */
export function appListingCatalogFacts(input: Readonly<{
  version?: string | null;
  appVersion?: string | null;
  repository?: string | null;
  catalog?: Readonly<{ title: string; url?: string }> | null;
}>) {
  const version = input.version && input.version !== '0.0.0' && !CATALOG_PIN.test(input.version)
    ? input.version : input.appVersion ?? null;
  const repository = input.repository && input.repository !== input.catalog?.url ? input.repository : null;
  return { version, repository, sourceTitle: input.catalog?.title ?? null };
}

/** The identity header holds one sentence at two lines; a summary that wouldn't fit reads in full in the body instead. */
const PURPOSE_FITS = 110;

/**
 * The header's one sentence and the body's prose. The curated sentence the App's row shows leads when the catalog's
 * curation has one; the upstream description then reads in full after the facts, never cut short in the header.
 */
export function appListingProse(input: Readonly<{ curated?: string | null; summary?: string | null; about?: string | null }>) {
  const curated = input.curated?.trim() || null;
  const summary = input.summary?.trim() || null;
  const about = input.about?.trim() || null;
  if (curated !== null) {
    const body = about ?? summary;
    return { purpose: curated, about: body === curated ? null : body };
  }
  const fits = summary !== null && summary.length <= PURPOSE_FITS;
  return { purpose: fits ? summary : null, about: fits && about === summary ? null : about ?? (fits ? null : summary) };
}

type CurationPages = readonly Readonly<{ discovery: Readonly<{ items: readonly Readonly<{
  reference: MarketplaceCatalogReferenceV1; description?: string }>[] }> }>[];

/** The words the catalog's curation wrote for this exact item (its row's sentence), if any. */
export function curatedListingSentence(pages: CurationPages,
  item: Readonly<{ kind: string; sourceId: string; itemId: string }>): string | null {
  for (const page of pages) for (const entry of page.discovery.items) {
    const ref = entry.reference;
    if (ref.type === 'registryItem' && ref.kind === item.kind && ref.sourceId === item.sourceId && ref.itemId === item.itemId) {
      const sentence = entry.description?.trim();
      if (sentence) return sentence;
    }
  }
  return null;
}

export type AppListingHeadlineFact =
  | Readonly<{ key: 'runs'; services: number }>
  | Readonly<{ key: 'needs'; memoryBytes: number }>
  | Readonly<{ key: 'licence'; license: string }>;

/** The strip under the action: only facts no row below states again (a fact appears once). */
export function appListingHeadlineFacts(input: Readonly<{ services: number; memoryBytes?: number | null; license?: string | null }>):
  readonly AppListingHeadlineFact[] {
  return [
    ...(input.services > 0 ? [{ key: 'runs' as const, services: input.services }] : []),
    ...(input.memoryBytes ? [{ key: 'needs' as const, memoryBytes: input.memoryBytes }] : []),
    ...(input.license ? [{ key: 'licence' as const, license: input.license }] : []),
  ];
}

/**
 * The image the main service runs, as the Compose names it: its tag, or pinned to an exact digest. Unknown (null) when
 * the Compose has no single main service or chooses the image at deploy time.
 */
export function appListingImage(compose: DeploymentTemplateV1['compose']): Readonly<{ reference: string; tag: string | null; pinned: boolean }> | null {
  const service = compose.primaryService ?? (compose.services.length === 1 ? compose.services[0] : undefined);
  if (!service) return null;
  const document = parseDocument(compose.document);
  if (document.errors.length > 0) return null;
  const image = document.getIn(['services', service, 'image']);
  if (typeof image !== 'string' || !image.trim() || image.includes('$')) return null;
  const reference = image.trim();
  const name = reference.split('@', 1)[0]!;
  const colon = name.lastIndexOf(':');
  const rawTag = colon > name.lastIndexOf('/') ? name.slice(colon + 1) : null;
  const tag = rawTag !== null && /^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(rawTag) ? rawTag : null;
  return { reference, tag, pinned: reference.includes('@') };
}

/** Read the explicit tag of the main service; catalog pins and digest-only references have no display tag. */
export function appListingImageTag(compose: DeploymentTemplateV1['compose']): string | null {
  return appListingImage(compose)?.tag ?? null;
}
