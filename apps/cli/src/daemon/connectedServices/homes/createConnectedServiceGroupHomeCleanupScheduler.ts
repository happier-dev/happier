import { readBuiltInLegacyConnectedAccountServiceKeyIngress } from '@happier-dev/protocol/connect/connected-service-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';

import { resolveTrackedSessionCatalogAgentId } from '../../sessions/resolveTrackedSessionCatalogAgentId';
import type { ConnectedServiceRuntimeRegistry } from '../runtimeRegistry/registry';
import { hasTrackedConnectedServiceGroupBinding, resolveTrackedConnectedServiceBindingsRaw } from '../trackedSessionConnectedServiceBindings';
import { parseConnectedServicesBindings } from '../parseConnectedServicesBindings';
import { ConnectedServiceGroupHomeCleanupScheduler } from './ConnectedServiceGroupHomeCleanupScheduler';
import type { ReadonlyTrackedSessionMap } from '@/daemon/sessions/sessionTrackingKey';

export function createConnectedServiceGroupHomeCleanupScheduler(params: Readonly<{
  activeServerDir: string;
  additionalAccountHomeRoots?: readonly string[];
  runtimeRegistry?: ConnectedServiceRuntimeRegistry;
  trackedSessionsByKey: ReadonlyTrackedSessionMap;
}>): ConnectedServiceGroupHomeCleanupScheduler {
  return new ConnectedServiceGroupHomeCleanupScheduler({
    activeServerDir: params.activeServerDir,
    additionalAccountHomeRoots: params.additionalAccountHomeRoots,
    runtimeRegistry: params.runtimeRegistry,
    hasLiveAccountTarget: account => {
      const serviceKey = buildQualifiedPluginContributionKey(account.service);
      return [...params.trackedSessionsByKey.values()].some(tracked =>
        parseConnectedServicesBindings(resolveTrackedConnectedServiceBindingsRaw(tracked)).some(binding =>
          binding.serviceId === serviceKey && binding.profileId === account.accountId));
    },
    hasLiveTarget: ({ serviceId, groupId, agentId }) => {
      // Group-home paths retain the bundled scalar service identity, while
      // current and released tracked bindings parse to qualified Account keys.
      const serviceKey = readBuiltInLegacyConnectedAccountServiceKeyIngress(serviceId);
      if (!serviceKey) return false;
      for (const tracked of params.trackedSessionsByKey.values()) {
        const trackedAgentId = resolveTrackedSessionCatalogAgentId(tracked);
        if (trackedAgentId !== agentId) continue;
        if (hasTrackedConnectedServiceGroupBinding({ tracked, serviceId: serviceKey, groupId })) {
          return true;
        }
      }
      return false;
    },
  });
}
