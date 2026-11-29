import {
  areTeamResourceConnectedServiceSelectionsEqual,
  type ConnectedServiceBindingSelectionV2,
  type ConnectedServiceBindingsV2,
} from '@happier-dev/protocol/connect/connected-service-bindings';
import type { PluginAgentCapabilitiesV2 } from '@happier-dev/protocol/plugins/contributions/v2';
import { requiresReplayForSessionForkWorkspace, type SessionForkPoint } from '@happier-dev/protocol/sessions/fork';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { areSameAgentRoutingIdentity } from '../../agentRoutingIdentity.js';
import { isProviderBoundSessionMetadata } from '../state/metadataReaders.js';
import { evaluateAgentSessionCapabilitySupport, type AgentSessionCapabilityKey } from './sessionCapabilities.js';

type ForkCapabilities = Pick<NonNullable<PluginAgentCapabilitiesV2['sessions']>, 'open' | 'forkWorkspace'>;

export type NativeForkRoute = Readonly<{
  agentId: string;
  connectedServices?: ConnectedServiceBindingsV2 | null;
}>;

export type NativeForkUnavailableReason =
  | 'agent_unsupported'
  | 'agent_conversation_only'
  | 'provider_bound'
  | 'workspace'
  | 'child_route_changed';

export type NativeForkEligibility = Readonly<
  | { strategy: 'native' }
  | { strategy: 'replay'; reason: NativeForkUnavailableReason }
>;

function areSameBindingRoute(
  left: ConnectedServiceBindingSelectionV2 | undefined,
  right: ConnectedServiceBindingSelectionV2 | undefined,
): boolean {
  if (!left || left.source === 'native') return !right || right.source === 'native';
  if (left.source === 'team_resource') {
    return right?.source === 'team_resource' && areTeamResourceConnectedServiceSelectionsEqual(left, right);
  }
  if (right?.source !== 'connected') return false;
  return left.selection === 'group'
    ? right.selection === 'group' && left.groupId === right.groupId
    : right.selection === 'profile' && left.profileId === right.profileId;
}

function areSameForkRoute(parent: NativeForkRoute, child: NativeForkRoute): boolean {
  if (!areSameAgentRoutingIdentity(parent.agentId, child.agentId)) return false;
  const parentBindings = parent.connectedServices?.bindingsByServiceId ?? {};
  const childBindings = child.connectedServices?.bindingsByServiceId ?? {};
  const serviceIds = new Set([...Object.keys(parentBindings), ...Object.keys(childBindings)]);
  return [...serviceIds].every(serviceId => areSameBindingRoute(parentBindings[serviceId], childBindings[serviceId]));
}

export function evaluateNativeForkEligibility(params: Readonly<{
  agentId: string | null | undefined;
  metadata: unknown;
  forkPoint: SessionForkPoint;
  sessionCapabilities?: ForkCapabilities | null;
  /** Generic SDK open requires the executable declaration as well as runtime support. */
  requireSessionOpen?: boolean;
  /** Run children keep the source workspace and only support the SDK open transport. */
  run?: Readonly<{
    parent: NativeForkRoute;
    child: NativeForkRoute;
    acpOnly: boolean;
    workspaceMatches: boolean;
    usesProviderModel?: boolean;
  }>;
}>): NativeForkEligibility {
  const { agentId, metadata, sessionCapabilities, run } = params;
  if (run ? !run.workspaceMatches : requiresReplayForSessionForkWorkspace(sessionCapabilities, metadata)) {
    return { strategy: 'replay', reason: 'workspace' };
  }
  if (run?.usesProviderModel || isProviderBoundSessionMetadata(metadata)) return { strategy: 'replay', reason: 'provider_bound' };
  if (run && !areSameForkRoute(run.parent, run.child)) return { strategy: 'replay', reason: 'child_route_changed' };

  const descriptor = readRuntimeDescriptorV1FromMetadata(metadata);
  const declaresForkOpen = sessionCapabilities?.open.includes('fork') === true;
  if (!agentId || (descriptor && !areSameAgentRoutingIdentity(descriptor.agentId, agentId))
    || ((run || params.requireSessionOpen) && !declaresForkOpen) || run?.acpOnly) {
    return { strategy: 'replay', reason: 'agent_unsupported' };
  }

  const supports = (capability: AgentSessionCapabilityKey) => evaluateAgentSessionCapabilitySupport({
    agentId,
    capability,
    metadata,
    // The CLI's SDK open can carry an exact source proof. The UI only advertises
    // point fork when the opened runtime publishes support for that cutoff.
    declaredSupport: declaresForkOpen && (capability === 'sessionFork.conversation' || params.requireSessionOpen)
      ? 'supported' : 'unsupported',
  }) === 'supported';
  const cutoff = params.forkPoint.type === 'latest' ? 'sessionFork.conversation' : 'sessionFork.fromMessage';
  if (supports(cutoff)) return { strategy: 'native' };
  return { strategy: 'replay', reason: cutoff === 'sessionFork.fromMessage' && supports('sessionFork.conversation')
    ? 'agent_conversation_only' : 'agent_unsupported' };
}
