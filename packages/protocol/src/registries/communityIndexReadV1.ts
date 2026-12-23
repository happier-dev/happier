import { ArtifactCreateIdV1Schema } from '../artifacts/artifactIdV1.js';
import { z } from '../zodRuntimePolicy.js';
import { COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, CommunityIndexNotFoundV1Schema,
  CommunityIndexPresentUserReportInputV1Schema, CommunityIndexRestrictedV1Schema,
  CommunityIndexSlugV1Schema, CommunityIndexVersionV1Schema } from './communityIndexV1.js';
import type { RegistryHttpResultV1 } from './formats/registryFormatAdapterV1.js';
import type { RegistryItemPointerV1 } from './registryContentRefV1.js';
import { RegistryFetchErrorV1 } from './registryListV1.js';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, COMMUNITY_INDEX_HTTP_PATH_V1, type RegistrySourceV1, type RegistrySourceDescriptorV1 } from './registrySourcesV1.js';

const listingsPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;
const missingUpdateRoute = z.strictObject({
  error: z.literal('Not found'),
  path: z.literal(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1),
  method: z.literal('POST'),
});

export function isCommunityIndexCatalogUrlV1(catalogUrl: string): boolean {
  return new URL(catalogUrl).pathname === COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1;
}

/** Community publication storage refuses different bytes under an existing version. */
export function hasImmutableRegistryPublicationVersionsV1(source: RegistrySourceDescriptorV1 | undefined): boolean {
  return Boolean(source && !('packageContent' in source) && source.format === 'happier-catalog'
    && isCommunityIndexCatalogUrlV1(source.url));
}

export function communityIndexListingUrlV1(catalogUrl: string, slug: string, version?: string): string {
  const parsedSlug = CommunityIndexSlugV1Schema.safeParse(slug);
  const parsedVersion = version === undefined ? undefined : CommunityIndexVersionV1Schema.safeParse(version);
  if (!parsedSlug.success || parsedVersion?.success === false) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  const path = `${listingsPath}/${parsedSlug.data}${parsedVersion ? `/versions/${encodeURIComponent(parsedVersion.data)}` : ''}`;
  return new URL(path, catalogUrl).href;
}

/** The public report route and body used by App and Website. */
export function communityIndexPublicReportRequestV1(catalogUrl: string, slug: string, input: unknown) {
  const report = CommunityIndexPresentUserReportInputV1Schema.parse(input);
  const url = communityIndexListingUrlV1(catalogUrl, slug);
  return report.kind === 'copyright_dmca'
    ? { url: `${url}/dmca`, body: { details: report.details } }
    : { url: `${url}/report`, body: report };
}

export function communityIndexVersionUrlV1(catalogUrl: string, slug: string, version?: string, creatorProfile?: true, listingDetails?: true): string {
  const listing = communityIndexListingUrlV1(catalogUrl, slug, version);
  const exact = version === undefined ? `${listing}/versions` : listing;
  if (!creatorProfile && !listingDetails) return exact;
  const url = new URL(exact);
  if (creatorProfile) url.searchParams.set('creatorProfile', '1');
  if (listingDetails) url.searchParams.set('listingDetails', '1');
  return url.href;
}

export function isCommunityIndexExactReadUrlV1(url: string, source: RegistrySourceV1 | undefined): boolean {
  if (source?.format !== 'happier-catalog' || !isCommunityIndexCatalogUrlV1(source.url)) return false;
  const target = new URL(url);
  return target.origin === new URL(source.url).origin && target.pathname.startsWith(`${listingsPath}/`);
}

/** A missing Index endpoint means the source is unavailable. Exact items retain not_found. */
export function readCommunityIndexCatalogFailureV1(status: number, url: string, source: RegistrySourceV1 | undefined) {
  if (status === 404 && source?.format === 'happier-catalog' && source.url === url && isCommunityIndexCatalogUrlV1(url)) {
    return { state: 'unreachable' as const };
  }
  return undefined;
}

export async function readCommunityIndexHttpRefusalV1(response: Readonly<{
  status: number; json(): Promise<unknown>;
}>) {
  if (response.status === 404) return { state: 'not_found' as const };
  if (response.status !== 403) return undefined;
  let value: unknown;
  try { value = await response.json(); } catch { return undefined; }
  const parsed = CommunityIndexRestrictedV1Schema.safeParse(value);
  if (parsed.success) return { state: 'restricted' as const, reason: parsed.data.reason };
  return undefined;
}

/** A deployed Home without this operation returns its generic route-level 404. */
export async function readCommunityIndexUpdatePostRefusalV1(url: string, source: RegistrySourceV1 | undefined,
  response: Readonly<{ status: number; json(): Promise<unknown> }>): Promise<Exclude<RegistryHttpResultV1<unknown>, { ok: true }> | undefined> {
  if (new URL(url).pathname !== COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1 || !isCommunityIndexExactReadUrlV1(url, source)) return;
  if (response.status === 404) {
    let value: unknown;
    try { value = await response.json(); } catch { return; }
    if (missingUpdateRoute.safeParse(value).success) return { ok: false, status: { state: 'not_found' }, routeMissing: true };
    if (CommunityIndexNotFoundV1Schema.safeParse(value).success) return { ok: false, status: { state: 'not_found' } };
  }
  if (response.status === 403) {
    const refusal = await readCommunityIndexHttpRefusalV1(response);
    if (refusal) return { ok: false, status: refusal };
  }
}

/** A public pack is keyed by its catalog and listing, independent of the installed Artifact. */
export function makeRegistryPublishedAssetPackIdV1(source: Pick<RegistryItemPointerV1, 'sourceId' | 'itemId'>): string | null {
  const slug = CommunityIndexSlugV1Schema.safeParse(source.itemId);
  return slug.success && slug.data === source.itemId ? `${source.sourceId}/${slug.data}` : null;
}

export function readRegistryPublishedAssetPackIdV1(packId: string): Pick<RegistryItemPointerV1, 'sourceId' | 'itemId'> | null {
  const separator = packId.lastIndexOf('/');
  if (separator <= 0) return null;
  const source = { sourceId: packId.slice(0, separator), itemId: packId.slice(separator + 1) };
  return makeRegistryPublishedAssetPackIdV1(source) === packId ? source : null;
}

/** Older public references carry the listing slug alone. Private Artifact references use a different reader. */
export function readRegistryPublishedAssetReferenceV1(reference: Readonly<{ packId: string; version: string }>) {
  if (ArtifactCreateIdV1Schema.safeParse(reference.packId).success) return null;
  const publication = readRegistryPublishedAssetPackIdV1(reference.packId);
  const itemId = publication?.itemId ?? reference.packId;
  const slug = CommunityIndexSlugV1Schema.safeParse(itemId);
  const version = CommunityIndexVersionV1Schema.safeParse(reference.version);
  if (!slug.success || slug.data !== itemId || !version.success || version.data !== reference.version) return null;
  return { sourceId: publication?.sourceId ?? null, itemId: slug.data, version: version.data };
}

/** The exact published member path is shared by signed-in and anonymous readers. */
export function readRegistryPublishedAssetMemberAddressV1(reference: Readonly<{ packId: string; version: string; assetId: string }>) {
  const publication = readRegistryPublishedAssetReferenceV1(reference);
  if (!publication || reference.assetId === '.' || reference.assetId === '..') return null;
  const path = `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${publication.itemId}/versions/${encodeURIComponent(publication.version)}/${encodeURIComponent(reference.assetId)}`;
  return { ...publication, path };
}
