import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '../actions/actionIds.js';
import { buildApprovalProfileArtifactHeaderV1, readApprovalProfileArtifactV1 } from '../actions/approvalProfileArtifactV1.js';
import type { ActionExecutorContext, ActionExecutorDeps } from '../actions/executor/types.js';
import { ARTIFACT_CREATE_ACTION_ID_V1, ARTIFACT_UPDATE_ACTION_ID_V1 } from '../artifacts/artifactActionIdsV1.js';
import { ArtifactActionInputSchemasV1, type ArtifactDocumentV1Schema } from '../artifacts/artifactActionsV1.js';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '../artifacts/artifactKindV1.js';
import { ArtifactRevisionV1Schema, type ArtifactRevisionV1 } from '../artifacts/artifactRevisionV1.js';
import { freezeWave2StoreArtifactContentV1, hashWave2StoreCopyContentV1, isUnchangedWave2StoreCopyContentV1 } from '../artifacts/artifactSharingV1.js';
import { materializeWorkBoardArtifactV1, readWorkBoardArtifactV1 } from '../boards/workBoardArtifactV1.js';
import { projectBotTemplateArtifactHeaderV1, readBotTemplateArtifactV1 } from '../bots/templates/botTemplateV1.js';
import { buildLaunchProfileArtifactHeaderV1, readLaunchProfileArtifactV1 } from '../launchProfiles/launchProfileArtifactV1.js';
import { lazyZodSchema } from '../lazyZodSchema.js';
import { buildRoleArtifactHeaderV1, readStoredRoleBodyV1 } from '../prompts/roles/roleArtifactV1.js';
import { buildWidgetDefinitionArtifactHeaderV1 } from '../widgets/widgetDefinitionArtifactV1.js';
import { WidgetDefinitionV1StoredSchema } from '../widgets/widgetDefinitionV1.js';
import { z } from '../zodRuntimePolicy.js';
import type { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1 } from './registryActionsV1.js';
import { projectRegistryAssetPackListingV1 } from './registryAssetPackV1.js';
import { RegistryItemPointerV1Schema, type RegistryItemPointerV1 } from './registryContentRefV1.js';
import { hashRegistryCopyContentV1, type RegistryCopyLineageV1 } from './registryCopyLineageV1.js';
import { isWave2CommunityPayloadV1 } from './registryItemsV1.js';
import { findCommunityIndexRegistrySourceV1, resolveLegacyRegistrySourceRefV1, WAVE2_COMMUNITY_ARTIFACT_KINDS_V1,
  type RegistrySourceDescriptorV1, type Wave2CommunityArtifactKindV1 } from './registrySourcesV1.js';

/** Capture the Index serving the exact read and record use after the copy is saved. */
export function captureStoreCommunityUseV1(
  source: RegistryItemPointerV1,
  deps: Pick<ActionExecutorDeps, 'homeDomainAction' | 'resolveConnectedStoreUseDestination'>,
  context: ActionExecutorContext,
) {
  let useSource: RegistrySourceDescriptorV1 | undefined;
  let homeIndexUrl: string | undefined;
  type ReadSources = NonNullable<Parameters<NonNullable<ActionExecutorDeps['registryActionExecute']>>[0]['onReadSources']>;
  const onReadSources: ReadSources | undefined = deps.homeDomainAction ? (sources, home) => {
    const sourceId = resolveLegacyRegistrySourceRefV1(source.sourceId);
    useSource = sources.find(entry => entry.id === sourceId);
    homeIndexUrl = home?.url;
  } : undefined;
  return { onReadSources, record: async () => {
    if (useSource) await recordStoreCommunityUseV1(useSource, homeIndexUrl, source.itemId, deps, context);
  } };
}

export async function recordStoreCommunityUseV1(
  source: RegistrySourceDescriptorV1,
  homeIndexUrl: string | undefined,
  slug: string,
  deps: Pick<ActionExecutorDeps, 'homeDomainAction' | 'resolveConnectedStoreUseDestination'>,
  context: ActionExecutorContext,
): Promise<void> {
  if (!deps.homeDomainAction) return;
  try {
    const home = homeIndexUrl !== undefined && findCommunityIndexRegistrySourceV1([source], homeIndexUrl) !== undefined;
    const destination = home ? undefined : await deps.resolveConnectedStoreUseDestination?.(source, context);
    if (home || destination) {
      await deps.homeDomainAction({ actionId: COMMUNITY_INDEX_ACTION_IDS_V1.use,
        input: { slug, ...(destination ? { destination } : {}) }, context, signal: context.signal });
    }
  } catch {
    // The local copy is already saved. The catalogue signal is ancillary.
  }
}

/** A Crew opens as a draft before it is saved, so its listing isn't copied in one step. */
export type StoreAdoptKindV1 = 'asset' | Exclude<Wave2CommunityArtifactKindV1, 'crew'>;
const STORE_ADOPT_KINDS_V1: readonly StoreAdoptKindV1[] = ['asset',
  ...WAVE2_COMMUNITY_ARTIFACT_KINDS_V1.filter((kind): kind is Exclude<Wave2CommunityArtifactKindV1, 'crew'> => kind !== 'crew')];

export const StoreAdoptInputV1Schema = lazyZodSchema(() => z.strictObject({
  kind: z.enum(STORE_ADOPT_KINDS_V1),
  source: RegistryItemPointerV1Schema,
  /** The recipient's display name for a separate copy. */
  copyTitle: z.optional(z.string().check(z.trim(), z.minLength(1))),
  /** Update this earlier copy of the same listing instead of adding another one. */
  replaceArtifactId: z.optional(z.string().check(z.minLength(1))),
  /** The person chose to lose what they changed in that copy. */
  discardChanges: z.optional(z.literal(true)),
  /** The revision the person agreed to replace. */
  expectedRevision: z.optional(ArtifactRevisionV1Schema),
}).check(z.refine(input => input.replaceArtifactId === undefined
  ? input.discardChanges === undefined && input.expectedRevision === undefined : input.kind !== 'asset' && input.copyTitle === undefined,
  { message: 'Only an earlier copy of a document can be updated in place.' })));
export const StoreAdoptResultV1Schema = lazyZodSchema(() => z.strictObject({ artifactId: z.string().check(z.minLength(1)) }));

type RegistryReadItem = z.infer<(typeof REGISTRY_ACTION_OUTPUT_SCHEMAS_V1)['registries.items.read']>['item'];

/** Project an exact public Registry item to the existing Account Artifact create contract. */
export function materializeStoreItemCopyV1(
  { kind, source, copyTitle }: Readonly<{ kind: 'asset' | Wave2CommunityArtifactKindV1; source: RegistryItemPointerV1; copyTitle?: string }>,
  item: RegistryReadItem,
  artifactId: string | undefined,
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
        title: copyTitle ?? item.summary.title,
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
    if (!artifactId) return null;
    let parsedJson: unknown;
    try { parsedJson = JSON.parse(publication.body); } catch { throw new Error('invalid_payload'); }
    const parsedWidget = WidgetDefinitionV1StoredSchema.safeParse(parsedJson);
    if (!parsedWidget.success) throw new Error('invalid_payload');
    const remapped = { ...parsedWidget.data, id: artifactId, name: copyTitle ?? parsedWidget.data.name };
    nextHeader = {
      ...buildWidgetDefinitionArtifactHeaderV1(remapped),
    };
    nextBody = JSON.stringify(remapped);
  } else if (kind === 'launchProfile') {
    if (!artifactId) return null;
    const preset = readLaunchProfileArtifactV1({ artifactId, header: nextHeader, body: nextBody });
    if (!preset) throw new Error('invalid_payload');
    const remapped = { ...preset, profile: { ...preset.profile, id: artifactId, name: copyTitle ?? preset.profile.name } };
    nextHeader = buildLaunchProfileArtifactHeaderV1(remapped);
    nextBody = JSON.stringify(remapped);
  } else if (kind === 'botTemplate') {
    const template = readBotTemplateArtifactV1({ header: nextHeader, body: nextBody });
    if (!template) throw new Error('invalid_payload');
    if (copyTitle && template.state === 'released') {
      const { content } = template.release;
      const renamed = {
        ...template,
        release: { ...template.release, content: { ...content, identity: { ...content.identity, name: copyTitle } } },
      };
      nextHeader = projectBotTemplateArtifactHeaderV1(renamed);
      nextBody = JSON.stringify(renamed);
    }
  } else if (kind === 'board') {
    if (!artifactId) return null;
    let body: unknown;
    try { body = JSON.parse(publication.body); } catch { throw new Error('invalid_payload'); }
    if (!body || typeof body !== 'object' || !('id' in body) || typeof body.id !== 'string') throw new Error('invalid_payload');
    const board = readWorkBoardArtifactV1({ artifactId: body.id, header: cleanHeader, body: nextBody });
    if (!board) throw new Error('invalid_payload');
    const copy = materializeWorkBoardArtifactV1({ ...board, name: copyTitle ?? board.name }, { ...scope, artifactId });
    nextHeader = { ...copy.header };
    nextBody = copy.body;
  } else if (copyTitle && kind === 'role') {
    const role = readStoredRoleBodyV1(nextBody);
    if (!role) throw new Error('invalid_payload');
    const renamed = { ...role, name: copyTitle };
    nextHeader = buildRoleArtifactHeaderV1(renamed);
    nextBody = JSON.stringify(renamed);
  } else if (copyTitle && kind === 'approvalProfile') {
    const approval = readApprovalProfileArtifactV1({ header: nextHeader, body: nextBody });
    if (!approval) throw new Error('invalid_payload');
    const renamed = { ...approval, profile: { ...approval.profile, name: copyTitle } };
    nextHeader = buildApprovalProfileArtifactHeaderV1(renamed);
    nextBody = JSON.stringify(renamed);
  } else if (copyTitle) {
    nextHeader.title = copyTitle;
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
  input: Readonly<{ kind: Wave2CommunityArtifactKindV1; source: RegistryItemPointerV1; discardChanges?: true; expectedRevision?: ArtifactRevisionV1 }>,
  item: RegistryReadItem,
  held: z.infer<typeof ArtifactDocumentV1Schema>,
  lineage: RegistryCopyLineageV1,
  scope: Readonly<{ serverId: string; accountId: string }>,
) {
  const { kind, source, discardChanges, expectedRevision } = input;
  const { artifactId, header, body, revision } = held;
  if (typeof body !== 'string') return null;
  const content = freezeWave2StoreArtifactContentV1(kind, { artifactId, header, body });
  if (!discardChanges && !isUnchangedWave2StoreCopyContentV1(content, lineage.baseContentHash)) return { state: 'changed' as const, revision };
  const next = materializeStoreItemCopyV1({ kind, source }, item, artifactId, scope);
  if (!next || !('body' in next)) return null;
  const personal = Object.fromEntries(Object.entries(header).filter(([key]) => !content || !(key in content.header)));
  return { state: 'ready' as const, update: ArtifactActionInputSchemasV1[ARTIFACT_UPDATE_ACTION_ID_V1].parse({
    artifactId, expectedRevision: expectedRevision ?? revision, header: { ...personal, ...next.header }, body: next.body }) };
}
