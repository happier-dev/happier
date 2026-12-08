import type { AccountSettings } from '@happier-dev/protocol/account/settings/accountSettings';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { MultiProviderPoolModelV1, MultiProviderPoolPinV1, MultiProviderPoolV1 } from '@happier-dev/protocol/connect/multiProviderPoolV1';
import type { AgentExecutionTargetV1, ConnectedServiceBindingsV2 } from '@happier-dev/protocol';

import { matchMultiProviderPoolModelRow } from '../agentTransition/multiProviderPoolTransitionSelection';

export type MultiProviderPoolLaunchRoute = Readonly<{
  pin: MultiProviderPoolPinV1;
  model: MultiProviderPoolModelV1;
  serviceId: string;
  groupId: string;
}>;

type PoolError = 'multi_provider_pool_unavailable' | 'multi_provider_pool_selection_incompatible' | 'multi_provider_pool_mapping_unavailable';

export function resolveSessionSpawnMultiProviderPool(params: Readonly<{
  settings: AccountSettings;
  poolId?: string | null;
  poolSnapshot?: MultiProviderPoolV1 | null;
  authoredAgent?: AgentExecutionTargetV1;
  authoredModelId?: string;
  authoredOptions?: Readonly<Record<string, { value: unknown }>>;
  authoredBindings?: ConnectedServiceBindingsV2 | null;
  authoredProviderBinding: boolean;
}>): { kind: 'ordinary' } | { kind: 'refused'; errorCode: PoolError }
  | { kind: 'pool'; pool: MultiProviderPoolV1; routes: Iterable<MultiProviderPoolLaunchRoute> } {
  const { poolId, authoredAgent, authoredModelId, authoredOptions, authoredBindings, authoredProviderBinding } = params;
  if (poolId === null || params.poolSnapshot === null) return { kind: 'ordinary' };
  const bindings = Object.entries(authoredBindings?.bindingsByServiceId ?? {});
  const hasSpecificSource = authoredBindings === null || bindings.length > 0 || authoredProviderBinding;
  if (!params.poolSnapshot && poolId === undefined && (authoredAgent || hasSpecificSource)) return { kind: 'ordinary' };
  const selectedPoolId = params.poolSnapshot?.id ?? poolId ?? params.settings.defaultMultiProviderPoolIdV1;
  if (selectedPoolId == null) return { kind: 'ordinary' };
  const pool = params.poolSnapshot ?? params.settings.multiProviderPoolsV1.find(entry => entry.id === selectedPoolId);
  if (!pool) return { kind: 'refused', errorCode: 'multi_provider_pool_unavailable' };
  if (authoredBindings === null || authoredProviderBinding) return { kind: 'refused', errorCode: 'multi_provider_pool_selection_incompatible' };

  const authoredAgentKey = authoredAgent ? buildBackendTargetKeyV2(authoredAgent) : undefined;
  const connectedBindings = bindings.filter(([, binding]) => binding.source === 'connected');
  const compatible = (model: MultiProviderPoolModelV1) => authoredAgentKey === undefined
    || buildBackendTargetKeyV2(model.agentTarget) === authoredAgentKey;
  function* projectRoutes(selectedPool: MultiProviderPoolV1): Generator<MultiProviderPoolLaunchRoute> {
    for (const [activeLegIndex, leg] of selectedPool.legs.entries()) {
      const group = leg.group;
      const serviceId = buildQualifiedPluginContributionKey(group.service);
      const groupId = group.groupId;
      const existingBinding = authoredBindings?.bindingsByServiceId[serviceId];
      if (connectedBindings.length > 1 || existingBinding?.source === 'native' ||
        (connectedBindings.length === 1 && (existingBinding?.source !== 'connected' ||
          existingBinding.selection !== 'group' || existingBinding.groupId !== groupId))) continue;

      const row = authoredModelId === undefined ? undefined : matchMultiProviderPoolModelRow(selectedPool, activeLegIndex,
        model => compatible(model) && model.modelId === authoredModelId, optionId => authoredOptions?.[optionId]?.value);
      const model = row?.[activeLegIndex] ?? (leg.fallback && compatible(leg.fallback) ? leg.fallback : undefined);
      if (model) yield { pin: { v: 1, pool: selectedPool, activeLegIndex }, model, serviceId, groupId };
    }
  }
  const routes = projectRoutes(pool);
  const first = routes.next();
  if (!first.done) return { kind: 'pool', pool, routes: (function* () {
    yield first.value;
    yield* routes;
  })() };
  return { kind: 'refused', errorCode: authoredAgent || hasSpecificSource
    ? 'multi_provider_pool_selection_incompatible' : 'multi_provider_pool_mapping_unavailable' };
}
