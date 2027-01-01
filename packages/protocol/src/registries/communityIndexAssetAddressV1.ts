import { ArtifactCreateIdV1Schema } from '../artifacts/artifactIdV1.js';
import { z } from '../zodRuntimePolicy.js';
import { CommunityIndexIndexedTextV1Schema } from './communityIndexListingMetadataV1.js';
import type { RegistryItemPointerV1 } from './registryContentRefV1.js';
import { COMMUNITY_INDEX_HTTP_PATH_V1 } from './registrySourcesV1.js';

export const CommunityIndexSlugV1Schema = CommunityIndexIndexedTextV1Schema.check(z.regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
  z.refine(value => !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value), 'UUIDs identify Artifact packs'));
export const CommunityIndexVersionV1Schema = CommunityIndexIndexedTextV1Schema.check(z.regex(/^[0-9A-Za-z][0-9A-Za-z._+-]*$/));

/** A public pack is keyed by its catalog and listing, independent of the installed Artifact. */
export function makeRegistryPublishedAssetPackIdV1(source: Pick<RegistryItemPointerV1, 'sourceId' | 'itemId'>): string | null {
  if (!source.sourceId) return null;
  try {
    return `${source.sourceId}/${encodeURIComponent(source.itemId)}`;
  } catch {
    return null;
  }
}

export function readRegistryPublishedAssetPackIdV1(packId: string): Pick<RegistryItemPointerV1, 'sourceId' | 'itemId'> | null {
  const separator = packId.lastIndexOf('/');
  if (separator <= 0) return null;
  try {
    const source = { sourceId: packId.slice(0, separator), itemId: decodeURIComponent(packId.slice(separator + 1)) };
    return makeRegistryPublishedAssetPackIdV1(source) === packId ? source : null;
  } catch {
    return null;
  }
}

/** Older public references carry the listing slug alone. Private Artifact references use a different reader. */
export function readRegistryPublishedAssetReferenceV1(reference: Readonly<{ packId: string; version: string }>) {
  if (ArtifactCreateIdV1Schema.safeParse(reference.packId).success) return null;
  const publication = readRegistryPublishedAssetPackIdV1(reference.packId);
  if (publication) return { ...publication, version: reference.version };
  const itemId = reference.packId;
  const slug = CommunityIndexSlugV1Schema.safeParse(itemId);
  const version = CommunityIndexVersionV1Schema.safeParse(reference.version);
  if (!slug.success || slug.data !== itemId || !version.success || version.data !== reference.version) return null;
  return { sourceId: null, itemId: slug.data, version: version.data };
}

/** The exact published member path is shared by signed-in and anonymous readers. */
export function readRegistryPublishedAssetMemberAddressV1(reference: Readonly<{ packId: string; version: string; assetId: string }>) {
  const publication = readRegistryPublishedAssetReferenceV1(reference);
  if (!publication || reference.assetId === '.' || reference.assetId === '..') return null;
  const slug = CommunityIndexSlugV1Schema.safeParse(publication.itemId);
  const version = CommunityIndexVersionV1Schema.safeParse(publication.version);
  if (!slug.success || slug.data !== publication.itemId || !version.success || version.data !== publication.version) return null;
  const path = `${COMMUNITY_INDEX_HTTP_PATH_V1}/assets/${publication.itemId}/versions/${encodeURIComponent(publication.version)}/${encodeURIComponent(reference.assetId)}`;
  return { ...publication, path };
}
