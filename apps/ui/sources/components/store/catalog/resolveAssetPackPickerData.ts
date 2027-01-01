import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import {
  PackAssetExpressionRefV1Schema,
  type PackAssetExpressionRefV1,
} from '@happier-dev/protocol/expressions/expressionRefV1';
import {
  RegistryAssetPackListingV1Schema,
  RegistryAssetPackPayloadV1Schema,
  readStoreArtifactCopyLineageV1,
  makeRegistryPublishedAssetPackIdV1,
  type RegistryAssetPackPayloadV1,
} from '@happier-dev/protocol/registries';
import {
  buildComposerPackExpressionKeyV1, ComposerAttachmentKeyV1Schema,
} from '@happier-dev/protocol/runtime/input/composerAttachmentV1';
import { RegistryExpressionItemTypeV1Schema } from '@happier-dev/protocol/registries/assetItemTypesV1';
import { packAssetKey } from '@happier-dev/plugin-ui/presentation';
import { readArtifactAccessCapabilities } from '@/sync/domains/artifacts/artifactAccessCapabilities';
import type { DecryptedArtifact } from '@/sync/domains/artifacts/artifactTypes';

export { packAssetKey };

export type InstalledAssetPack = Readonly<{
  packId: string;
  publishedPackId?: string;
  pack: RegistryAssetPackPayloadV1;
}>;
/** An installed asset pack with the display title shown in Store and expression pickers. */
export type InstalledAssetPackEntry = InstalledAssetPack &
  Readonly<{ title: string }>;
export type InstalledAssetPackMember =
  RegistryAssetPackPayloadV1['items'][number];
type PickerAssetType = Extract<
  RegistryAssetPackPayloadV1['itemType'],
  'emoji' | 'sticker'
>;

export type InstalledAssetPackArtifactLike = Pick<
  DecryptedArtifact,
  'id' | 'title' | 'rawHeader' | 'body' | 'owner' | 'access'
>;

export function installedAssetPackTitle(artifact: Omit<InstalledAssetPackArtifactLike, 'body'>): string {
  const headerTitle = typeof artifact.rawHeader?.title === 'string' ? artifact.rawHeader.title.trim() : '';
  return artifact.title?.trim() || headerTitle || artifact.id;
}

export function projectInstalledAssetPackHeader(artifact: Omit<InstalledAssetPackArtifactLike, 'body'>) {
  const storeCopy = artifact.rawHeader?.storeCopy;
  const lineage = readStoreArtifactCopyLineageV1(artifact.rawHeader ?? undefined);
  const listing = RegistryAssetPackListingV1Schema.safeParse(artifact.rawHeader?.assetPackMetadata);
  return {
    packId: artifact.id,
    title: installedAssetPackTitle(artifact),
    itemType: listing.success ? listing.data.itemType : null,
    publication: lineage ? { ...lineage.source, packId: makeRegistryPublishedAssetPackIdV1(lineage.source) } : null,
    // A pack the Account made itself (Design's Save as pack) carries no Store copy header; a shared one is not ours.
    madeHere: storeCopy === undefined && readArtifactAccessCapabilities(artifact).isOwner,
  };
}

/**
 * The single parser from an admitted Account `asset_pack.v1` Artifact into its validated Store pack entry.
 * Returns null for non-asset artifacts, unloaded bodies, or invalid payloads.
 */
export function parseInstalledAssetPackArtifact(
  artifact: InstalledAssetPackArtifactLike,
): InstalledAssetPackEntry | null {
  if (artifact.rawHeader?.kind !== ASSET_PACK_ARTIFACT_KIND_V1) return null;
  if (typeof artifact.body !== 'string' || artifact.body.trim().length === 0)
    return null;
  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(artifact.body);
  } catch {
    return null;
  }
  const parsed = RegistryAssetPackPayloadV1Schema.safeParse(parsedJson);
  if (!parsed.success) return null;
  const { packId, title, publication } = projectInstalledAssetPackHeader(artifact);
  const publishedPackId = publication?.version === parsed.data.version ? publication.packId : undefined;
  return { packId, title, pack: parsed.data, ...(publishedPackId ? { publishedPackId } : {}) };
}

/** Projects all admitted Account `asset_pack.v1` Artifacts with loaded bodies into installed pack entries. */
export function readInstalledAssetPacksFromArtifacts(
  artifacts: Readonly<Record<string, InstalledAssetPackArtifactLike>>,
): readonly InstalledAssetPackEntry[] {
  const packs: InstalledAssetPackEntry[] = [];
  for (const artifact of Object.values(artifacts)) {
    const entry = parseInstalledAssetPackArtifact(artifact);
    if (entry) packs.push(entry);
  }
  return packs;
}

/**
 * The one installed-member projection: the exact portable reference a picker shows, sends and remembers for a
 * member of an installed pack, or null when the member cannot be stored.
 */
export function projectInstalledPackMember(
  { packId, publishedPackId, pack }: InstalledAssetPack,
  member: InstalledAssetPackMember,
): PackAssetExpressionRefV1 | null {
  const ref = PackAssetExpressionRefV1Schema.safeParse({
    kind: 'pack_asset',
    packId: publishedPackId ?? packId,
    assetId: member.id,
    version: pack.version,
    label: member.label.trim(),
  });
  if (!ref.success) return null;
  if (RegistryExpressionItemTypeV1Schema.safeParse(pack.itemType).success
    && !ComposerAttachmentKeyV1Schema.safeParse(buildComposerPackExpressionKeyV1(ref.data)).success) return null;
  return ref.data;
}

/** Projects the Store payloads already admitted to the Account's installed collection. */
export function resolveAssetPackPickerData(
  installed: readonly InstalledAssetPack[],
  itemType: PickerAssetType,
  recent: readonly PackAssetExpressionRefV1[],
): Readonly<{
  items: readonly PackAssetExpressionRefV1[];
  recent: readonly PackAssetExpressionRefV1[];
}> {
  const items = new Map<string, PackAssetExpressionRefV1>();
  for (const entry of installed) {
    const { pack } = entry;
    if (pack.itemType !== itemType) continue;
    for (const member of pack.items) {
      const ref = projectInstalledPackMember(entry, member);
      if (ref) items.set(packAssetKey(ref), ref);
    }
  }
  const recentItems = new Map<string, PackAssetExpressionRefV1>();
  for (const ref of recent) {
    const key = packAssetKey(ref);
    const current = items.get(key);
    if (current) recentItems.set(key, current);
  }
  return { items: [...items.values()], recent: [...recentItems.values()] };
}

export function readPackAssetKey(itemRef: string): Readonly<{ packId: string; assetId: string; version: string }> | undefined {
    try {
        const key: unknown = JSON.parse(itemRef);
        if (!Array.isArray(key) || key.length !== 3) return;
        const [packId, assetId, version]: unknown[] = key;
        if (typeof packId === 'string' && typeof assetId === 'string' && typeof version === 'string'
            && packAssetKey({ packId, assetId, version }) === itemRef) return { packId, assetId, version };
    } catch { /* An unknown item reference has no pack to acquire. */ }
}
