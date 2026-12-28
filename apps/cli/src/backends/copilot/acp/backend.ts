/**
 * Copilot ACP Backend - GitHub Copilot CLI agent via ACP.
 *
 * Copilot CLI must be installed and available in PATH.
 * ACP mode: `copilot --acp`
 */

import { AcpBackend, type AcpBackendOptions, type AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { AgentBackend, AgentFactoryOptions, McpServerConfig } from '@/agent/core';
import { copilotTransport } from '@/backends/copilot/acp/transport';
import type { PermissionMode } from '@/api/types';
import { normalizePermissionModeToIntent } from '@/agent/runtime/permission/permissionModeCanonical';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';
import { resolveGithubCliForChild } from '@/capabilities/deps/gh';

export interface CopilotBackendOptions extends AgentFactoryOptions {
  mcpServers?: Record<string, McpServerConfig>;
  permissionHandler?: AcpPermissionHandler;
  permissionMode?: PermissionMode;
}

/**
 * Map Happier permission modes to Copilot CLI flags.
 *
 * Copilot CLI uses `--yolo` / `--allow-all-tools` rather than the
 * `OPENCODE_PERMISSION` env var used by OpenCode-family agents.
 */
function buildCopilotPermissionArgs(permissionMode: PermissionMode | null | undefined): string[] {
  const intent = normalizePermissionModeToIntent(permissionMode ?? 'default') ?? 'default';
  if (intent === 'yolo') {
    return ['--yolo'];
  }
  return [];
}

export function buildCopilotAcpBackendOptions(options: CopilotBackendOptions): AcpBackendOptions {
  const processEnv = buildEffectiveProcessEnv(process.env, options.env, options.unsetEnv);
  const launch = requireProviderCliLaunchSpec('copilot', { processEnv });
  const githubCli = resolveGithubCliForChild(processEnv, options.cwd);

  return {
    agentName: 'copilot',
    cwd: options.cwd,
    command: launch.command,
    args: [...launch.args, '--acp', ...buildCopilotPermissionArgs(options.permissionMode)],
    env: {
      // Suppress Copilot CLI debug noise by default; callers may override via options.env.
      NODE_ENV: 'production',
      DEBUG: '',
      ...options.env,
      ...githubCli.env,
    },
    ...(options.unsetEnv?.length ? { unsetEnv: options.unsetEnv } : {}),
    mcpServers: options.mcpServers,
    permissionHandler: options.permissionHandler,
    transportHandler: copilotTransport,
  };
}

export function createCopilotBackend(options: CopilotBackendOptions): AgentBackend {
  return new AcpBackend(buildCopilotAcpBackendOptions(options));
}
