import { buildStoreWorkflowCopyMetadataV1, materializeRegistryWorkflowV1, readRegistryWorkflowSetupV1, type RegistryItemPointerV1, type RegistryItemV1 } from '@happier-dev/protocol/registries';

import { captureLazyActionAccountContext } from '@/sync/ops/actions/actionAccountContext';
import type { ServerAccountScopeLifetime } from '@/sync/domains/scope/serverAccountScope';
import { storeWorkflowDefinitionDraftSeed } from '@/sync/domains/workflows/workflowDefinitionDraftSeed';
import type { StorePublishDestination } from '@/sync/api/communityIndex/apiCommunityIndexPublisher';
import { recordStoreUse } from './adoptStoreItem';

export const STORE_WORKFLOW_SETUP_MESSAGE = {
  ready: 'capabilities.store.community.listing.useWorkflowCaution',
  draft: 'capabilities.store.community.listing.useWorkflowFillIn',
  unavailable: 'capabilities.store.community.listing.workflowNeedsMoreThanCopy',
  legacy_run_when_requires_manual_migration: 'workflows.issue.legacy_run_when_requires_manual_migration',
} as const;

/** Whether the frozen Workflow can be added as-is or finished in one recipient draft. */
export function readStoreWorkflowSetup(payload: RegistryItemV1['payload']): keyof typeof STORE_WORKFLOW_SETUP_MESSAGE {
  if (payload.kind !== 'workflow' || !('format' in payload)) return 'ready';
  const setup = readRegistryWorkflowSetupV1(payload);
  return typeof setup === 'object' ? setup.issue.code : setup;
}

/** Open the unsaved copy after the setup decision selects a recipient draft. */
export async function openStoreWorkflowDraft(item: RegistryItemV1, source: RegistryItemPointerV1, recipient: ServerAccountScopeLifetime,
  destination?: StorePublishDestination) {
  const { payload } = item;
  if (payload.kind !== 'workflow' || !('format' in payload)) return null;
  const members = payload.members ?? [];
  const prompts = payload.prompts ?? [];
  const memberIds = new Map<string, string>();
  const promptIds = new Map<string, string>();
  let draftId: string | undefined;
  if (members.length || prompts.length) {
    const { scope } = recipient;
    const account = await captureLazyActionAccountContext(scope.serverId, undefined, undefined, scope);
    const allocate = (items: readonly { key: string }[], ids: Map<string, string>) =>
      Promise.all(items.map(async ({ key }) => { ids.set(key, await account.allocateLibraryArtifactId()); }));
    try {
      [draftId] = await Promise.all([account.allocateLibraryArtifactId(), allocate(members, memberIds), allocate(prompts, promptIds)]);
    } finally {
      account.dispose();
    }
  }
  const copy = materializeRegistryWorkflowV1(payload, memberIds, promptIds);
  if (!copy) return null;
  const storeBundle = memberIds.size || promptIds.size
    ? { source, memberIds: Object.fromEntries(memberIds), promptIds: Object.fromEntries(promptIds) }
    : undefined;
  const definitionDraftSeedId = storeWorkflowDefinitionDraftSeed({ name: item.summary.title, definition: copy.definition,
    storeCopy: buildStoreWorkflowCopyMetadataV1({ source, definition: copy.definition, automations: copy.automations }),
    ...(storeBundle ? { draftId, storeBundle } : destination ? { onStoreCopySaved: () => { recordStoreUse(destination, source); } } : {}) }, recipient);
  return { pathname: '/workflows/new' as const, params: { definitionDraftSeedId, serverId: recipient.scope.serverId } };
}
