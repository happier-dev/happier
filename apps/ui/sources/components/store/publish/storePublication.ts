import type { PortableStartOmissionV1 } from '@happier-dev/protocol/artifacts/portableStartArtifactsV1';
import type { PortableCrewOmittedRoleRowV1, PortableCrewV1 } from '@happier-dev/protocol/artifacts/portableCrewV1';
import { computeSha256HexDigest } from '@happier-dev/protocol/crypto/canonicalDigest';
import type { SetupNeedsV1 } from '@happier-dev/protocol/sessions/creation/setupNeedsV1';
import {
  CommunityIndexSlugV1Schema,
  StorePublishedAsV1Schema,
  type StorePublishedAsV1,
  projectRegistryAssetPackListingV1,
  type CommunityIndexPublishInputV1,
  type HappierCatalogV1,
  type RegistryItemPayloadV1,
  type Wave2CommunityArtifactKindV1,
} from '@happier-dev/protocol/registries';
import { formatAppDataBytes } from '@/utils/datetime/formatAppDataBytes';

import type { CommunityIndexPublisherFailure } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { resolveActionExecutionErrorMessage } from '@/sync/ops/actions/resolveActionExecutionFailureMessage';
import { t } from '@/text';

import { storeGalleryMetadata, type StoreListingGallery } from './storeListingGallery';

/**
 * The exact public payload from the kind owner, with its inventory of omitted content when available.
 */
export type StorePublication = Readonly<{
  registryKind: 'designTemplate' | 'designSystem' | 'workflow' | 'asset' | 'theme' | Wave2CommunityArtifactKindV1;
  payload: RegistryItemPayloadV1 & Readonly<{ version: string }>;
  removed?: readonly Readonly<{ label: string; detail?: string }>[];
  crew?: Readonly<{
    /** The private Crew this copy was read from. */
    crewId: string;
    copy: PortableCrewV1;
    omittedRoleRows?: readonly PortableCrewOmittedRoleRowV1[];
    roles: number;
    presets: number;
    rows: number;
    authoredNeeds?: SetupNeedsV1;
    needs?: SetupNeedsV1;
    mcpServerIds: readonly string[];
    omissions: readonly PortableStartOmissionV1[];
  }>;
}>;

export function readArtifactPublishedAs(header: Readonly<Record<string, unknown>>): StorePublishedAsV1 | undefined {
  const metadata = header.metadata;
  const candidate = metadata && typeof metadata === 'object' && 'publishedAs' in metadata
    ? (metadata as Record<string, unknown>).publishedAs
    : header.publishedAs;
  const parsed = StorePublishedAsV1Schema.safeParse(candidate);
  return parsed.success ? parsed.data : undefined;
}

export const STORE_PUBLISH_LICENCES = ['ccBy', 'cc0', 'mit', 'custom'] as const;
export type StorePublishLicence = (typeof STORE_PUBLISH_LICENCES)[number];
const LICENCE_NAMES: Readonly<
  Record<Exclude<StorePublishLicence, 'custom'>, string>
> = { ccBy: 'CC BY 4.0', cc0: 'CC0', mit: 'MIT' };

export type StorePublishDraft = Readonly<{
  title: string;
  summary: string;
  description: string;
  tags: string;
  category?: string;
  gallery?: StoreListingGallery;
  licence: StorePublishLicence;
  customLicence: string;
  byline: string;
}>;

/** The listing's address follows its title, in the index's slug alphabet. */
export function deriveStoreListingSlug(title: string): string {
  const normalized = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const slug = normalized
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/, '');
  // Keep different localized titles distinct when their letters cannot appear in the slug.
  if (!/(?![a-z])\p{Letter}/u.test(normalized) && CommunityIndexSlugV1Schema.safeParse(slug).success) return slug;
  return `item-${computeSha256HexDigest(title.normalize('NFC'))}`;
}

export function storePublishLicenceName(
  draft: Pick<StorePublishDraft, 'licence' | 'customLicence'>,
): string {
  return draft.licence === 'custom'
    ? draft.customLicence.trim()
    : LICENCE_NAMES[draft.licence];
}

/** A listing's stored licence name as the licence choice that names it; any other name is a custom licence. */
export function readStorePublishLicence(
  name: string,
): Pick<StorePublishDraft, 'licence' | 'customLicence'> {
  const known = (Object.keys(LICENCE_NAMES) as Exclude<StorePublishLicence, 'custom'>[]).find(
    (id) => LICENCE_NAMES[id] === name,
  );
  return known ? { licence: known, customLicence: '' } : { licence: 'custom', customLicence: name };
}

/** The Community Index's typed refusal in the person's words (Publish and My listings share it). */
export function storePublishFailureMessage(failure: CommunityIndexPublisherFailure, target?: 'listing'): string {
  if (target === 'listing' && (failure.code === 'not_found' || failure.code === 'community_index_not_found'))
    return t('capabilities.store.community.publish.errors.listing_unavailable');
  // Trying again cannot help here: the Home has to be linked first.
  if (failure.code === 'action' && failure.failure.errorCode === 'directory_identity_not_linked')
    return t('capabilities.store.community.publish.errors.home_not_linked');
  if (failure.code === 'action')
    return resolveActionExecutionErrorMessage(failure.failure, t('capabilities.store.community.publish.errors.failed'));
  if (failure.code === 'quota_exceeded')
    return t('capabilities.store.community.publish.errors.quota_exceeded', {
      used: formatAppDataBytes(failure.quota.usedBytes, { kind: 'storage' }),
      limit: formatAppDataBytes(failure.quota.limitBytes, { kind: 'storage' }),
    });
  // Only the verification check answers this one, never a publisher's own request.
  if (failure.code === 'community_index_publication_changed')
    return t('capabilities.store.community.publish.errors.failed');
  if (failure.code === 'legacy_run_when_requires_manual_migration')
    return t('workflows.issue.legacy_run_when_requires_manual_migration');
  const code = failure.code === 'community_index_not_found' ? 'not_found' : failure.code;
  return t(`capabilities.store.community.publish.errors.${code}`);
}

/** Keep exact saved tags at comma boundaries and normalize newly typed tags. */
export function readStoreListingTags(value: string, savedTags: readonly string[] = []): string[] {
  // A saved tag can span more than one comma-separated segment.
  const longestFirst = [...savedTags].sort((a, b) => b.length - a.length);
  const tags = new Set<string>();
  const retained = new Set<string>();
  let remaining = value.trim();
  while (remaining) {
    const saved = longestFirst.find(tag => remaining.startsWith(tag)
      && (remaining.length === tag.length || remaining.slice(tag.length).trimStart().startsWith(',')));
    const separator = remaining.indexOf(',', saved?.length ?? 0);
    const tag = saved ?? (separator < 0 ? remaining : remaining.slice(0, separator)).trim().toLowerCase();
    if (tag) tags.add(tag);
    if (saved) retained.add(saved);
    if (separator < 0) break;
    remaining = remaining.slice(separator + 1).trimStart();
  }
  const retainedNames = new Set([...retained].map(tag => tag.toLowerCase()));
  return [...tags].filter(tag => retained.has(tag) || !retainedNames.has(tag));
}

/** The listing the person confirmed, or null while a required fact is still missing. */
export function buildStorePublishInput(
  draft: StorePublishDraft,
  publication: StorePublication,
): CommunityIndexPublishInputV1 | null {
  const title = draft.title.trim();
  const license = storePublishLicenceName(draft);
  const publisherByline = draft.byline.trim();
  if (!title || !license || !publisherByline) return null;
  return {
    slug: deriveStoreListingSlug(title),
    kind: publication.registryKind,
    title,
    summary: draft.summary.trim(),
    markdownDescription: draft.description,
    ...storeGalleryMetadata(draft.gallery),
    tags: readStoreListingTags(draft.tags),
    category: draft.category?.trim() || null,
    license,
    publisherByline,
    version: publication.payload.version,
    payload: publication.payload,
  };
}

/** The same listing as a catalog of one, for a static host. The catalog format has no place for images, tags or a long description. */
export function buildStoreCatalogFile(listing: CommunityIndexPublishInputV1): HappierCatalogV1 {
  const { slug, kind, title, summary, category, license, publisherByline, version, payload } = listing;
  return { v: 1, kind: 'happier-catalog', items: [{
    // A reader binds the source id of the catalog it opened.
    summary: { sourceId: 'catalog', kind, itemId: slug, title, ...(summary ? { description: summary } : {}), version,
      ...(category ? { category } : {}), publisher: { name: publisherByline }, license,
      ...(payload.kind === 'asset' ? { assetPackMetadata: projectRegistryAssetPackListingV1(payload) } : {}) },
    payload,
  }] };
}
