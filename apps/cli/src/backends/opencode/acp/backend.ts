/**
 * OpenCode ACP Backend - OpenCode agent via ACP
 *
 * This module provides a factory function for creating an OpenCode backend
 * that communicates using the Agent Client Protocol (ACP).
 *
 * OpenCode is resolved through Happier's provider CLI launch spec so managed
 * installs work in packaged/binary environments.
 * ACP mode: `opencode acp`
 */

import { AcpBackend, type AcpBackendOptions, type AcpPermissionHandler } from '@/agent/acp/AcpBackend';
import type { AgentBackend, McpServerConfig, AgentFactoryOptions } from '@/agent/core';
import { openCodeTransport } from '@/backends/opencode/acp/transport';
import { logger } from '@/ui/logger';
import type { PermissionMode } from '@/api/types';
import { buildOpenCodeFamilyPermissionEnv } from '@/backends/openCodeFamily/permission/openCodeFamilyPermissionEnv';
import { resolveOpenCodeFamilyPermissionConfig } from '@/backends/openCodeFamily/permission/openCodeFamilyPermissionPolicy';
import { resolveOpenCodeCliLaunchSpec } from '@/backends/opencode/utils/resolveOpenCodeCliCommand';
import { buildEffectiveProcessEnv } from '@/runtime/isolation/effectiveProcessEnv';
import { parseBooleanEnv } from '@happier-dev/protocol';
import { parse as parseJsonc, type ParseError } from 'jsonc-parser';

export interface OpenCodeBackendOptions extends AgentFactoryOptions {
  /** MCP servers to make available to the agent */
  mcpServers?: Record<string, McpServerConfig>;
  /** Optional permission handler for tool approval */
  permissionHandler?: AcpPermissionHandler;
  /** Optional Happier permission mode (applied to provider-native permissions). */
  permissionMode?: PermissionMode;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/**
 * Adds the permission rules to the config an ACP launch hands to OpenCode. OpenCode 2 reads them
 * only there, not from OPENCODE_PERMISSION. Both versions read the rules of their default agent
 * `build` after the shared ones, so ours are set there too.
 */
function withPermissionRules(configContent: string | undefined, permissionMode: PermissionMode | undefined): string {
  // OpenCode itself accepts comments and trailing commas here.
  const errors: ParseError[] = [];
  const config: unknown = configContent?.trim() ? parseJsonc(configContent, errors, { allowTrailingComma: true }) : {};
  if (errors.length > 0 || !config || typeof config !== 'object' || Array.isArray(config)) {
    throw new Error('OpenCode cannot start: OPENCODE_CONFIG_CONTENT is not a valid JSON object. Correct or remove that environment variable.');
  }
  const permission = resolveOpenCodeFamilyPermissionConfig(permissionMode);
  const { agent, agents, mode } = Object.fromEntries(['agent', 'agents', 'mode']
    .map((key) => [key, asRecord((config as Record<string, unknown>)[key])]));
  return JSON.stringify({
    ...config,
    permission,
    agent: { ...agent, build: { ...asRecord(agent.build), permission } },
    // Where the inherited config describes `build` under these keys too, OpenCode takes that entry over the one above.
    ...(mode.build ? { mode: { ...mode, build: { ...asRecord(mode.build), permission } } } : {}),
    ...(agents.build ? { agents: { ...agents, build: { ...asRecord(agents.build),
      permissions: Object.entries(permission).map(([action, effect]) => ({ action, resource: '*', effect })) } } } : {}),
  });
}

export function createOpenCodeBackend(options: OpenCodeBackendOptions): AgentBackend {
  const effectiveEnv = buildEffectiveProcessEnv(
    process.env,
    {
      // Isolation/runner env should override the parent environment.
      ...options.env,
      ...buildOpenCodeFamilyPermissionEnv(options.permissionMode),
      // Keep output clean; ACP must own stdout.
      NODE_ENV: 'production',
      DEBUG: '',
    },
    options.unsetEnv,
  );
  const mergedEnv: Record<string, string> = Object.fromEntries(
    Object.entries(effectiveEnv).filter((entry): entry is [string, string] => typeof entry[1] === 'string'),
  );
  mergedEnv.OPENCODE_CONFIG_CONTENT = withPermissionRules(mergedEnv.OPENCODE_CONFIG_CONTENT, options.permissionMode);

  const shouldPrintLogs = parseBooleanEnv(mergedEnv['HAPPIER_OPENCODE_ACP_PRINT_LOGS'], true);

  // OpenCode 1 accepts uppercase levels; OpenCode 2 accepts lowercase levels.
  // Let the executable own its default and validate explicitly requested values.
  const logLevel = mergedEnv['HAPPIER_OPENCODE_ACP_LOG_LEVEL']?.trim();
  const launch = resolveOpenCodeCliLaunchSpec(mergedEnv);

  const backendOptions: AcpBackendOptions = {
    agentName: 'opencode',
    cwd: options.cwd,
    command: launch.command,
    args: [
      ...launch.args,
      'acp',
      ...(shouldPrintLogs ? (['--print-logs'] as const) : []),
      ...(logLevel ? ['--log-level', logLevel] : []),
    ],
    env: mergedEnv,
    ...(options.unsetEnv?.length ? { unsetEnv: options.unsetEnv } : {}),
    mcpServers: options.mcpServers,
    permissionHandler: options.permissionHandler,
    transportHandler: openCodeTransport,
  };

  logger.debug('[OpenCode] Creating ACP backend with options:', {
    cwd: backendOptions.cwd,
    command: backendOptions.command,
    args: backendOptions.args,
    mcpServerCount: options.mcpServers ? Object.keys(options.mcpServers).length : 0,
  });

  return new AcpBackend(backendOptions);
}
