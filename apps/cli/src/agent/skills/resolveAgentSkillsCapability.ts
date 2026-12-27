import type { PluginAgentSkillsCapabilityV2 } from '@happier-dev/protocol';

import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { readCurrentCatalogHook, readRegistryCatalogHook } from '@/agent/catalog/runtimeEntry';
import type { ResolvedExecutablePluginRuntimeRegistry } from '@/plugins/runtime/composition/executableTypes';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { FoundNativeSkillScanInput } from '@/prompts/skills/native/scanNativeSkillRoots';
import { readRuntimeDescriptorV1FromMetadata } from '@happier-dev/protocol/sessions/metadata/runtime-descriptor-compat';

type SkillCatalog = Readonly<{ catalogEntriesById: Readonly<Record<string,
  Pick<AgentCatalogEntry, 'skills' | 'resolveNativeSkillDirectories' | 'resolveNativePluginSkillRoots' | 'resolveProbePluginSettings'>>> }>;

const NO_SKILLS: PluginAgentSkillsCapabilityV2 = Object.freeze({
  delivery: 'none', nativeDisable: 'unsupported', liveReload: 'unsupported',
});

/** Reads the same current lazy catalog projection used for Agent tool delivery. */
export function resolveAgentSkillsCapability(
  agentId: string,
  catalog: SkillCatalog = readAgentCatalogSnapshot({ agentId }),
): PluginAgentSkillsCapabilityV2 {
  return catalog.catalogEntriesById[agentId]?.skills ?? NO_SKILLS;
}

/** Listing and byte revalidation consume the same current Agent discovery authority. */
export function resolveAgentFoundSkillSources(catalog: SkillCatalog = readAgentCatalogSnapshot()): FoundNativeSkillScanInput['agents'] {
  return Object.entries(catalog.catalogEntriesById).map(([agentId, entry]) => ({
    agentId,
    nativeRoots: entry.skills?.nativeRoots,
    resolveNativePluginSkillRoots: entry.resolveNativePluginSkillRoots ?? (entry.skills?.nativeRoots
      ? async request => await readCurrentCatalogHook(agentId, acquired => acquired.resolveNativePluginSkillRoots?.(request)) ?? undefined
      : undefined),
  }));
}

/** The Agent interprets its exact non-secret Settings; the host owns filesystem discovery. */
export async function resolveAgentNativeSkillDirectories(agentId: string, input: Readonly<{
  catalog?: SkillCatalog;
  registry?: ResolvedExecutablePluginRuntimeRegistry;
  operationContext?: SavedSecretOperationContextV1;
  sessionMetadata?: unknown;
  signal?: AbortSignal;
}> = {}): Promise<readonly string[]> {
  const { operationContext, signal } = input;
  if (operationContext?.settingsWithheld) return [];
  const entry = (input.catalog ?? input.registry?.contributes ?? readAgentCatalogSnapshot({ agentId })).catalogEntriesById[agentId];
  if (!entry?.resolveNativeSkillDirectories && !entry?.skills?.nativeRoots?.project?.length) return [];

  async function resolve(acquired: typeof entry, registry?: ResolvedExecutablePluginRuntimeRegistry): Promise<readonly string[]> {
    if (!acquired.resolveNativeSkillDirectories) return [];
    let pluginSettings;
    if (operationContext && registry) {
      const identity = registry.contributes.agentDefinitionsById.get(agentId)?.identity;
      if (identity) {
        const [{ createRequesterPluginSettingsSource }, { resolveAgentAccountSettingsApplicationContext }] = await Promise.all([
          import('@/daemon/sessionEncryption/requesterPluginSettings'),
          import('@/plugins/runtime/agentPluginSettings'),
        ]);
        pluginSettings = (await resolveAgentAccountSettingsApplicationContext({
          registry, identity, includeDefaults: false,
          allowNativeAccountState: false, signal,
          source: createRequesterPluginSettingsSource({
            bootstrap: { credentials: operationContext.credentials, serverHttpBaseUrl: operationContext.serverHttpBaseUrl,
              savedSecretOperationContext: operationContext },
            isCurrent: () => operationContext.isCurrent(signal), signal,
          }),
        }))?.pluginSettings;
      }
    } else if (!operationContext) {
      pluginSettings = await acquired.resolveProbePluginSettings?.({ signal });
    }
    if (!pluginSettings) throw new Error('Native skill launch settings are unavailable');
    signal?.throwIfAborted();
    const directories = await acquired.resolveNativeSkillDirectories({ pluginSettings,
      runtimeDescriptorV1: readRuntimeDescriptorV1FromMetadata(input.sessionMetadata) ?? undefined });
    signal?.throwIfAborted();
    return directories;
  }

  if (input.registry) return await readRegistryCatalogHook(input.registry, agentId, resolve) ?? [];
  if (entry.resolveNativeSkillDirectories && !operationContext) return await resolve(entry);
  return await readCurrentCatalogHook(agentId, resolve) ?? [];
}
