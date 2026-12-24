import type { ResolvedConfiguredAcpBackend } from '@/agent/acp/catalog/configured/resolveBackend';
import { formatMcpToolWireNameV1 } from '@happier-dev/protocol/mcp/servers/tools/mcpToolIdentityV1';
import { isRecord } from '@happier-dev/plugin-sdk';

/** The non-secret definition fields a runtime definition reads; env, launch and auth are resolved elsewhere. */
export type ConfiguredAcpDefinitionShape = Pick<ResolvedConfiguredAcpBackend,
  'backendId' | 'name' | 'title' | 'description' | 'capabilities' | 'defaultMode' | 'defaultModel' | 'runtime' | 'registryRuntime'>;
import type { AcpLaunchResolution } from '@/agent/acp/catalog/configured/resolveAcpLaunch';

import type {
  AcpRuntimeDefinitionInit,
  AcpRuntimeDefinition,
  HostAcpToolNameResolver,
} from './_types';
import { createAcpRuntimeDefinition } from './create';

type ConfiguredSupportFlag = boolean | 'yes' | 'no' | 'unknown';

const resolveGooseAcpToolName: HostAcpToolNameResolver = ({ input }) => {
  if (!isRecord(input._acp) || !isRecord(input._acp.meta) || !isRecord(input._acp.meta.goose)) return null;
  const toolCall = input._acp.meta.goose.toolCall;
  if (!isRecord(toolCall) || typeof toolCall.toolName !== 'string') return null;
  const name = toolCall.toolName.trim();
  if (!name) return null;
  const extension = typeof toolCall.extensionName === 'string' ? toolCall.extensionName.trim() : '';
  if (!extension) return name;
  const prefix = `${extension}__`;
  const tool = name.startsWith(prefix) ? name.slice(prefix.length) : name;
  if (!tool) return null;
  return extension === 'developer' ? tool : formatMcpToolWireNameV1(extension, tool);
};

export function configuredAcpRuntimeConfiguration(backend: Pick<ResolvedConfiguredAcpBackend, 'runtime' | 'registryRuntime'>
  & Partial<Pick<ResolvedConfiguredAcpBackend, 'capabilities'>>) {
  return {
    mcp: { policy: 'pass_through' as const },
    ...(backend.capabilities?.supportsInFlightSteer === true ? { delivery: { steerByPrompt: true as const } } : {}),
    ...(backend.runtime?.stderrRules ? { stderrRules: backend.runtime.stderrRules } : {}),
    ...(backend.runtime?.permissionModeMapping ? { permissionModeMapping: backend.runtime.permissionModeMapping } : {}),
    ...(backend.registryRuntime === 'goose' ? { toolNameResolver: resolveGooseAcpToolName } : {}),
  };
}

function normalizeSupportFlag(value: ConfiguredSupportFlag | undefined): boolean | 'unknown' | undefined {
  if (value === true || value === 'yes') {
    return true;
  }
  if (value === false || value === 'no') {
    return false;
  }
  return value;
}

function buildConfiguredDefinitionInit(params: Readonly<{
  backend: ConfiguredAcpDefinitionShape;
  launch: Extract<AcpLaunchResolution, { kind: 'ready' }>;
  launchEnv?: Readonly<Record<string, string>>;
}>): AcpRuntimeDefinitionInit {
  const capabilities = params.backend.capabilities;
  const { toolNameResolver, ...configuration } = configuredAcpRuntimeConfiguration(params.backend);
  return {
    backendId: params.backend.backendId,
    source: { kind: 'account_configured' },
    identity: {
      backendId: params.backend.backendId,
    },
    ux: {
      name: params.backend.name,
      title: params.backend.title,
      ...(params.backend.description ? { description: params.backend.description } : {}),
      ...(params.backend.defaultMode ? { defaultMode: params.backend.defaultMode } : {}),
      ...(params.backend.defaultModel ? { defaultModel: params.backend.defaultModel } : {}),
    },
    transport: {
      kind: 'stdio',
      launch: {
        kind: 'executable',
        command: params.launch.command,
        args: [...params.launch.args],
        ...(params.launch.runtimeEnv ? { env: params.launch.runtimeEnv } : {}),
      },
    },
    launchEnv: { ...params.launch.env, ...params.launchEnv },
    capabilities: {
      supportsResume: capabilities.supportsLoadSession,
      supportsModes: normalizeSupportFlag(capabilities.supportsModes),
      supportsModels: normalizeSupportFlag(capabilities.supportsModels),
      supportsConfigOptions: normalizeSupportFlag(capabilities.supportsConfigOptions),
      supportsPromptImages: normalizeSupportFlag(capabilities.promptImageSupport),
      promptImageSupport: capabilities.promptImageSupport,
      supportsToolUse: true,
      supportsPermissionRequests: true,
    },
    ...configuration,
    ...(toolNameResolver ? { callbacks: { toolNameResolver } } : {}),
  };
}

export function normalizeConfiguredAcpDefinition(params: Readonly<{
  backend: ConfiguredAcpDefinitionShape;
  launch: Extract<AcpLaunchResolution, { kind: 'ready' }>;
  launchEnv?: Readonly<Record<string, string>>;
}>): AcpRuntimeDefinition {
  return createAcpRuntimeDefinition(buildConfiguredDefinitionInit(params));
}
