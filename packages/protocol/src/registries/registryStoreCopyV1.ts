import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1 } from '../artifacts/artifactActionIdsV1.js';
import { ArtifactActionInputSchemasV1, type ArtifactDocumentV1Schema } from '../artifacts/artifactActionsV1.js';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { freezeWave2StoreArtifactContentV1, hashWave2StoreCopyContentV1 } from '../artifacts/artifactSharingV1.js';
import { materializeWorkBoardArtifactV1, readWorkBoardArtifactV1 } from '../boards/workBoardArtifactV1.js';
import { readBotTemplateArtifactV1 } from '../bots/templates/botTemplateV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { buildWidgetDefinitionArtifactHeaderV1 } from '../widgets/widgetDefinitionArtifactV1.js';
import { WidgetDefinitionV1StoredSchema } from '../widgets/widgetDefinitionV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from './registryActionsV1.js';
import { projectRegistryAssetPackListingV1 } from './registryAssetPackV1.js';
import { RegistryItemPointerV1Schema, type RegistryItemPointerV1 } from './registryContentRefV1.js';
import { RegistryCopyLineageV1Schema, hashRegistryCopyContentV1 } from './registryCopyLineageV1.js';
import { isWave2CommunityPayloadV1 } from './registryItemsV1.js';
import { WAVE2_COMMUNITY_ARTIFACT_KINDS_V1, type Wave2CommunityArtifactKindV1 } from './registrySourcesV1.js';

/** A Crew opens as a draft before it is saved, so its listing isn't copied in one step. */
export type StoreAdoptKindV1 = 'asset' | Exclude<Wave2CommunityArtifactKindV1, 'crew'>;
const STORE_ADOPT_KINDS_V1: readonly StoreAdoptKindV1[] = ['asset',
  ...WAVE2_COMMUNITY_ARTIFACT_KINDS_V1.filter((kind): kind is Exclude<Wave2CommunityArtifactKindV1, 'crew'> => kind !== 'crew')];

export const StoreAdoptInputV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(STORE_ADOPT_KINDS_V1),
  source: RegistryItemPointerV1Schema,
  /** Update this earlier copy of the same listing instead of adding another one. */
  replaceArtifactId: z.optional(z.string().check(z.minLength(1))),
  /** The person chose to lose what they changed in that copy. */
  discardChanges: z.optional(z.literal(true)),
}).check(z.refine(input => input.replaceArtifactId === undefined ? input.discardChanges === undefined : input.kind !== 'asset',
  { message: 'Only an earlier copy of a document can be updated in place.' })));
export const StoreAdoptResultV1Schema = lazyZodSchema(() => z.strictObject({ artifactId: z.string().check(z.minLength(1)) }));

type RegistryReadItem = z.infer<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)['registries.items.read']>['item'];

/** Project an exact public Registry item to the existing Account Artifact create contract. */
export function materializeStoreItemCopyV1(
  { kind, source }: Readonly<{ kind: 'asset' | Wave2CommunityArtifactKindV1; source: RegistryItemPointerV1 }>,
  item: RegistryReadItem,
  artifactId: string,
  scope: Readonly<{ serverId: string; accountId: string }>,
) {
  const publication = item.payload;
  if (publication.kind !== kind) return null;
  if (publication.kind === 'asset') {
    if (publication.version !== source.version) return null;
    return ArtifactActionInputSchemasV1[ARTIFACT_CREATE_ACTION_ID_V1].parse({
      artifactId,
      header: {
        kind: ASSET_PACK_ARTIFACT_KIND_V1,
        title: item.summary.title,
        assetPackMetadata: projectRegistryAssetPackListingV1(publication),
        storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(publication) } },
      },
      body: JSON.stringify(publication),
    });
  }
  if (!isWave2CommunityPayloadV1(publication) || publication.version !== source.version) return null;
  const { publishedAs: _publishedAs, storeCopy: _storeCopy, ...cleanHeader } = publication.header;
  let nextHeader: Record<string, unknown> = {
    ...cleanHeader,
    kind: publication.artifactKind,
  };
  let nextBody = publication.body;
  if (kind === 'widget') {
    let parsedJson: unknown;
    try { parsedJson = JSON.parse(publication.body); } catch { throw new Error('invalid_payload'); }
    const parsedWidget = WidgetDefinitionV1StoredSchema.safeParse(parsedJson);
    if (!parsedWidget.success) throw new Error('invalid_payload');
    const remapped = { ...parsedWidget.data, id: artifactId };
    nextHeader = {
      ...buildWidgetDefinitionArtifactHeaderV1(remapped),
    };
    nextBody = JSON.stringify(remapped);
  } else if (kind === 'botTemplate') {
    if (!readBotTemplateArtifactV1({ header: nextHeader, body: nextBody })) {
      throw new Error('invalid_payload');
    }
  } else if (kind === 'board') {
    let body: unknown;
    try { body = JSON.parse(publication.body); } catch { throw new Error('invalid_payload'); }
    if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('invalid_payload');
    const board = readWorkBoardArtifactV1({ artifactId: body.id, header: cleanHeader, body: nextBody });
    if (!board) throw new Error('invalid_payload');
    const copy = materializeWorkBoardArtifactV1(board, { ...scope, artifactId });
    nextHeader = { ...copy.header };
    nextBody = copy.body;
  }
  const baseContentHash = hashWave2StoreCopyContentV1(publication.kind, { artifactId, header: nextHeader, body: nextBody });
  if (!baseContentHash) throw new Error('invalid_payload');
  // Lineage records the recipient copy after the kind owner remaps its identity.
  return ArtifactActionInputSchemasV1[ARTIFACT_CREATE_ACTION_ID_V1].parse({
    artifactId, header: { ...nextHeader, storeCopy: { lineage: { source, baseContentHash } } }, body: nextBody,
  });
}

/** The next version of a listing for the copy the person already has; what they filed it under stays. */
export function replaceStoreItemCopyV1(
  input: Readonly<{ kind: Wave2CommunityArtifactKindV1; source: RegistryItemPointerV1; discardChanges?: true }>,
  item: RegistryReadItem,
  held: z.infer<typeof ArtifactDocumentV1Schema>,
  scope: Readonly<{ serverId: string; accountId: string }>,
) {
  const { kind, source, discardChanges } = input;
  const { artifactId, header, body, revision } = held;
  const stored = header.storeCopy;
  const lineage = RegistryCopyLineageV1Schema.safeParse(stored && typeof stored === 'object' && 'lineage' in stored ? stored.lineage : null).data;
  if (lineage?.source.sourceId !== source.sourceId || lineage.source.itemId !== source.itemId || typeof body !== 'string') return null;
  const content = freezeWave2StoreArtifactContentV1(kind, { artifactId, header, body });
  // Private choices the portable content leaves out (a Preset's secrets) are the person's changes too.
  const unchanged = content !== null && !content.removed?.length
    && hashRegistryCopyContentV1({ header: content.header, body: content.body }) === lineage.baseContentHash;
  if (!unchanged && !discardChanges) return { state: 'changed' as const };
  const next = materializeStoreItemCopyV1({ kind, source }, item, artifactId, scope);
  if (!next || !('body' in next)) return null;
  const personal = Object.fromEntries(Object.entries(header).filter(([key]) => !content || !(key in content.header)));
  return { state: 'ready' as const, update: ArtifactActionInputSchemasV1[ARTIFACT_UPDATE_ACTION_ID_V1].parse({
    artifactId, expectedRevision: revision, header: { ...personal, ...next.header }, body: next.body }) };
}
