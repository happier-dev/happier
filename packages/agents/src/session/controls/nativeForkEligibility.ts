import {
  areTeamResourceConnectedServiceSelectionsEqual,
  type ConnectedServiceBindingSelectionV2,
  type ConnectedServiceBindingsV2,
} from '@happier-dev/protocol/connect/connected-service-bindings';
import type { PluginAgentCapabilitiesV2 } from '@happier-dev/protocol/plugins/contributions/v2';
import { requiresReplayForSessionForkWorkspace, type SessionForkPoint, type SessionForkStrategy } from '@happier-dev/protocol/sessions/fork';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

import { areSameAgentRoutingIdentity } from '../../agentRoutingIdentity.js';
import { usesAcpForkProtocol } from './acpForkProtocol.js';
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

type SurfaceForkRoute = 'acp_latest' | 'surface';

export type NativeForkEligibility = Readonly<
  | { strategy: 'native'; route: 'open'; fallback: 'acp_latest' | null }
  | { strategy: 'native'; route: SurfaceForkRoute }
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
  /** Only the daemon Action can resolve a registered surface or prove a retained checkpoint. */
  action?: Readonly<{
    requestedStrategy: SessionForkStrategy;
    inPlaceWorkspace: boolean;
  }>;
  /** Run children keep the source workspace and only support the SDK open transport. */
  run?: Readonly<{
    parent: NativeForkRoute;
    child: NativeForkRoute;
    workspaceMatches: boolean;
    usesProviderModel?: boolean;
  }>;
}>): NativeForkEligibility {
  const { agentId, metadata, sessionCapabilities, run, action } = params;
  if (run ? !run.workspaceMatches : requiresReplayForSessionForkWorkspace(sessionCapabilities, metadata)) {
    return { strategy: 'replay', reason: 'workspace' };
  }
  if (run?.usesProviderModel || isProviderBoundSessionMetadata(metadata)) return { strategy: 'replay', reason: 'provider_bound' };
  if (run && !areSameForkRoute(run.parent, run.child)) return { strategy: 'replay', reason: 'child_route_changed' };

  const descriptor = readRuntimeDescriptorV1FromMetadata(metadata);
  if (!agentId || (descriptor && !areSameAgentRoutingIdentity(descriptor.agentId, agentId))) {
    return { strategy: 'replay', reason: 'agent_unsupported' };
  }

  const requestedStrategy = action?.requestedStrategy;
  const latest = params.forkPoint.type === 'latest';
  const acp = (run || (action && latest && !action.inPlaceWorkspace))
    ? usesAcpForkProtocol({ agentId, metadata })
    : false;
  if ((run && acp) || requestedStrategy === 'replay') return { strategy: 'replay', reason: 'agent_unsupported' };

  let surfaceRoute: SurfaceForkRoute | null = null;
  if (action && !action.inPlaceWorkspace) {
    if (acp && requestedStrategy !== 'provider_native') surfaceRoute = 'acp_latest';
    else if (requestedStrategy !== 'acp_fork_latest') surfaceRoute = 'surface';
  }

  if (requestedStrategy !== 'acp_fork_latest' && sessionCapabilities?.open.includes('fork')) {
    const supports = (capability: AgentSessionCapabilityKey) => evaluateAgentSessionCapabilitySupport({
      agentId,
      capability,
      metadata,
      // The daemon can prove an unpublished historical cutoff by resolving its exact checkpoint.
      declaredSupport: capability === 'sessionFork.conversation' || action ? 'supported' : 'unsupported',
    }) === 'supported';
    if (supports(latest ? 'sessionFork.conversation' : 'sessionFork.fromMessage')) {
      return { strategy: 'native', route: 'open', fallback: requestedStrategy === 'auto' && surfaceRoute === 'acp_latest' ? surfaceRoute : null };
    }
    if (!surfaceRoute && !latest && supports('sessionFork.conversation')) {
      return { strategy: 'replay', reason: 'agent_conversation_only' };
    }
  }
  return surfaceRoute ? { strategy: 'native', route: surfaceRoute } : { strategy: 'replay', reason: 'agent_unsupported' };
}
