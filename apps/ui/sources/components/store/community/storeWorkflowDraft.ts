import { buildStoreWorkflowCopyMetadataV1, materializeRegistryWorkflowV1, type RegistryItemPointerV1, type RegistryItemV1 } from '@happier-dev/protocol/registries';
import { validateWorkflowDefinition } from '@happier-dev/protocol/workflows';

import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';

export const STORE_WORKFLOW_SETUP_MESSAGE = {
  ready: 'capabilities.store.community.listing.useWorkflowCaution',
  draft: 'capabilities.store.community.listing.useWorkflowFillIn',
  unavailable: 'capabilities.store.community.listing.workflowNeedsMoreThanCopy',
} as const;

/** Whether the frozen Workflow can be added as-is or finished in one recipient draft. */
export function readStoreWorkflowSetup(payload: RegistryItemV1['payload']): keyof typeof STORE_WORKFLOW_SETUP_MESSAGE {
  if (payload.kind !== 'workflow' || !('format' in payload)) return 'ready';
  if (validateWorkflowDefinition(payload.definition).valid
      && !(payload.members ?? []).some(member => !validateWorkflowDefinition(member.definition).valid)) return 'ready';
  return payload.members?.length || payload.prompts?.length ? 'unavailable' : 'draft';
}

/** Open the unsaved copy after the setup decision selects a recipient draft. */
export function openStoreWorkflowDraft(item: RegistryItemV1, source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime) {
  const { payload } = item;
  if (payload.kind !== 'workflow' || !('format' in payload)) return null;
  const copy = materializeRegistryWorkflowV1(payload, new Map());
  if (!copy) return null;
  const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: item.summary.title, definition: copy.definition,
    storeCopy: buildStoreWorkflowCopyMetadataV1({ source, definition: copy.definition, automations: copy.automations }) }, recipient);
  return { pathname: '/workflows/new' as const, params: { definitionDraftSeedId, serverId: recipient.scope.serverId } };
}
