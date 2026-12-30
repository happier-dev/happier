import { z } from '../zodRuntimePolicy.js';
import { COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1, CommunityIndexNotFoundV1Schema,
  CommunityIndexPresentUserReportInputV1Schema, CommunityIndexRestrictedV1Schema } from './communityIndexV1.js';
import { CommunityIndexSlugV1Schema, CommunityIndexVersionV1Schema } from './communityIndexAssetAddressV1.js';
import type { RegistryHttpResultV1 } from './formats/registryFormatAdapterV1.js';
import { RegistryFetchErrorV1 } from './registryListV1.js';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, COMMUNITY_INDEX_HTTP_PATH_V1, isCommunityIndexCatalogUrlV1, type RegistrySourceV1, type RegistrySourceDescriptorV1, type RegistryRemoteSourceDescriptorV1 } from './registrySourcesV1.js';

const listingsPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;
const missingUpdateRoute = z.strictObject({
  error: z.literal('Not found'),
  path: z.literal(COMMUNITY_INDEX_LISTING_UPDATES_HTTP_PATH_V1),
  method: z.literal('POST'),
});

export { isCommunityIndexCatalogUrlV1 };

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

/** Built-in Index endpoints can be absent on a deployment. Sources added by the person still report an outage. */
export function readCommunityIndexCatalogFailureV1(status: number, url: string,
  source: (RegistrySourceV1 & Partial<Pick<RegistryRemoteSourceDescriptorV1, 'origin'>>) | undefined) {
  if (status === 404 && source?.format === 'happier-catalog' && source.url === url && isCommunityIndexCatalogUrlV1(url)) {
    return { state: source.origin?.kind === 'built_in' ? 'not_found' as const : 'unreachable' as const };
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

export {
  makeRegistryPublishedAssetPackIdV1,
  readRegistryPublishedAssetMemberAddressV1,
  readRegistryPublishedAssetPackIdV1,
  readRegistryPublishedAssetReferenceV1,
} from './communityIndexAssetAddressV1.js';
