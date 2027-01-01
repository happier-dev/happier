/**
 * Codex ACP Backend Factory
 *
 * Creates an ACP backend for Codex via the optional `codex-acp` capability install.
 * Mirrors the Gemini ACP factory pattern (single place for command resolution).
 */

import { AcpBackend, type AcpBackendOptions, type AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { AgentBackend, AgentFactoryOptions, McpServerConfig } from '@/agent/core';
import { resolveCodexAcpSpawn, type SpawnSpec } from '@/backends/codex/acp/resolveCommand';
import { resolveCodexApiKeyAuthMethodId } from '@/backends/codex/cli/auth/readCodexEnvironmentAuthState';
import type { PermissionMode } from '@/api/types';
import { CodexAcpTransport } from './transport';
import { readPositiveIntEnv } from '@/utils/readPositiveIntEnv';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';
import { withCodexNativeStartupLock } from '../utils/withCodexNativeStartupLock';

export interface CodexAcpBackendOptions extends AgentFactoryOptions {
  reasoningSummary?: 'auto' | 'none';
  mcpServers?: Record<string, McpServerConfig>;
  permissionHandler?: AcpPermissionHandler;
  /**
   * Optional Happier permission mode. When provided and non-default, Codex ACP is started with
   * config overrides derived from this mode (approval/sandbox presets).
   */
  permissionMode?: PermissionMode;
}

export interface CodexAcpBackendResult {
  backend: AgentBackend;
  spawn: SpawnSpec;
}

function resolveCodexAcpInitTimeoutMs(spawn: SpawnSpec): number {
  const npxSpecific = spawn.command === 'npx'
    ? readPositiveIntEnv('HAPPIER_CODEX_ACP_NPX_INIT_TIMEOUT_MS')
    : null;
  const base = readPositiveIntEnv('HAPPIER_CODEX_ACP_INIT_TIMEOUT_MS');
  return npxSpecific ?? base ?? 180_000;
}

function resolveCodexAcpPreToolIdleTimeoutMs(): number {
  return readPositiveIntEnv('HAPPIER_CODEX_ACP_PRE_TOOL_IDLE_TIMEOUT_MS') ?? 1_000;
}

export function createCodexAcpBackend(options: CodexAcpBackendOptions): CodexAcpBackendResult {
  const mergedEnv = buildEffectiveProcessEnv(process.env, options.env, options.unsetEnv);
  const spawn = resolveCodexAcpSpawn({
    permissionMode: options.permissionMode,
    reasoningSummary: options.reasoningSummary,
    env: mergedEnv,
  });

  const authMethodId = resolveCodexApiKeyAuthMethodId(mergedEnv);

  const backendOptions: AcpBackendOptions = {
    agentName: 'codex',
    cwd: options.cwd,
    command: spawn.command,
    args: spawn.args,
    env: options.env,
    ...(options.unsetEnv?.length ? { unsetEnv: options.unsetEnv } : {}),
    withProcessStartup: async (initialize, signal) => await withCodexNativeStartupLock(
      resolveCodexAcpInitTimeoutMs(spawn), initialize, signal,
    ),
    mcpServers: options.mcpServers,
    permissionHandler: options.permissionHandler,
    transportHandler: new CodexAcpTransport(
      resolveCodexAcpInitTimeoutMs(spawn),
      resolveCodexAcpPreToolIdleTimeoutMs(),
    ),
    ...(authMethodId
      ? { authentication: { kind: 'static' as const, methodId: authMethodId } }
      : {}),
  };

  return { backend: new AcpBackend(backendOptions), spawn };
}
