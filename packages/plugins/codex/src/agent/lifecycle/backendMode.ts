import type { AgentCliSessionCommandPluginSettingsV1 } from '@happier-dev/plugin-sdk/agents/runtime';

import {
  codexRuntimeDescriptorDeclaresLegacyMcp,
  isLegacyMcpBackendMode,
  type CodexBackendMode,
  normalizeCodexBackendMode,
  readCanonicalCodexAgentRuntimeDescriptorV1,
} from '../../protocol/runtimeDescriptorV1.js';

export class CodexLegacyMcpBackendModeUnsupportedError extends Error {
  readonly code = 'codex_legacy_mcp_backend_mode_unsupported';

  constructor() {
    super('The legacy Codex MCP runtime is no longer available. Select App Server or ACP explicitly.');
    this.name = 'CodexLegacyMcpBackendModeUnsupportedError';
  }
}

function assertNoLegacyMcpBackendMode(params: Readonly<{
  backendMode?: unknown;
  codexBackendMode?: unknown;
  defaultBackendMode?: unknown;
  runtimeDescriptorV1?: unknown;
}>): void {
  if (
    isLegacyMcpBackendMode(params.backendMode)
    || isLegacyMcpBackendMode(params.codexBackendMode)
    || isLegacyMcpBackendMode(params.defaultBackendMode)
    || codexRuntimeDescriptorDeclaresLegacyMcp(params.runtimeDescriptorV1)
  ) {
    throw new CodexLegacyMcpBackendModeUnsupportedError();
  }
}

export function resolveCanonicalCodexBackendMode(params: Readonly<{
  backendMode?: unknown;
  codexBackendMode?: unknown;
  runtimeDescriptorV1?: unknown;
}>): CodexBackendMode | undefined {
  assertNoLegacyMcpBackendMode(params);
  const runtimeDescriptor = readCanonicalCodexAgentRuntimeDescriptorV1(
    params.runtimeDescriptorV1,
  );
  const runtimeBackendMode = normalizeCodexBackendMode(runtimeDescriptor?.backendMode);
  if (runtimeBackendMode) {
    return runtimeBackendMode;
  }

  const requestedBackendMode =
    normalizeCodexBackendMode(params.backendMode)
    ?? normalizeCodexBackendMode(params.codexBackendMode);
  if (requestedBackendMode) {
    return requestedBackendMode;
  }

  return undefined;
}

export function resolveCanonicalCodexBackendModeFromCompatInput(params: Readonly<{
  backendMode?: unknown;
  codexBackendMode?: unknown;
  experimentalCodexAcp?: boolean;
  runtimeDescriptorV1?: unknown;
}>): CodexBackendMode | undefined {
  return resolveCanonicalCodexBackendMode({
    backendMode: params.backendMode,
    codexBackendMode: params.codexBackendMode ?? (params.experimentalCodexAcp === true ? 'acp' : undefined),
    runtimeDescriptorV1: params.runtimeDescriptorV1,
  });
}

export function resolveCodexBackendModeForRun(opts: Readonly<{
  backendMode?: unknown;
  codexBackendMode?: unknown;
  defaultBackendMode?: unknown;
}>): CodexBackendMode {
  assertNoLegacyMcpBackendMode(opts);
  const explicitMode =
    normalizeCodexBackendMode(opts.backendMode)
    ?? normalizeCodexBackendMode(opts.codexBackendMode);
  if (explicitMode) return explicitMode;

  const defaultMode = normalizeCodexBackendMode(opts.defaultBackendMode);
  return defaultMode ?? 'appServer';
}

export function resolveCodexSessionBackendMode(params: Readonly<{
  accountSettings?: Readonly<Record<string, unknown>> | null;
  pluginSettings?: AgentCliSessionCommandPluginSettingsV1 | null;
  runtimeDescriptorV1?: unknown;
  runtimeKindOverride?: string;
}>): CodexBackendMode | null {
  const runtimeMode = resolveCanonicalCodexBackendMode({ runtimeDescriptorV1: params.runtimeDescriptorV1 });
  if (runtimeMode) return runtimeMode;
  const predecessorMode = resolveCanonicalCodexBackendMode({ backendMode: params.runtimeKindOverride });
  if (predecessorMode) return predecessorMode;
  const scopedMode = normalizeCodexBackendMode(params.pluginSettings?.account?.codexBackendMode);
  if (scopedMode) return scopedMode;
  const settings = params.accountSettings ?? {};
  return resolveCodexBackendModeForRun({
    codexBackendMode: settings.codexBackendMode,
    defaultBackendMode: settings.experimentalCodexAcp === true ? 'acp' : 'appServer',
  });
}
