import { buildStoreWorkflowCopyMetadataV1, materializeRegistryWorkflowV1, readRegistryWorkflowSetupV1, type RegistryItemPointerV1, type RegistryItemV1 } from '@happier-dev/protocol/registries';

import { randomUUID } from '@/platform/randomUUID';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import type { StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { recordStoreUse } from './adoptStoreItem';

export const STORE_WORKFLOW_SETUP_MESSAGE = {
  ready: 'capabilities.store.community.listing.useWorkflowCaution',
  draft: 'capabilities.store.community.listing.useWorkflowFillIn',
  unavailable: 'capabilities.store.community.listing.workflowNeedsMoreThanCopy',
} as const;

/** Whether the frozen Workflow can be added as-is or finished in one recipient draft. */
export function readStoreWorkflowSetup(payload: RegistryItemV1['payload']): keyof typeof STORE_WORKFLOW_SETUP_MESSAGE {
  return payload.kind === 'workflow' && 'format' in payload ? readRegistryWorkflowSetupV1(payload) : 'ready';
}

/** Open the unsaved copy after the setup decision selects a recipient draft. */
export function openStoreWorkflowDraft(item: RegistryItemV1, source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime,
  destination?: StorePublishDestination) {
  const { payload } = item;
  if (payload.kind !== 'workflow' || !('format' in payload)) return null;
  const memberIds = new Map((payload.members ?? []).map(member => [member.key, randomUUID()]));
  const promptIds = new Map((payload.prompts ?? []).map(prompt => [prompt.key, randomUUID()]));
  const copy = materializeRegistryWorkflowV1(payload, memberIds, promptIds);
  if (!copy) return null;
  const storeBundle = memberIds.size || promptIds.size
    ? { source, memberIds: Object.fromEntries(memberIds), promptIds: Object.fromEntries(promptIds) }
    : undefined;
  const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: item.summary.title, definition: copy.definition,
    storeCopy: buildStoreWorkflowCopyMetadataV1({ source, definition: copy.definition, automations: copy.automations }),
    ...(storeBundle ? { storeBundle } : destination ? { onStoreCopySaved: () => { recordStoreUse(destination, source); } } : {}) }, recipient);
  return { pathname: '/workflows/new' as const, params: { definitionDraftSeedId, serverId: recipient.scope.serverId } };
}
