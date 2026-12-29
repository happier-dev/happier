import { relative } from 'node:path';
import { resolveConfiguredNativeHomePath } from '@happier-dev/plugin-sdk/fs';
import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';
import type { AgentCatalogEntry } from '@/agent/catalog/types';
import type { AgentSessionOpenRequest } from '@happier-dev/plugin-sdk/agents/runtime';
import { buildScopedProcessEnv, normalizeUnsetEnvKeys, stripUnsetEnvironmentVariables } from '@/utils/processEnv/buildScopedProcessEnv';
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

export function readLaunchNativeHomeOverride(
  keys: readonly string[],
  environment: Readonly<NodeJS.ProcessEnv> | undefined,
): string | undefined {
  return keys.map(key => environment?.[key]?.trim()).find(Boolean);
}

type NativeHome = Parameters<typeof resolveConfiguredNativeHomePath>[0];

export function resolveOrdinaryNativeHome(
  nativeHome: NativeHome | undefined,
  daemonEnvironment: Readonly<NodeJS.ProcessEnv>,
): string | undefined {
  if (!nativeHome) return undefined;
  const { sourceEnvironmentKey: _sharingSource, ...home } = nativeHome;
  try {
    return resolveConfiguredNativeHomePath(home, daemonEnvironment);
  } catch {
    return undefined;
  }
}

/** The effective home can be native only with an ordinary home supplied by the daemon. */
export function launchUsesOrdinaryNativeHome(input: Readonly<{
  nativeHome: NativeHome | undefined;
  ordinaryNativeHome: string | undefined;
  launchEnvironment: Readonly<NodeJS.ProcessEnv>;
}>): boolean {
  if (!input.ordinaryNativeHome) return false;
  const root = resolveOrdinaryNativeHome(input.nativeHome, input.launchEnvironment);
  return root !== undefined && relative(input.ordinaryNativeHome, root) === '';
}

type NativeLaunchEnvironment = NonNullable<AgentSessionOpenRequest['launchEnvironment']>;

export function omitNativeSignInStandIns(
  launch: NativeLaunchEnvironment,
  input: Readonly<{
    nativeHome: NativeHome | undefined;
    ordinaryNativeHome: string | undefined;
    standInEnvKeys: readonly string[] | undefined;
    baseEnvironment?: Readonly<NodeJS.ProcessEnv>;
  }>,
): NativeLaunchEnvironment {
  if (!input.standInEnvKeys?.length || !input.ordinaryNativeHome) return launch;
  const launchEnvironment = input.baseEnvironment
    ? buildScopedProcessEnv({ baseEnv: input.baseEnvironment, explicitEnv: launch.values, unsetEnvKeys: launch.unset })
    : launch.values;
  if (!launchUsesOrdinaryNativeHome({ ...input, launchEnvironment })) return launch;
  return {
    values: stripUnsetEnvironmentVariables(launch.values, input.standInEnvKeys),
    unset: normalizeUnsetEnvKeys([...launch.unset, ...input.standInEnvKeys]),
  };
}
