import { PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1 as batchAction, isProviderActionIdV1, type ProviderActionIdV1 } from './providerActionIdsV1.js';
import type { ProviderActionRequestV1 } from './providerActionsV1.js';

// Leaf of the Provider Action owner: Machine mediation route policy reads requester roles here without
// loading the Action schema maps, which would close an import cycle through the Provider RPC schemas.

/** Omitted input describes default placement; admitted input selects its exact variant. */
export function resolveProviderActionOwnershipV1(
  request: ProviderActionRequestV1 | Readonly<{ actionId: ProviderActionIdV1; input?: never }>,
): Readonly<{
  owner: 'machine' | 'accountCatalog' | 'accountSettings';
  placements: readonly ('machine' | 'account')[];
  acceptsCatalogReadMachine?: true;
  requesterMachineRole?: 'use' | 'manage';
  /** Only the Machine's custodian may run it there: it contacts the Provider under the connection owner's Account. */
  custodianMachineOnly?: true;
  requesterMachineCatalog?: (input: Record<string, unknown>) => boolean;
}> {
  switch (request.actionId) {
    case 'providers.defaults.set': return { owner: 'accountSettings', placements: ['account'] };
    case 'providers.connections.describe':
    case 'providers.models.list':
    case 'providers.models.projection': return {
      owner: request.input?.machineId !== undefined ? 'machine' : 'accountCatalog',
      placements: ['account', 'machine'],
      acceptsCatalogReadMachine: true,
      ...(request.actionId === 'providers.models.projection' ? {} : { requesterMachineRole: 'use' }),
      requesterMachineCatalog: () => true,
    };
    case 'providers.connections.create_contribution': return { owner: request.input?.authoringReview?.candidateId != null ? 'machine' : 'accountCatalog', placements: ['account', 'machine'] };
    case 'providers.connections.enabled.set': return { owner: request.input?.scope === 'machine' && request.input.enabled ? 'machine' : 'accountCatalog', placements: ['account', 'machine'], requesterMachineRole: 'use' };
    case 'providers.connections.endpoint.set':
    case 'providers.connections.secrets.bind': return { owner: request.input?.scope === 'machine' ? 'machine' : 'accountCatalog', placements: ['account', 'machine'] };
    case batchAction.submit:
    case batchAction.status:
    case batchAction.results:
    case batchAction.cancel: return { owner: 'machine', placements: ['machine'], requesterMachineRole: 'use' };
    case 'providers.models.load':
    case 'providers.models.cancel_load': return {
      owner: 'machine', placements: ['machine'], requesterMachineRole: 'use', requesterMachineCatalog: () => true,
    };
    case 'providers.models.refresh':
    case 'providers.probe':
    case 'providers.usage.refresh':
    case 'providers.binding.status': return {
      owner: request.input && 'scope' in request.input && request.input.scope === 'account' ? 'accountCatalog' : 'machine',
      placements: ['account', 'machine'],
      // Machine Use allows catalog browsing. A forced refresh contacts the Provider under the connection owner's Account.
      ...(request.actionId === 'providers.models.refresh' ? { custodianMachineOnly: true } : {
        requesterMachineRole: 'use',
        requesterMachineCatalog: request.actionId === 'providers.binding.status' ? () => true : input => 'connectionId' in input,
      }),
    };
    case 'providers.connections.enable_detected':
    case 'providers.connections.start_local':
    case 'providers.models.unload':
    case 'providers.legacy.prepare': return { owner: 'machine', placements: ['machine'] };
    default: return { owner: 'accountCatalog', placements: ['account'] };
  }
}

/** The Machine admission each Provider Action declares to Home, CLI and UI. */
export function readProviderMachineActionAdmissionV1(actionId: ProviderActionIdV1):
  'custodian_only' | 'requester_use' | 'requester_manage' | undefined {
  const ownership = resolveProviderActionOwnershipV1({ actionId });
  if (ownership.custodianMachineOnly) return 'custodian_only';
  return ownership.requesterMachineRole === 'use' ? 'requester_use'
    : ownership.requesterMachineRole === 'manage' ? 'requester_manage' : undefined;
}

/** Signed Machine roots that the receiver can run with the requester's Account catalog. */
export function readRequesterProviderMachineActionRoleV1(actionId: string | undefined): 'use' | 'manage' | undefined {
  return actionId && isProviderActionIdV1(actionId) ? resolveProviderActionOwnershipV1({ actionId }).requesterMachineRole : undefined;
}
