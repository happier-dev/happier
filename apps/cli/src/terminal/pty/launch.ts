import type { DaemonTerminalLaunchIntent } from '@happier-dev/protocol';
import { findPluginCliLoginLaunch } from '@happier-dev/protocol/plugins/contributions/agentCliMetadata';
import { isPluginError, PluginError } from '@happier-dev/plugin-sdk/errors';
import { resolveExecutableCommand, resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';
import type { AcpCatalogCommandV1 } from '@happier-dev/protocol/acp/catalog/settingsV1';

import { buildHappyCliSubprocessLaunchSpec } from '@/utils/spawnHappyCLI';
import { readCurrentCatalogHook } from '@/agent/catalog/runtimeEntry';
import { readAgentCatalogSnapshot } from '@/agent/catalog/snapshot';
import { resolveAgentCliLaunchSpecForRuntime } from '@/packagedRuntime/managedTools/agentCliLaunchSpec';
import { resolveMemberRunnableAgentCliLaunch, type MemberAgentCliLaunchContext } from '@/plugins/runtime/exec/system/tools/memberAgentCliLaunch';
import { isHomeSelectionFlag } from '@/cli/commands/shared/argvFlags';
import { resolveTerminalShell } from './shells';
import { readSystemToolAuthentication, systemToolAuthenticationEnvironment, createSystemToolAuthenticationResolver } from '@/capabilities/cliAuth/systemToolAuthentication';

export type TerminalLaunchProcess = Readonly<{
  file: string;
  args: readonly string[];
  env?: Readonly<Record<string, string | undefined>> | undefined;
  unsetEnvKeys?: readonly string[];
  /** Final host-rendered Windows argv; the PTY must not quote it again. */
  windowsVerbatimArguments?: boolean;
  initialInput?: string;
  /** Initial input is a user-supplied shell command, rather than a login prompt response. */
  recordedShellCommand?: true;
  /** What this client prints last when the person leaves the shell and it keeps running. */
  detachNotice?: string;
}>;

export type MemberTerminalLaunchContext = MemberAgentCliLaunchContext & Readonly<{ homeApplicationUrl?: string }>;

export class AgentLoginLaunchError extends Error {
  constructor(readonly code: 'agent_login_unsupported' | 'agent_cli_missing') {
    super(code);
  }
}

export function readDaemonAgentLogin(launch: Extract<DaemonTerminalLaunchIntent, { kind: 'agent_login' }>) {
  const agent = readAgentCatalogSnapshot().agentDefinitionsById.get(launch.agentId);
  const auth = agent?.cliMetadata?.auth;
  const declaration = auth?.support === 'login_terminal' ? findPluginCliLoginLaunch(auth.loginLaunches, launch.launchId) : undefined;
  return { agent, declaration };
}

export async function resolveDaemonTerminalLaunch(
  launchRequest: DaemonTerminalLaunchIntent,
  deps: Readonly<{
    buildLaunchSpec?: typeof buildHappyCliSubprocessLaunchSpec;
    env?: NodeJS.ProcessEnv;
    platform?: NodeJS.Platform;
    /** Admitted native launch material for a separated member. */
    memberLaunch?: MemberTerminalLaunchContext;
    configuredLogin?: AcpCatalogCommandV1;
    cwd?: string;
  }> = {},
): Promise<TerminalLaunchProcess> {
  const buildLaunchSpec = deps.buildLaunchSpec ?? buildHappyCliSubprocessLaunchSpec;
  const resolveHappierCli = (args: string[]): TerminalLaunchProcess => {
    if (deps.memberLaunch) {
      const { managedHappierBinaryPath, homeApplicationUrl } = deps.memberLaunch;
      if (!homeApplicationUrl) throw new PluginError({
        code: 'requester_home_unavailable',
        message: 'The admitted Home has no application address for this terminal launch.',
        retryable: false,
      });
      if (launchRequest.kind === 'happier_cli' && args.some(isHomeSelectionFlag)) {
        throw new PluginError({
          code: 'terminal_invalid_request',
          message: 'This terminal launch selects the admitted Home. Remove Home selection flags from the command.',
          retryable: false,
        });
      }
      return { file: managedHappierBinaryPath, args: ['--server-url', homeApplicationUrl, ...args] };
    }
    const launch = buildLaunchSpec(args);
    return { file: launch.filePath, args: launch.args, env: launch.env };
  };
  switch (launchRequest.kind) {
    case 'shell_command': {
      const command = launchRequest.command;
      return {
        ...resolveTerminalShell(deps.env ?? process.env, deps.platform ?? process.platform),
        // Preserve 0.2's blank/no-op and existing-newline behavior. The shared
        // PTY owner writes this once; there is no legacy launch path.
        ...(command.trim() ? { recordedShellCommand: true, initialInput: command.endsWith('\n') ? command : `${command}\n` } : {}),
      };
    }
    case 'package_script':
      // The terminal RPC validates cwd and resolves this intent to shell input
      // through the local-service run-target owner, before executable launch.
      throw new Error('package_script_requires_terminal_cwd');
    case 'service_shell':
      // The managed service owner lends the exact current Compose launch.
      // Generic shell resolution has no service generation or native custody.
      throw new Error('service_shell_requires_native_admission');
    case 'agent_login': {
      if (launchRequest.definitionId !== undefined) {
        const login = deps.configuredLogin;
        if (!login) throw new AgentLoginLaunchError('agent_login_unsupported');
        // The native runner resolves the command after changing to the admitted OS user.
        if (deps.memberLaunch) return { file: login.command, args: login.args };
        const env = deps.env ?? process.env;
        const command = resolveExecutableCommand(login.command, { env, cwd: deps.cwd });
        if (!command) throw new AgentLoginLaunchError('agent_cli_missing');
        const invocation = resolveWindowsCommandInvocation({ command, args: login.args, env });
        return { file: invocation.command, args: invocation.args, windowsVerbatimArguments: invocation.windowsVerbatimArguments };
      }
      const tool = readSystemToolAuthentication(launchRequest.agentId);
      if (tool) {
        const declaration = tool.authentication.loginLaunches.find(candidate => candidate.kind === (launchRequest.launchId ?? 'primary'));
        if (!declaration) throw new AgentLoginLaunchError('agent_login_unsupported');
        const { environment: env, unsetEnvKeys } = systemToolAuthenticationEnvironment(tool, deps.env ?? process.env, deps.platform);
        try {
          const resolved = await createSystemToolAuthenticationResolver(tool, env, deps.platform).resolve({
            toolId: tool.tool.definition.id, purpose: 'Sign this machine CLI in',
          });
          return { file: resolved.launch.executablePath, args: [...(resolved.launch.args ?? []), ...declaration.args],
            env: { ...env, ...resolved.launch.env }, unsetEnvKeys };
        } catch { throw new AgentLoginLaunchError('agent_cli_missing'); }
      }
      const { agent, declaration } = readDaemonAgentLogin(launchRequest);
      if (!declaration) {
        throw new AgentLoginLaunchError('agent_login_unsupported');
      }
      const initialInput = declaration.initialInput ? { initialInput: declaration.initialInput } : {};
      if (declaration.target === 'agent_acp') {
        return { ...resolveHappierCli(['agents', 'auth', 'login', launchRequest.agentId]), ...initialInput };
      }
      const runtimeSpec = agent?.runtimeSpec;
      const launch = !runtimeSpec ? null : deps.memberLaunch
        ? await resolveMemberRunnableAgentCliLaunch({ agentId: launchRequest.agentId, runtimeSpec,
          processEnv: deps.env ?? process.env, memberLaunch: deps.memberLaunch }).catch((error: unknown) => {
            // Only the member resolver's own "not runnable" answer means the CLI is missing.
            if (isPluginError(error) && error.code === 'agent_cli_not_runnable') return null;
            throw error;
          })
        : resolveAgentCliLaunchSpecForRuntime(runtimeSpec, { processEnv: deps.env, platform: deps.platform });
      if (!launch) throw new AgentLoginLaunchError('agent_cli_missing');
      // A separated member's own installation can't be asked here; their sign-in keeps the declared arguments.
      const loginArgs = deps.memberLaunch ? null : await readCurrentCatalogHook(launchRequest.agentId, async entry =>
        await (await entry.getCliAuthSpec?.())?.resolveLoginArgs?.({ args: declaration.args, processEnv: deps.env ?? process.env, cwd: deps.cwd }))
        // Opening the sign-in matters more than the version's own arguments.
        .catch(() => null);
      return { file: launch.command, args: [...launch.args, ...(loginArgs ?? declaration.args)], ...initialInput };
    }
    case 'session_attach':
      return resolveHappierCli(['attach', launchRequest.sessionId]);
    case 'happier_cli':
      return resolveHappierCli(launchRequest.args);
  }
}
