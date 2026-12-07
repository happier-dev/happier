import { CommunityIndexRestrictedV1Schema, CommunityIndexSlugV1Schema,
  CommunityIndexVersionV1Schema } from './communityIndexV1.js';
import { RegistryFetchErrorV1 } from './registryListV1.js';
import { COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1, COMMUNITY_INDEX_HTTP_PATH_V1, type RegistrySourceV1 } from './registrySourcesV1.js';

const listingsPath = `${COMMUNITY_INDEX_HTTP_PATH_V1}/listings`;

export function isCommunityIndexCatalogUrlV1(catalogUrl: string): boolean {
  return new URL(catalogUrl).pathname === COMMUNITY_INDEX_CATALOG_HTTP_PATH_V1;
}

export function communityIndexListingUrlV1(catalogUrl: string, slug: string, version?: string): string {
  const parsedSlug = CommunityIndexSlugV1Schema.safeParse(slug);
  const parsedVersion = version === undefined ? undefined : CommunityIndexVersionV1Schema.safeParse(version);
  if (!parsedSlug.success || parsedVersion?.success === false) throw new RegistryFetchErrorV1({ state: 'invalid_source' });
  const path = `${listingsPath}/${parsedSlug.data}${parsedVersion ? `/versions/${encodeURIComponent(parsedVersion.data)}` : ''}`;
  return new URL(path, catalogUrl).href;
}

export function communityIndexVersionUrlV1(catalogUrl: string, slug: string, version?: string): string {
  const listing = communityIndexListingUrlV1(catalogUrl, slug, version);
  return version === undefined ? `${listing}/versions` : listing;
}

export function isCommunityIndexExactReadUrlV1(url: string, source: RegistrySourceV1 | undefined): boolean {
  if (source?.format !== 'happier-catalog' || !isCommunityIndexCatalogUrlV1(source.url)) return false;
  const target = new URL(url);
  return target.origin === new URL(source.url).origin && target.pathname.startsWith(`${listingsPath}/`);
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
