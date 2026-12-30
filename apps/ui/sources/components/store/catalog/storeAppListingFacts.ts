import { HAPPIER_PICKS_SOURCE_ID, type DeploymentTemplateV1 } from '@happier-dev/protocol/registries';
import type { RegistryCatalogItemSummary } from '@/registries/registryBrandMark';
import { parseDocument } from 'yaml';
import { storeCuratedRegistryItems } from './storeRegistryCuration';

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

/** The words the catalog's curation wrote for this exact item's row, if any. */
export function curatedListingSentence(
  pages: Parameters<typeof storeCuratedRegistryItems>[0],
  item: Pick<RegistryCatalogItemSummary, 'kind' | 'sourceId' | 'itemId'>,
): string | null {
  for (const entry of storeCuratedRegistryItems(pages, item.kind)) {
    if (entry.sourceId === item.sourceId && entry.itemId === item.itemId) {
      return entry.description?.trim() || null;
    }
  }
  return null;
}

/** Public code hosts file a project under the account that makes it: `https://github.com/louislam/uptime-kuma`. */
const CODE_HOSTS: ReadonlySet<string> = new Set(['github.com', 'gitlab.com', 'codeberg.org', 'bitbucket.org']);

function projectAccount(projectUrl: string | null | undefined): string | null {
  const [, host = '', account = ''] = /^https:\/\/([^/]+)\/([^/?#]+)\/[^/?#]/.exec(projectUrl ?? '') ?? [];
  return CODE_HOSTS.has(host.toLowerCase()) ? account : null;
}

/**
 * The line under an App's name (lab store `h:detail`): who makes it, who vouches for it here, and the version the
 * install runs. Happier's own pick says so in place of the catalog it came through, which Source still names.
 */
export function appListingByline(input: Readonly<{
  summary: Pick<RegistryCatalogItemSummary, 'kind' | 'sourceId' | 'itemId' | 'publisher'>;
  curation: Parameters<typeof storeCuratedRegistryItems>[0];
  /** The App's own project: its repository, or its website where the catalog files the project there. */
  repository: string | null;
  website?: string | null;
  sourceTitle: string | null;
  version: string | null;
}>) {
  const { summary } = input;
  const pickedByHappier = input.curation.some(page => page.sourceId === HAPPIER_PICKS_SOURCE_ID
    && page.discovery.items.some(({ reference }) => reference.type === 'registryItem' && reference.kind === summary.kind
      && reference.sourceId === summary.sourceId && reference.itemId === summary.itemId));
  return {
    maker: summary.publisher?.name ?? projectAccount(input.repository) ?? projectAccount(input.website),
    pickedByHappier,
    sourceTitle: pickedByHappier ? null : input.sourceTitle,
    version: input.version,
  };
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
