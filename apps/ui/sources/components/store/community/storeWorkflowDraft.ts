import { buildStoreWorkflowCopyMetadataV1, materializeRegistryWorkflowV1, type RegistryItemPointerV1, type RegistryItemV1 } from '@happier-dev/protocol/registries';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

/**
 * A listing never carries what only its author has, such as an Agent they set up. A Workflow that relied on it can't be
 * saved as it is: that copy opens in the editor for the person to fill in their own.
 */
export function storeWorkflowNeedsChoices(payload: RegistryItemV1['payload']): boolean {
  if (payload.kind !== 'workflow' || !('format' in payload)) return false;
  const definitions = [payload.definition, ...(payload.members ?? []).map(member => member.definition)];
  return definitions.some(definition => !validateWorkflowDefinition(definition).valid);
}

/** The unsaved copy, or `null` when it holds documents that have no place in one draft. */
export function openStoreWorkflowDraft(item: RegistryItemV1, source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime) {
  const { payload } = item;
  if (payload.kind !== 'workflow' || !('format' in payload) || payload.members?.length || payload.prompts?.length) return null;
  const copy = materializeRegistryWorkflowV1(payload, new Map());
  if (!copy) return null;
  const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: item.summary.title, definition: copy.definition,
    storeCopy: buildStoreWorkflowCopyMetadataV1({ source, definition: copy.definition, automations: copy.automations }) }, recipient);
  return { pathname: '/workflows/new' as const, params: { definitionDraftSeedId, serverId: recipient.scope.serverId } };
}
