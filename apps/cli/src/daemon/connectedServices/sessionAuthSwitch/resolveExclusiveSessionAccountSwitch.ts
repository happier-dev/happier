import { isDeepStrictEqual } from 'node:util';

import type { ConnectedAccountServiceKey, ConnectedServiceBindingsV2 } from '@happier-dev/protocol';
import {
  findConflictingConnectedAccountAlternative,
  withoutNamedConnectedAccountAlternatives,
} from '@happier-dev/protocol/connect/connectedAccountPurposes';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { readCurrentContributionRegistry } from '@/agent/catalog/snapshot';
import type { CatalogAgentId } from '@/agent/catalog/types';
import { projectAgentConnectedAccounts } from '@/plugins/projection/registry/projection/v2';

type Binding = ConnectedServiceBindingsV2['bindingsByServiceId'][string];

function sameChoice(previous: Binding | undefined, requested: Binding): boolean {
  if (previous?.source === 'connected' && previous.selection === 'group'
    && requested.source === 'connected' && requested.selection === 'group') {
    // The active member and an observed applied profile aren't a choice of pool.
    return previous.groupId === requested.groupId;
  }
  return isDeepStrictEqual(previous, requested);
}

/** Resolve one choice per model-account group before looking up or applying credentials. */
export function resolveExclusiveSessionAccountSwitch(input: Readonly<{
  agentId: CatalogAgentId;
  previous: ConnectedServiceBindingsV2;
  requested: ConnectedServiceBindingsV2;
  selectedServiceId?: ConnectedAccountServiceKey;
}>) {
  const agent = readCurrentContributionRegistry().agentDefinitionsById.get(input.agentId);
  const purposes = new Map<string, { readonly exclusiveGroup: string; readonly serviceId: ConnectedAccountServiceKey }>();
  for (const purpose of agent ? projectAgentConnectedAccounts(agent) : []) {
    if (!purpose.exclusiveGroup) continue;
    const serviceId = buildQualifiedPluginContributionKey(purpose.service);
    purposes.set(`${purpose.exclusiveGroup}:${serviceId}`, { exclusiveGroup: purpose.exclusiveGroup, serviceId });
  }
  const alternatives = [...purposes.values()];
  const previous = input.previous.bindingsByServiceId;
  const bindingsByServiceId = { ...input.requested.bindingsByServiceId };
  const namesAccount = ({ serviceId }: { serviceId: ConnectedAccountServiceKey }) => {
    const binding = bindingsByServiceId[serviceId];
    return binding !== undefined && binding.source !== 'native';
  };
  const newlyChosen = (alternative: (typeof alternatives)[number]) =>
    namesAccount(alternative) && (input.selectedServiceId !== undefined
      ? input.selectedServiceId === alternative.serviceId
      : !sameChoice(previous[alternative.serviceId], bindingsByServiceId[alternative.serviceId]));
  if (findConflictingConnectedAccountAlternative(alternatives, newlyChosen)) return null;

  const retained = new Set(withoutNamedConnectedAccountAlternatives(alternatives, newlyChosen));
  for (const alternative of alternatives) {
    if (!retained.has(alternative) && (namesAccount(alternative) || previous[alternative.serviceId]?.source !== undefined)) {
      bindingsByServiceId[alternative.serviceId] = { source: 'native' };
    }
  }

  const replacing = new Set<ConnectedAccountServiceKey>();
  const retired = new Set<ConnectedAccountServiceKey>();
  for (const alternative of alternatives) {
    if (!namesAccount(alternative)) continue;
    for (const other of alternatives) {
      if (other.exclusiveGroup !== alternative.exclusiveGroup || other.serviceId === alternative.serviceId) continue;
      const incumbent = previous[other.serviceId];
      if (!incumbent || incumbent.source === 'native' || namesAccount(other)) continue;
      replacing.add(alternative.serviceId);
      retired.add(other.serviceId);
      bindingsByServiceId[other.serviceId] = { source: 'native' };
    }
  }

  return { bindings: { v: 2, bindingsByServiceId } satisfies ConnectedServiceBindingsV2, replacing, retired };
}
