import { COMMUNITY_INDEX_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { ASSET_PACK_ARTIFACT_KIND_V1 } from '@happier-dev/protocol/artifacts/artifactKindV1';
import { REGISTRY_ITEMS_READ_ACTION_ID_V1 } from '@happier-dev/protocol/registries/registryActionIdsV1';
import { REGISTRY_ACTION_OUTPUT_SCHEMAS_V1, hashRegistryCopyContentV1, isWave2CommunityArtifactKindV1, materializeRegistryWorkflowV1,
  type RegistryItemPointerV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';
import { materializeWorkBoardArtifactV1, readWorkBoardArtifactV1 } from '@happier-dev/protocol/boards/workBoardArtifactV1';
import { readBotTemplateArtifactV1 } from '@happier-dev/protocol/bots/templates/botTemplateV1';
import { buildWidgetDefinitionArtifactHeaderV1 } from '@happier-dev/protocol/widgets/widgetDefinitionArtifactV1';
import { WidgetDefinitionV1StoredSchema } from '@happier-dev/protocol/widgets/widgetDefinitionV1';
import type { WorkflowDefinitionV1 } from '@happier-dev/protocol/workflows/workflowV1';

import { launchPluginSurfaceAction } from '@/components/plugins/surfaces/launchPluginSurfaceAction';
import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { createWorkflowDefinition } from '@/sync/domains/workflows/workflowDefinitionActions';
import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';

export async function adoptStoreWorkflow(
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await scopedHomeActionExecutor(recipient.scope)(actionId, { kind: 'workflow', ...source },
    { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, actionId);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
  const publication = item.payload;
  if (publication.kind !== 'workflow' || !('format' in publication) || publication.version !== source.version) {
    throw new HappyError('The pinned Store Workflow is unavailable.', false, { code: 'listing_unavailable' });
  }
  const idsByMember = new Map((publication.members ?? []).map(member => [member.key, randomUUID()]));
  const bundle = materializeRegistryWorkflowV1(publication, idsByMember);
  if (!bundle) throw new Error('invalid_payload');

  const save = (definitionId: string, title: string, definition: WorkflowDefinitionV1, memberKey?: string) =>
    createWorkflowDefinition({
      definitionId, definition, accountLifetime: recipient, intendedTriggers: [],
      metadata: {
        title,
        storeCopy: {
          lineage: {
            source, baseContentHash: hashRegistryCopyContentV1(definition),
            ...(memberKey ? { memberKey } : {}),
          },
          automations: bundle.automations.filter(recipe => recipe.memberKey === memberKey)
            .map(({ name, triggers }) => ({ name, triggers })),
        },
      },
    });

  await Promise.all(
    bundle.members.map(member => save(idsByMember.get(member.key)!, member.title, member.definition, member.key)),
  );
  const { definitionId } = await save(randomUUID(), item.summary.title, bundle.definition);
  return definitionId;
}

export async function adoptStoreDesign(
  kind: 'designTemplate' | 'designSystem',
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  const { DESIGN_PLUGIN_ID, DESIGN_ACTION_IDS } = await import('@happier-dev/plugins-design');
  const { outcome } = await launchPluginSurfaceAction({
    action: { pluginId: DESIGN_PLUGIN_ID, localId: DESIGN_ACTION_IDS.storeAdopt },
    input: { kind, source },
    actionAccountLifetime: recipient,
    hostAction: { execute: scopedHomeActionExecutor(recipient.scope), context: { surface: 'ui', authority: 'present_user' } },
    clientAction: {},
    isCurrent: () => recipient.isCurrent(),
  });
  if (!outcome.ok) throw new HappyError(outcome.message ?? outcome.reason, outcome.retryable ?? false,
    { code: outcome.code, details: outcome.details, failureCause: outcome.failureCause });
  const result = outcome.result;
  if (result === null || typeof result !== 'object' || !('artifactId' in result) || typeof result.artifactId !== 'string') {
    throw new HappyError('The Design copy was not confirmed.', false, { code: 'invalid_action_result' });
  }
  return result.artifactId;
}

export async function adoptStoreWave2Artifact(
  kind: Wave2CommunityArtifactKindV1,
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await scopedHomeActionExecutor(recipient.scope)(actionId, { kind, ...source },
    { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, actionId);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
  const publication = item.payload;
  if (!isWave2CommunityArtifactKindV1(publication.kind) || publication.kind !== kind || publication.version !== source.version) {
    throw new HappyError('The pinned Store item is unavailable.', false, { code: 'listing_unavailable' });
  }
  const { publishedAs: _publishedAs, storeCopy: _storeCopy, ...cleanHeader } = publication.header;
  const artifactId = randomUUID();
  const storeCopy = {
    lineage: {
      source,
      baseContentHash: hashRegistryCopyContentV1({ header: cleanHeader, body: publication.body }),
    },
  };
  let nextHeader: Record<string, unknown> = {
    ...cleanHeader,
    kind: publication.artifactKind,
    storeCopy,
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
      storeCopy,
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
    const copy = materializeWorkBoardArtifactV1(board, { ...recipient.scope, artifactId });
    nextHeader = { ...copy.header, storeCopy };
    nextBody = copy.body;
  }
  return await createAdoptedArtifact(recipient, artifactId, nextHeader, nextBody);
}

/**
 * Installs a Store asset pack as the Account's `asset_pack.v1` Artifact, the one record the installed Store list and
 * the expression pickers read (`parseInstalledAssetPackArtifact`). Its lineage lets Follow updates find the copy.
 */
export async function adoptStoreAssetPack(
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  const actionId = REGISTRY_ITEMS_READ_ACTION_ID_V1;
  const result = await scopedHomeActionExecutor(recipient.scope)(actionId, { kind: 'asset', ...source },
    { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, actionId);
  const { item } = REGISTRY_ACTION_OUTPUT_SCHEMAS_V1[actionId].parse(result.result);
  const pack = item.payload;
  if (pack.kind !== 'asset' || pack.version !== source.version) {
    throw new HappyError('The pinned Store asset pack is unavailable.', false, { code: 'listing_unavailable' });
  }
  return await createAdoptedArtifact(recipient, randomUUID(), {
    kind: ASSET_PACK_ARTIFACT_KIND_V1,
    title: item.summary.title,
    storeCopy: { lineage: { source, baseContentHash: hashRegistryCopyContentV1(pack) } },
  }, JSON.stringify(pack));
}

async function createAdoptedArtifact(recipient: ServerAccountScopeLifetime, artifactId: string,
  header: Record<string, unknown>, body: string): Promise<string> {
  const account = await captureLazyActionAccountContext(recipient.scope.serverId, undefined, undefined, recipient.scope);
  try {
    const created = await account.createArtifactDocument({ artifactId, header, body });
    if (typeof created.artifactId !== 'string' || !created.artifactId) {
      throw new HappyError('The Store copy was not confirmed.', false, { code: 'invalid_action_result' });
    }
    return created.artifactId;
  } finally {
    account.dispose();
  }
}

export function recordStoreUse(indexScope: ServerAccountScope | null, source: RegistryItemPointerV1): void {
  if (indexScope) {
    fireAndForget(scopedHomeActionExecutor(indexScope)(COMMUNITY_INDEX_ACTION_IDS_V1.use, { slug: source.itemId },
      { surface: 'ui', authority: 'present_user' }), { tag: 'store.use' });
  }
}
