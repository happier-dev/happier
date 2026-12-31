import { lazyActionSpecArray } from '../lazyActionSpecValue.js';
import type { PreNormalizedActionSpec } from './definition.js';
import { PLUGIN_COLLECTION_SHARING_ACTION_IDS_V1, PLUGIN_COLLECTION_SHARING_ACTION_IDS_BY_OPERATION_V1 as ids,
  isPluginCollectionSharingMutationActionIdV1 } from '../../plugins/data/collectionSharingActionIdsV1.js';
import { PluginCollectionSharingActionInputSchemasV1 as inputs, PluginCollectionSharingActionOutputSchemasV1 as outputs } from '../../plugins/data/collectionSharingActionsV1.js';

const copy = {
  [ids.list]: ['List shared Collection items', 'See the shared plugin Collection items you can access.'],
  [ids.get]: ['Read a shared Collection item', 'Read the selected shared plugin Collection item.'],
  [ids.put]: ['Edit a shared Collection item', 'Save edits to the selected shared plugin Collection item.'],
  [ids.listGrants]: ['List Collection item sharing', 'See who can access the selected plugin Collection item.'],
  [ids.setGrant]: ['Share a Collection item', 'Grant a person or group access to the selected plugin Collection item.'],
  [ids.revokeGrant]: ['Remove Collection item sharing', 'Remove the selected sharing grant from the plugin Collection item.'],
} as const;

export const PLUGIN_COLLECTION_SHARING_ACTION_SPECS_V1: readonly PreNormalizedActionSpec[] = lazyActionSpecArray(() =>
  PLUGIN_COLLECTION_SHARING_ACTION_IDS_V1.map(id => {
    const mutation = isPluginCollectionSharingMutationActionIdV1(id);
    return {
      id, title: copy[id][0], description: 'Read or edit logical contributed Collection rows and manage their sharing through the answering client’s Account-bound Collection owner.',
      returnsContent: 'none',
      approval: { result: 'required' }, safety: mutation ? 'danger' : 'safe', sideEffectClass: mutation ? 'write' : 'read',
      ...(mutation ? { approvalPolicy: { uiConfirmation: 'direct' as const } } : {}),
      requiredAuthority: 'account_automation', executionPlacement: 'client', placements: [],
      // All six operations resolve the incumbent Account-mode-aware client.
      requesterAccountContentDemandForInput: () => true,
      surfaces: { ui: true, agent: true, mcp: true, cli: true, voice: false, rpc: false },
      bindings: { mcpToolName: id.replaceAll('.', '_') },
      cli: { acceptsServerId: true, commands: [{ path: id.split('.'), visibility: 'canonical' }] },
      inputSchema: inputs[id], outputSchema: outputs[id], inputHints: { description: copy[id][1], fields: [] },
      ...(id === ids.put ? { approvalPresentation: { technicalInputPaths: ['value.id'] } } : {}),
    } satisfies PreNormalizedActionSpec;
  }));
