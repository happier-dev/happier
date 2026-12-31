import { basename, join } from 'node:path';

import { qualifiedPurposeKey } from '@happier-dev/protocol/connect/connected-account-purpose-bindings';
import { buildQualifiedPluginContributionKey } from '@happier-dev/protocol/plugins/contribution-identity';
import type { QualifiedConnectedAccountRef, QualifiedConnectedAccountPurposeBindingV1 } from '@happier-dev/protocol';
import type { AgentConnectedAccountNativeHomeV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import type { CatalogAgentId } from '@/agent/catalog/ids';
import type { AgentSpawnQualifiedPurposeBindingSnapshot } from '../requestAuth/prepareConnectedAccountRequestAuthForSpawn';
import { resolveConnectedServiceHomeDir, resolveConnectedServiceGroupHomeDir, resolveReleasedAntigravityNativeHome } from '../homes/resolveConnectedServiceHomeDir';

/** Where an Agent's native home lies below its connected-service home; null when it has no durable one. */
export function readNativeHomeDirectoryName(nativeHome: AgentConnectedAccountNativeHomeV1): string | null {
  const directoryName = nativeHome.materializedDirectoryName;
  if (!directoryName) return null;
  if (directoryName !== basename(directoryName) || directoryName.includes('\\')
    || directoryName === '.' || directoryName === '..') {
    throw new Error('Connected Account native-home directory declaration is invalid');
  }
  return directoryName;
}

/** The one physical layout for an already selected native-home Account or group. */
export function resolveConnectedServiceNativeHomeTargetRoot(input: Readonly<{
  agentId: CatalogAgentId;
  activeServerDir: string;
  nativeHome: AgentConnectedAccountNativeHomeV1;
  target: QualifiedConnectedAccountPurposeBindingV1['target'];
}>): string | null {
  const directoryName = readNativeHomeDirectoryName(input.nativeHome);
  if (!directoryName) return null;
  const target = input.target;
  const releasedHome = target.kind === 'account' && input.agentId === 'antigravity'
    ? resolveReleasedAntigravityNativeHome({ activeServerDir: input.activeServerDir, account: target.account }) : null;
  if (releasedHome) return releasedHome;
  return join(target.kind === 'account' ? resolveConnectedServiceHomeDir({
      activeServerDir: input.activeServerDir,
      serviceId: buildQualifiedPluginContributionKey(target.account.service),
      profileId: target.account.accountId, agentId: input.agentId,
    }) : resolveConnectedServiceGroupHomeDir({
      activeServerDir: input.activeServerDir,
      serviceId: buildQualifiedPluginContributionKey(target.service),
      groupId: target.groupId, agentId: input.agentId,
    }), directoryName);
}

/** Native-home selection is independent of whether a service emits credential files. */
export function resolveConnectedServiceNativeHomePurposeSelection(input: Readonly<{
  nativeHome: AgentConnectedAccountNativeHomeV1;
  snapshot: AgentSpawnQualifiedPurposeBindingSnapshot | null;
}>): Readonly<{
  purposes: NonNullable<AgentSpawnQualifiedPurposeBindingSnapshot['authorizedPurposes']>;
  prepareWithoutFiles: boolean;
}> {
  const boundKeys = new Set((input.snapshot?.bindings ?? []).map(binding => qualifiedPurposeKey(binding.purpose)));
  const explicitScopes = (input.snapshot?.authorizedPurposes ?? [])
    .filter(scope => input.nativeHome.purposes?.includes(scope.purpose.purpose));
  const scopes = new Map([...(input.snapshot?.fileMaterializationPurposes ?? []), ...explicitScopes]
    .map(scope => [qualifiedPurposeKey(scope.purpose), scope] as const));
  return {
    purposes: [...scopes.values()].filter(scope => boundKeys.has(qualifiedPurposeKey(scope.purpose))),
    prepareWithoutFiles: explicitScopes.some(scope => boundKeys.has(qualifiedPurposeKey(scope.purpose))),
  };
}

/** Read-only layout decision shared by launch preparation and runtime preflight. */
export function resolveConnectedServiceNativeHomeTarget(input: Readonly<{
  agentId: CatalogAgentId;
  activeServerDir: string;
  nativeHome: AgentConnectedAccountNativeHomeV1;
  snapshot: AgentSpawnQualifiedPurposeBindingSnapshot | null;
  expectedAccountsByPurposeKey?: ReadonlyMap<string, QualifiedConnectedAccountRef>;
  probePurpose?: 'probe';
}>): string | null {
  const directoryName = input.nativeHome.materializedDirectoryName;
  if (!directoryName || input.probePurpose === 'probe') return null;
  const selection = resolveConnectedServiceNativeHomePurposeSelection(input);
  const selectedKeys = new Set(selection.purposes.map(scope => qualifiedPurposeKey(scope.purpose)));
  const nativeBindings = (input.snapshot?.bindings ?? []).filter(binding => selectedKeys.has(qualifiedPurposeKey(binding.purpose)));
  if (nativeBindings.length === 0) return null;
  const roots = new Set(nativeBindings.map(binding => {
    const selectedAccount = binding.target.kind === 'group' && input.nativeHome.groupHome === 'selectedAccount'
      ? input.expectedAccountsByPurposeKey?.get(qualifiedPurposeKey(binding.purpose)) : undefined;
    if (binding.target.kind === 'group' && input.nativeHome.groupHome === 'selectedAccount'
      && (!selectedAccount || buildQualifiedPluginContributionKey(selectedAccount.service)
        !== buildQualifiedPluginContributionKey(binding.target.service))) {
      throw new Error('Connected Account native-home selected member is unavailable');
    }
    const target = selectedAccount ? { kind: 'account' as const, account: selectedAccount } : binding.target;
    return resolveConnectedServiceNativeHomeTargetRoot({ ...input, target });
  }));
  if (roots.size !== 1) throw new Error('Connected Account native-home identity is ambiguous');
  return [...roots][0]!;
}
