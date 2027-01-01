import { agentCliPathRequiresJavaScriptRuntime, resolveAgentCliCommandForRuntime, resolveManagedToolsRoot, type AgentCliCommandResolution, type AgentCliRuntimeDescriptor } from '@happier-dev/cli-common/agents';
import { managedJavaScriptRuntimeBinPath, resolveDirectJavaScriptRuntimeCommand } from '@happier-dev/cli-common/agents/managedJavaScriptRuntime';
import { FIRST_PARTY_INSTALL_HOME_ENV_KEY, MANAGED_TOOLS_ROOT_ENV_KEY } from '@happier-dev/cli-common/firstPartyRuntime/installLayoutContract';

import { resolveExecutableCommand } from '@happier-dev/cli-common/process';

import type { AcpLaunchDefinition } from '@/agent/acp/catalog/configured/resolveAcpLaunch';
import { buildMemberAgentExecutionPath } from './memberAgentExecutionPath';

import { buildAgentCliLaunchSpecFromResolution, type AgentCliLaunchSpec } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';

/** Only explicitly published code roots are shareable; daemon state is private. */
export function readMemberAgentSharedManagedToolsRoot(environment: NodeJS.ProcessEnv): string | undefined {
  if (!environment[MANAGED_TOOLS_ROOT_ENV_KEY]?.trim() && !environment[FIRST_PARTY_INSTALL_HOME_ENV_KEY]?.trim()) return undefined;
  return resolveManagedToolsRoot({
    [MANAGED_TOOLS_ROOT_ENV_KEY]: environment[MANAGED_TOOLS_ROOT_ENV_KEY],
    [FIRST_PARTY_INSTALL_HOME_ENV_KEY]: environment[FIRST_PARTY_INSTALL_HOME_ENV_KEY],
    HOME: environment.HOME,
    USERPROFILE: environment.USERPROFILE,
  });
}

/** Resolution and version probes share the same managed JavaScript selection. */
export function buildMemberAgentCliResolutionEnvironment(environment: NodeJS.ProcessEnv,
  sharedManagedToolsRoot?: string): NodeJS.ProcessEnv {
  const localEnvironment = { ...environment, PATH: '',
    HAPPIER_JS_RUNTIME_PATH: managedJavaScriptRuntimeBinPath(environment),
    HAPPIER_MANAGED_NODE_BIN: undefined, HAPPIER_NODE_PATH: undefined };
  const localRuntime = resolveDirectJavaScriptRuntimeCommand({ processEnv: localEnvironment, isBunRuntime: false });
  const sharedEnvironment = sharedManagedToolsRoot ? { ...localEnvironment,
    HAPPIER_MANAGED_TOOLS_ROOT: sharedManagedToolsRoot } : undefined;
  const sharedRuntime = !localRuntime && sharedEnvironment
    ? resolveDirectJavaScriptRuntimeCommand({ processEnv: { ...sharedEnvironment,
      HAPPIER_JS_RUNTIME_PATH: managedJavaScriptRuntimeBinPath(sharedEnvironment) }, isBunRuntime: false }) : null;
  // PATH exclusion belongs to member executable admission (sourcePolicy=member)
  // and JavaScript-runtime selection above. Executing a selected vendor launcher
  // still needs native tools, e.g. Muse's /usr/bin/env bash shebang.
  return { ...localEnvironment, PATH: buildMemberAgentExecutionPath(environment),
    HAPPIER_JS_RUNTIME_PATH: localRuntime ?? sharedRuntime ?? localEnvironment.HAPPIER_JS_RUNTIME_PATH };
}

/** Runs inside the existing native member child, so access checks use its UID. */
export function resolveMemberAgentInstallCli(input: Readonly<{
  runtimeSpec: AgentCliRuntimeDescriptor;
  sharedManagedToolsRoot?: string;
}>, environment: NodeJS.ProcessEnv): AgentCliLaunchSpec | null {
  const processEnv = buildMemberAgentCliResolutionEnvironment(environment, input.sharedManagedToolsRoot);
  const resolved = resolveAgentCliCommandForRuntime(input.runtimeSpec, { processEnv, sourcePolicy: 'member',
    memberSharedManagedToolsRoot: input.sharedManagedToolsRoot });
  return resolved ? buildMemberCliLaunchSpec(resolved, processEnv) : null;
}

function buildMemberCliLaunchSpec(resolved: AgentCliCommandResolution,
  processEnv: NodeJS.ProcessEnv, cwd?: string): AgentCliLaunchSpec | null {
  const launch = buildAgentCliLaunchSpecFromResolution(resolved, { processEnv, cwd });
  if (launch && agentCliPathRequiresJavaScriptRuntime(resolved.command)
    && launch.command !== processEnv.HAPPIER_JS_RUNTIME_PATH) return null;
  return launch;
}

/** Resolve exactly the admitted definition in the native member process, without an Account lookup or install. */
export async function resolveMemberConfiguredAcpExecutable(input: Readonly<{
  accountId?: string;
  definition: AcpLaunchDefinition;
  cwd: string;
  sharedManagedToolsRoot?: string;
}>, environment: NodeJS.ProcessEnv) {
  const processEnv = buildMemberAgentCliResolutionEnvironment(environment, input.sharedManagedToolsRoot);
  const { accountId, definition, cwd } = input;
  const { resolveAcpLaunch } = await import('@/agent/acp/catalog/configured/resolveAcpLaunch');
  const resolved = await resolveAcpLaunch({ accountId, definition, cwd,
    platform: process.platform, arch: process.arch, env: processEnv });
  if (resolved.kind !== 'ready') return { launch: null };
  const command = resolveExecutableCommand(resolved.command, { cwd, env: processEnv });
  if (!command) return { launch: null, commandMissing: true as const };
  const launch = buildMemberCliLaunchSpec({ command, source: definition.launch.kind === 'command' ? 'system' : 'managed' },
    processEnv, cwd);
  if (!launch) return { launch: null };
  return { launch: { spec: { ...launch, args: [...launch.args, ...resolved.args] },
    env: resolved.env, ...(resolved.runtimeEnv ? { runtimeEnv: resolved.runtimeEnv } : {}) } };
}
