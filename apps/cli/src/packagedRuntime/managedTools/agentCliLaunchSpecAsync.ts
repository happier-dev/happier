import {
  agentCliPathRequiresJavaScriptRuntime,
  resolveAgentCliCommandForRuntimeAsync,
  resolveAgentCliJavaScriptRuntimeCommandAsync,
  type AgentCliCommandResolution,
  type AgentCliRuntimeDescriptor,
} from '@happier-dev/cli-common/agents/runtimeResolution';
import { isWindowsShellShimPath } from '@happier-dev/cli-common/windowsCommandInvocation';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScopeStore';

import type { AgentCliLaunchSpec } from './agentCliLaunchSpec';
import { isBun } from '../../utils/runtime';

/**
 * Async cold-path launch-spec resolver sharing the exact runtime-resolution
 * rules of `agentCliLaunchSpec.ts` while deferring `managedJavaScriptRuntime`
 * (archive extractors) and Zod-backed target parsers until a JS-script or
 * Windows `.cmd` shim executable actually requires them.
 */
export async function resolveAgentCliLaunchSpecForRuntimeAsync(
  runtimeSpec: AgentCliRuntimeDescriptor,
  opts: Readonly<{ processEnv?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; cwd?: string }> = {},
): Promise<AgentCliLaunchSpec | null> {
  const processEnv = opts.processEnv ?? sessionProcessEnvironment();
  const cwd = opts.cwd ?? sessionWorkingDirectory();
  const resolved = await resolveAgentCliCommandForRuntimeAsync(runtimeSpec, {
    processEnv,
    cwd,
    isBunRuntime: isBun(),
    currentExecPath: process.execPath,
  });
  if (!resolved) return null;
  return await buildAgentCliLaunchSpecFromResolutionAsync(resolved, { processEnv, platform: opts.platform, cwd });
}

export async function buildAgentCliLaunchSpecFromResolutionAsync(
  resolved: AgentCliCommandResolution,
  opts: Readonly<{ processEnv?: NodeJS.ProcessEnv; platform?: NodeJS.Platform; cwd?: string }> = {},
): Promise<AgentCliLaunchSpec | null> {
  const processEnv = opts.processEnv ?? sessionProcessEnvironment();
  const cwd = opts.cwd ?? sessionWorkingDirectory();
  const platform = opts.platform ?? process.platform;

  if (platform === 'win32' && isWindowsShellShimPath(resolved.command)) {
    const [{ resolveCliRuntimeAssetPath }, { resolveDirectJavaScriptRuntimeCommand }] = await Promise.all([
      import('../assets/resolveCliRuntimeAssetPath'),
      import('@happier-dev/cli-common/agents/managedJavaScriptRuntime'),
    ]);
    const runnerPath = resolveCliRuntimeAssetPath('scripts', 'agent_cli_windows_shim_runner.cjs');
    const runtimeCommand = resolveDirectJavaScriptRuntimeCommand({
      isBunRuntime: isBun(),
      processEnv,
      cwd,
      currentExecPath: process.execPath,
    });
    if (!runtimeCommand) return null;
    return {
      source: resolved.source,
      resolvedPath: resolved.command,
      command: runtimeCommand,
      args: [runnerPath, resolved.command],
    };
  }

  if (!agentCliPathRequiresJavaScriptRuntime(resolved.command)) {
    return {
      source: resolved.source,
      resolvedPath: resolved.command,
      command: resolved.command,
      args: [],
      providerExitOwnership: 'direct',
    };
  }

  const runtimeCommand = await resolveAgentCliJavaScriptRuntimeCommandAsync(resolved.command, processEnv, {
    cwd,
    isBunRuntime: isBun(),
    currentExecPath: process.execPath,
  });
  if (!runtimeCommand) return null;

  const launchCommand =
    platform === 'win32' && isWindowsShellShimPath(runtimeCommand)
      ? ((await import('@happier-dev/cli-common/agents/managedJavaScriptRuntime')).resolveDirectJavaScriptRuntimeCommand({
          isBunRuntime: isBun(),
          processEnv,
          cwd,
          currentExecPath: process.execPath,
        }) ?? runtimeCommand)
      : runtimeCommand;

  return {
    source: resolved.source,
    resolvedPath: resolved.command,
    command: launchCommand,
    args: [resolved.command],
    providerExitOwnership: 'direct',
  };
}
