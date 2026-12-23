import { WORKFLOW_STORE_ACTION_IDS_V1 } from '@happier-dev/protocol/actions/actionIds';
import { WorkflowActionOutputSchemasV1 } from '@happier-dev/protocol/workflows/actionsV1';
import { COMMUNITY_INDEX_ACTION_IDS_V1, STORE_ADOPT_ACTION_ID_V1 } from '@happier-dev/protocol/actions/actionIds';
import { StoreAdoptResultV1Schema, type RegistryItemPointerV1, type Wave2CommunityArtifactKindV1 } from '@happier-dev/protocol/registries';

import { launchPluginSurfaceAction } from '@/components/plugins/surfaces/launchPluginSurfaceAction';
import type { ServerAccountScope, ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { scopedHomeActionExecutor } from '@/sync/ops/actions/scopedHomeActionExecutor';
import { requireActionSuccess } from '@/sync/ops/actions/actionResult';
import { HappyError } from '@/utils/errors/errors';
import { fireAndForget } from '@/utils/system/fireAndForget';

export async function adoptStoreWorkflow(source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime): Promise<string> {
  const id = WORKFLOW_STORE_ACTION_IDS_V1.adopt;
  const result = await scopedHomeActionExecutor(recipient.scope)(id, { source }, { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, id);
  return WorkflowActionOutputSchemasV1[id].parse(result.result).definitionId;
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

export function adoptStoreWave2Artifact(
  kind: Wave2CommunityArtifactKindV1,
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  return adoptStoreItem(kind, source, recipient);
}

export function adoptStoreAssetPack(source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime): Promise<string> {
  return adoptStoreItem('asset', source, recipient);
}

async function adoptStoreItem(
  kind: 'asset' | Wave2CommunityArtifactKindV1,
  source: RegistryItemPointerV1,
  recipient: ServerAccountScopeLifetime,
): Promise<string> {
  const result = await scopedHomeActionExecutor(recipient.scope)(STORE_ADOPT_ACTION_ID_V1, { kind, source },
    { surface: 'ui', authority: 'present_user' });
  requireActionSuccess(result, STORE_ADOPT_ACTION_ID_V1);
  return StoreAdoptResultV1Schema.parse(result.result).artifactId;
}

export function recordStoreUse(indexScope: ServerAccountScope | null, source: RegistryItemPointerV1): void {
  if (indexScope) {
    fireAndForget(scopedHomeActionExecutor(indexScope)(COMMUNITY_INDEX_ACTION_IDS_V1.use, { slug: source.itemId },
      { surface: 'ui', authority: 'present_user' }), { tag: 'store.use' });
  }
}
