import type { TargetSecretSourcesV1 } from '@/plugins/runtime/lifecycle/contributions/targetSecretSources';
import { randomUUID } from 'node:crypto';
import type { StoredCredentials } from '@/persistence';
import type { SavedSecretOperationContextV1 } from '@/settings/secrets/hydrateSavedSecretCatalog';
import { runWithServerHttpBaseUrl, resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import type { createRegistryUpdateCheck } from '@happier-dev/protocol/registries/updates/registryUpdateCheckV1';
import type { RegistryAppUpdateEnvironmentV1 } from '@happier-dev/protocol/registries';

type RegistryUpdateChecker = ReturnType<typeof createRegistryUpdateCheck>;

/** One composition for manual Actions and the daemon's existing update gate. */
export function createCliRegistryUpdateCheck(input: Readonly<{
  credentials: StoredCredentials; serverId?: string; serverHttpBaseUrl?: string; signal?: AbortSignal;
  operationContext?: SavedSecretOperationContextV1;
  secretSources?: TargetSecretSourcesV1;
  readEnvironment?: (environmentId: string) => Promise<RegistryAppUpdateEnvironmentV1>;
}>) {
  const baseUrl = input.operationContext?.serverHttpBaseUrl ?? input.serverHttpBaseUrl ?? resolveServerHttpBaseUrl();
  let checkerPromise: Promise<RegistryUpdateChecker> | undefined;
  const ensureChecker = (): Promise<RegistryUpdateChecker> => {
    checkerPromise ??= Promise.all([
      import('@happier-dev/protocol/prompts/library/skills/skillActionOperations'),
      import('@/session/actions/approvals/artifactStore'),
      import('@/settings/mcp/mcpServerStore'),
      import('@/mcp/servers/registryUpdateTracker'),
      import('@/agent/acp/catalog/acpCatalogStore'),
      import('@/agent/acp/catalog/registry/agentRegistryUpdateTracker'),
      import('@/daemon/browser/extensions/registryUpdateTracker'),
      import('@/plugins/store/marketplace/service'),
      import('../createCliRegistryHost'),
      import('@happier-dev/protocol/registries/updates/registryUpdateCheckV1'),
      import('./trackers/pluginUpdateTracker'),
      import('@happier-dev/protocol/registries/updates/skillsUpdateTrackerV1'),
    ]).then(([
      { createSkillActionExecuteV1 },
      { createCliApprovalsArtifactStore },
      { createCliMcpServerStore, createCliMcpServerStoreForOperation },
      { createMcpRegistryUpdateTracker },
      { createCliAcpCatalogStore },
      { createAgentRegistryUpdateTracker },
      { createBrowserExtensionRegistryUpdateTracker },
      { createMarketplaceIndexService },
      { createCliRegistryHostV1 },
      { createRegistryUpdateCheck },
      { createPluginRegistryUpdateTracker },
      { createSkillsUpdateTracker },
    ]) => runWithServerHttpBaseUrl(baseUrl, () => {
      const account = createCliApprovalsArtifactStore({ credentials: input.credentials, serverId: input.serverId,
        operationContext: input.operationContext });
      const registry = createCliRegistryHostV1({ ...input, port: account.promptLibraryStore.organization });
      const skills = createSkillActionExecuteV1({ store: account.promptLibraryStore, skillRules: account.skillRules, randomId: randomUUID,
        readRegistryItem: registry.readRegistryItem, readRegistrySource: registry.readRegistrySource,
        fetchRegistrySkillFiles: registry.filesForPointer, readLinkSkills: registry.readLinkSkills, fetchLinkSkillFiles: registry.fetchLinkSkillFiles,
        // Update operations never create skills or write Session selection.
        includeInSession: async () => { throw new Error('registry_update_cannot_include_in_session'); },
      });
      const mcpStore = input.operationContext
        ? createCliMcpServerStoreForOperation({ operationContext: input.operationContext, serverId: input.serverId, signal: input.signal })
        : createCliMcpServerStore({ credentials: input.credentials, serverId: input.serverId, signal: input.signal });
      return createRegistryUpdateCheck({ trackers: [createSkillsUpdateTracker({ surface: 'cli', execute: skills, signal: input.signal }),
        createMcpRegistryUpdateTracker({ store: mcpStore }),
        createAgentRegistryUpdateTracker({ store: createCliAcpCatalogStore(input) }),
        createBrowserExtensionRegistryUpdateTracker({ signal: input.signal }),
        createPluginRegistryUpdateTracker({ signal: input.signal,
          readGitPluginPointer: createMarketplaceIndexService({ registryHost: registry }).readGitPluginPointer })],
        ctx: registry.fetchContext, admitSource: registry.fetchContext.admitSource, readSources: registry.readSources, readEnvironment: input.readEnvironment });
    })).catch((error) => {
      checkerPromise = undefined;
      throw error;
    });
    return checkerPromise;
  };
  return {
    checkNow: async (filter?: Parameters<RegistryUpdateChecker['checkNow']>[0]) => {
      const checker = await ensureChecker();
      return runWithServerHttpBaseUrl(baseUrl, () => checker.checkNow(filter));
    },
    runBackgroundAutoUpdateCheck: async () => {
      const checker = await ensureChecker();
      return runWithServerHttpBaseUrl(baseUrl, () => checker.runBackgroundAutoUpdateCheck());
    },
  };
}
