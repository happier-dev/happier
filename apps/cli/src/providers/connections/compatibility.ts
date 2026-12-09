import { projectProviderBindingCompatibilityForConnectionV1 } from '@happier-dev/protocol/providers/binding-compatibility';
import type { ProviderSettingsV1 } from '@happier-dev/protocol/providers/settings/v1';
import type { DaemonProviderAgentCompatibilitySummaryV1 } from '@happier-dev/protocol/rpc/providers';
import { buildBackendTargetKeyV2 } from '@happier-dev/protocol/backends/targets/backendTargetRefV2';
import { listAgentExecutionTargetsV1 } from '@happier-dev/protocol/agents/executionTargetV1';

import type { PluginRuntimeRegistryLease } from '@/plugins/runtime/reload/controller';
import { readLeasedAgentProviderBindingAdapter } from '@/plugins/runtime/providerBindings/adapter';
import type { ResolvedAgentContribution } from '@/plugins/projection/registry/types';
import type { ResolvedProviderConnectionRecord } from '@/providers/registry';
import { prepareProviderConnectionBindingCompatibility } from '@/providers/catalog/compatibility';

function readAgentName(
  contribution: ResolvedAgentContribution,
  agentId: string,
): string {
  const rich = contribution.richDefinition;
  if (rich) {
    const title = rich.definition.title;
    const localizedTitle = typeof title === 'string' ? title : title.fallback;
    if (localizedTitle.trim().length > 0) return localizedTitle.trim();
  }
  const runtimeTitle = contribution.runtimeSpec?.title;
  return typeof runtimeTitle === 'string' && runtimeTitle.trim().length > 0
    ? runtimeTitle.trim()
    : agentId;
}

/**
 * Bounded, non-secret connection-level projection for Settings → Works with.
 * Static support and the executable adapter are read from one leased generation;
 * the UI never infers compatibility from protocol names.
 */
export function projectProviderConnectionCompatibility(input: Readonly<{
  lease: PluginRuntimeRegistryLease;
  connection: ResolvedProviderConnectionRecord;
  providerSettings: ProviderSettingsV1;
}>): readonly DaemonProviderAgentCompatibilitySummaryV1[] {
  const { resolve } = prepareProviderConnectionBindingCompatibility({ record: input.connection, providerSettings: input.providerSettings });
  const summaries: DaemonProviderAgentCompatibilitySummaryV1[] = [];
  const definitions = [...input.lease.registry.contributes.agentDefinitionsById.entries()]
    .sort(([left], [right]) => left.localeCompare(right));
  for (const [agentId, contribution] of definitions) {
    // A declared configuration container is not an executable Agent target.
    const [target] = contribution.identity
      ? listAgentExecutionTargetsV1(contribution.identity)
      : [{ kind: 'backend' as const, backendId: agentId }];
    if (!target) continue;
    const agentTargetKey = buildBackendTargetKeyV2(target);
    const agentName = readAgentName(contribution, agentId);
    // A static declaration without an active adapter is not incompatibility.
    // Omit it until the same leased generation has executable runtime truth.
    if (
      contribution.definition.providerRequirements !== undefined
      && !input.lease.registry.agentRuntimesByAgentId.has(agentId)
    ) {
      continue;
    }
    try {
      const adapter = readLeasedAgentProviderBindingAdapter({ lease: input.lease, agentId });
      if (!adapter) {
        summaries.push({
          agentTargetKey,
          agentName,
          status: 'incompatible',
          reasons: ['agent_external_providers_unsupported'],
        });
        continue;
      }
      const compatibility = resolve({
        agentTargetKey,
        support: adapter.support,
        adapterVersion: adapter.adapter.adapterVersion,
      });
      const projected = projectProviderBindingCompatibilityForConnectionV1(compatibility.result);
      if (projected.status === 'verified') {
        summaries.push({ agentTargetKey, agentName, status: 'verified', reasons: [] });
      } else if (projected.status === 'experimental') {
        summaries.push({ agentTargetKey, agentName, status: 'experimental', reasons: [...projected.reasons] });
      } else {
        summaries.push({ agentTargetKey, agentName, status: 'incompatible', reasons: [...projected.reasons] });
      }
    } catch {
      summaries.push({ agentTargetKey, agentName, status: 'incompatible', reasons: ['adapter_contract_invalid'] });
    }
  }
  return Object.freeze(summaries);
}
