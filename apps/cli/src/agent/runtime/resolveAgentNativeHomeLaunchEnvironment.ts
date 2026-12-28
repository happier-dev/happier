import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import { sanitizeEnvVarRecord } from '@/terminal/runtime/envVarSanitization';

export async function resolveAgentNativeHomeLaunchEnvironment(input: Readonly<{
  agent?: Pick<AgentCatalogEntry, 'getConnectedServiceStateSharingDescriptor' | 'resolveSessionRuntimePreferences'> | null;
  settings: Readonly<Record<string, unknown>>;
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1;
  admittedPluginSettings?: AgentCliSessionCommandPluginSettingsV1;
  environment: Readonly<NodeJS.ProcessEnv>;
  directory?: string;
  signal?: AbortSignal;
}>): Promise<Record<string, string>> {
  if (!input.agent?.resolveSessionRuntimePreferences) return {};
  const nativeHome = (await input.agent.getConnectedServiceStateSharingDescriptor?.())?.nativeHome;
  input.signal?.throwIfAborted();
  if (!nativeHome) return {};

  const preferences = await input.agent.resolveSessionRuntimePreferences({
    isExplicitCliSubcommand: false,
    parsed: { agentArgs: [], ...(input.directory === undefined ? {} : { directory: input.directory }) },
    settings: input.settings,
    pluginSettings: input.pluginSettings ?? {},
    environment: input.environment,
    startOrigin: 'daemon',
  }, input.admittedPluginSettings);
  // The declared home is the only preference shared with this launch boundary.
  // Explicit Profile and materialized credential overlays keep their own precedence.
  const value = sanitizeEnvVarRecord(preferences.environmentVariables)[nativeHome.environmentKey];
  return value === undefined ? {} : { [nativeHome.environmentKey]: value };
}
