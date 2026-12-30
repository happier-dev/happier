import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { RuntimeDescriptorV1 } from '@happier-dev/protocol';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import type { CatalogAgentLookupId } from '@/agent/catalog/ids';
import type { BackendTargetRefV1 } from '@happier-dev/protocol';
import type { AcpCatalogSnapshotV1 } from '@happier-dev/protocol/acp/catalog/catalogRowsV1';

import { resolveConfiguredAcpProbeCacheVariant } from './configuredAcpProbeCacheVariant';
import type { PreflightSessionControlsProbeKind, PreflightSessionControlsProbeParams } from './preflightSessionControlsProbeAdapterTypes';

export async function resolveAgentProbeVariant(params: Readonly<{
  agentId: CatalogAgentLookupId;
  catalogEntry?: AgentCatalogEntry | null;
  runtimeCacheKey?: string;
  probeKind?: PreflightSessionControlsProbeKind;
  backendTarget?: BackendTargetRefV1;
  runtimeDescriptorV1?: RuntimeDescriptorV1;
  runtimeKindOverride?: string;
  accountSettings?: Readonly<Record<string, unknown>> | null;
  acpCatalogSnapshot?: AcpCatalogSnapshotV1;
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
  env?: NodeJS.ProcessEnv;
}> & Pick<PreflightSessionControlsProbeParams, 'homeServerIds' | 'configOptionOverrides'>): Promise<string> {
  const configuredAcpVariant = await resolveConfiguredAcpProbeCacheVariant({
    agentId: params.agentId,
    backendTarget: params.backendTarget,
    accountSettings: params.accountSettings,
    catalogSnapshot: params.acpCatalogSnapshot,
  });

  const probeKind = params.probeKind ?? 'models';
  const resolveEntryVariant = (entry: AgentCatalogEntry | null) => {
    const resolveVariant = entry?.resolveSessionControlsProbeVariant ?? entry?.resolveModelsProbeVariant;
    const input = {
      backendTarget: params.backendTarget,
      runtimeDescriptorV1: params.runtimeDescriptorV1,
      runtimeKindOverride: params.runtimeKindOverride,
      homeServerIds: params.homeServerIds,
      configOptionOverrides: params.configOptionOverrides,
      probeKind,
      accountSettings: params.accountSettings ?? null,
      pluginSettings: params.pluginSettings,
      env: params.env,
    };
    return resolveVariant?.(input) ?? null;
  };
  const entryVariant = configuredAcpVariant ?? (params.catalogEntry === undefined
    ? await readCurrentCatalogHook(params.agentId, resolveEntryVariant)
    : resolveEntryVariant(params.catalogEntry));
  const variant = entryVariant ?? `${params.agentId}:default`;
  return params.runtimeCacheKey || params.runtimeDescriptorV1 || params.runtimeKindOverride !== undefined || params.pluginSettings !== undefined
    ? JSON.stringify([params.runtimeCacheKey ?? null, variant, params.runtimeDescriptorV1 ?? null, params.runtimeKindOverride ?? null, params.pluginSettings ?? null]) : variant;
}
