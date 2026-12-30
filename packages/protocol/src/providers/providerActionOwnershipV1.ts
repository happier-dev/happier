import { PROVIDER_BATCH_ACTION_ID_BY_OPERATION_V1 as batchAction, isProviderActionIdV1, type ProviderActionIdV1 } from './providerActionIdsV1.js';
import type { ProviderActionRequestV1 } from './providerActionsV1.js';
import { readRecord } from '../inputs/inputRecords.js';

type RequesterConnectionReader = (input: Record<string, unknown>) => unknown;
const namedByConnectionId: RequesterConnectionReader = input => input.connectionId;
const forOneMachine = (input: Record<string, unknown>) => input.scope === 'machine';

// Leaf of the Provider Action owner: Machine mediation route policy reads requester roles here without
// loading the Action schema maps, which would close an import cycle through the Provider RPC schemas.

/** Omitted input describes default placement; admitted input selects its exact variant. */
export function resolveProviderActionOwnershipV1(
  request: ProviderActionRequestV1 | Readonly<{ actionId: ProviderActionIdV1; input?: never }>,
): Readonly<{
  owner: 'machine' | 'accountCatalog' | 'accountSettings';
  placements: readonly ('machine' | 'account')[];
  /** Whether this input leaves room for the computer the caller selected beside it, such as with a terminal flag. */
  acceptsSelectedMachine?: (input: Record<string, unknown>) => boolean;
  requesterMachineRole?: 'use' | 'manage';
  /** The person's own saved facts answer this for another person's Machine that takes no sign-in, and say that it was not asked. */
  answeredWithoutMachine?: true;
  requesterMachineCatalog?: (input: Record<string, unknown>) => boolean;
  /** Where the input names the one connection that a guest's own device brings: a saved one, with its keys once enabled there, or the one under test before saving. */
  requesterConnection?: RequesterConnectionReader;
}> {
  switch (request.actionId) {
    case 'providers.defaults.set': return { owner: 'accountSettings', placements: ['account'] };
    case 'providers.connections.describe':
    case 'providers.models.list':
    case 'providers.models.projection': return {
      owner: request.input?.machineId !== undefined ? 'machine' : 'accountCatalog',
      placements: ['account', 'machine'],
      acceptsSelectedMachine: () => true,
      answeredWithoutMachine: true,
      // Describe brings its own projection of the saved rows.
      ...(request.actionId === 'providers.models.projection' ? { requesterConnection: input => input.sourceConnectionId } : {
        requesterMachineRole: 'use',
        ...(request.actionId === 'providers.models.list' ? { requesterConnection: namedByConnectionId } : {}),
      }),
      requesterMachineCatalog: () => true,
    };
    case 'providers.connections.create_contribution': return { owner: request.input?.authoringReview?.candidateId != null ? 'machine' : 'accountCatalog', placements: ['account', 'machine'] };
    case 'providers.connections.enabled.set': return { owner: request.input?.scope === 'machine' && request.input.enabled ? 'machine' : 'accountCatalog', placements: ['account', 'machine'],
      acceptsSelectedMachine: forOneMachine, answeredWithoutMachine: true, requesterMachineRole: 'use', requesterConnection: namedByConnectionId };
    case 'providers.connections.endpoint.set':
    case 'providers.connections.secrets.bind': return { owner: request.input?.scope === 'machine' ? 'machine' : 'accountCatalog', placements: ['account', 'machine'],
      acceptsSelectedMachine: forOneMachine };
    case batchAction.submit:
    case batchAction.status:
    case batchAction.results:
    case batchAction.cancel: return { owner: 'machine', placements: ['machine'], requesterMachineRole: 'use',
      requesterConnection: namedByConnectionId };
    case 'providers.models.load':
    case 'providers.models.cancel_load': return {
      owner: 'machine', placements: ['machine'], requesterMachineRole: 'use', requesterMachineCatalog: () => true,
      // Cancelling needs no connection and no key.
      ...(request.actionId === 'providers.models.load' ? { requesterConnection: namedByConnectionId } : {}),
    };
    case 'providers.models.refresh':
    case 'providers.probe':
    case 'providers.usage.refresh':
    case 'providers.binding.status': return {
      owner: request.input && 'scope' in request.input && request.input.scope === 'account' ? 'accountCatalog' : 'machine',
      placements: ['account', 'machine'],
      // A guest runs these with their own connection. Usage of a connected account stays with the Machine's owner.
      requesterMachineRole: 'use',
      requesterMachineCatalog: request.actionId === 'providers.usage.refresh' ? input => 'connectionId' in input : () => true,
      requesterConnection: request.actionId === 'providers.binding.status'
        ? input => readRecord(readRecord(input.selection).ref).providerConnectionId
        : input => input.connectionId ?? input.draftConnectionId ?? input.sourceConnectionId,
    };
    case 'providers.connections.enable_detected': return { owner: 'machine', placements: ['machine'] };
    case 'providers.connections.start_local':
    case 'providers.models.unload': return { owner: 'machine', placements: ['machine'] };
    default: return { owner: 'accountCatalog', placements: ['account'] };
  }
}

/** The Machine admission each Provider Action declares to Home, CLI and UI. */
export function readProviderMachineActionAdmissionV1(actionId: ProviderActionIdV1):
  'requester_use' | 'requester_manage' | undefined {
  const ownership = resolveProviderActionOwnershipV1({ actionId });
  return ownership.requesterMachineRole === 'use' ? 'requester_use'
    : ownership.requesterMachineRole === 'manage' ? 'requester_manage' : undefined;
}

/** Signed Machine roots that the receiver can run with the requester's Account catalog. */
export function readRequesterProviderMachineActionRoleV1(actionId: string | undefined): 'use' | 'manage' | undefined {
  return actionId && isProviderActionIdV1(actionId) ? resolveProviderActionOwnershipV1({ actionId }).requesterMachineRole : undefined;
}

/** Reads the saved connection a guest's device sends along with this Action, from the Action's own declaration. */
export function requesterProviderConnectionReaderV1(actionId: string): ((input: unknown) => string | undefined) | undefined {
  const read = isProviderActionIdV1(actionId) ? resolveProviderActionOwnershipV1({ actionId }).requesterConnection : undefined;
  return read && (input => {
    const connectionId = read(readRecord(input));
    return typeof connectionId === 'string' ? connectionId : undefined;
  });
}
