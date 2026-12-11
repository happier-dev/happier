import chalk from 'chalk';
import { randomUUID } from 'node:crypto';
import { resolveWindowsCommandInvocation } from '@happier-dev/cli-common/process';

import { runClaude, type StartOptions } from '@/backends/claude/runClaude';
import { isClaudeCliJavaScriptFile } from '@/backends/claude/utils/resolveClaudeCliPath';
import { readCredentials, readSettings } from '@/persistence';
import { logger } from '@/ui/logger';
import { authAndSetupMachineIfNeeded, ensureMachineIdForCredentials } from '@/ui/auth';
import { assertBackendEnabledByAccountSettings } from '@/settings/backendEnabled';
import { bootstrapAccountSettingsContext } from '@/settings/accountSettings/bootstrapAccountSettingsContext';
import { resolveSessionStartAccountSettingsContext } from '@/settings/accountSettings/resolveSessionStartAccountSettingsContext';
import { resolveSessionStartAccountSettingsRefreshMode } from '@/settings/accountSettings/resolveSessionStartAccountSettingsRefreshMode';
import { applyProfileToProcessEnv } from '@/settings/profiles/applyProfileToProcessEnv';
import { buildProfileEnvOverlay } from '@/settings/profiles/buildProfileEnvOverlay';
import { readProfilesFromAccountSettings } from '@/settings/profiles/readProfilesFromAccountSettings';
import { resolveProfileForAgent } from '@/settings/profiles/resolveProfileForAgent';
import { resolveProviderOutgoingMessageMetaExtras } from '@/settings/providerSettings';
import { ensureDaemonRunningForSessionCommand, shouldAutoStartDaemonAfterAuth } from '@/daemon/ensureDaemon';
import { isInteractiveTerminal } from '@/terminal/prompts/promptInput';
import { promptSecret } from '@/terminal/prompts/promptSecret';
import { configuration } from '@/configuration';
import { buildRootHelpText } from '@/cli/buildRootHelpText';
import { requireJavaScriptRuntimeExecutable } from '@/runtime/js/requireJavaScriptRuntimeExecutable';
import { requireProviderCliLaunchSpec } from '@/runtime/managedTools/requireProviderCliLaunchSpec';
import { readProviderCliOverride } from '@/runtime/managedTools/providerCliResolution';
import { isBun } from '@/utils/runtime';
import { fetchSessionById } from '@/session/transport/http/sessionsHttp';
import { handleResumeCommand } from '@/cli/commands/resume';
import type { ProviderSessionArgPartitionResult } from '@/cli/providerSessionArgPartition';
import { readRootPromptFlag } from '@/cli/commands/shared/argvFlags';
import { partitionClaudeSessionArgs } from '@/backends/claude/cli/partitionClaudeSessionArgs';
import { HAPPY_STARTING_MODE_UNIFIED } from '@/terminal/tmux/headlessTmuxArgs';
import {
  overlayDirectConnectedServiceEnvironment,
  resolveDirectConnectedServiceEnvironment,
} from '@/cli/connectedServices/resolveDirectConnectedServiceEnvironment';
import { resolveDirectCliConnectedServiceBindings } from '@/cli/connectedServices/resolveDirectCliConnectedServiceBindings';
import { HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY } from '@/agent/runtime/sessionConnectedServicesBindingsEnv';
import { claimSessionRunnerOwnership, withSessionRunnerOwnership } from '@/daemon/sessionRunnerLock';

import type { CommandContext } from '@/cli/commandRegistry';
import { fail, warn as presentationWarn } from '@happier-dev/cli-common/output';

function readResumeFlagValue(args: readonly string[] | null | undefined): { flagIndex: number; valueIndex: number; value: string } | null {
  const list = Array.isArray(args) ? args : [];
  for (let i = 0; i < list.length; i += 1) {
    const flag = list[i];
    if (flag !== '--resume' && flag !== '-r') continue;
    const next = list[i + 1];
    if (typeof next !== 'string') return null;
    if (next.startsWith('-')) return null; // `--resume` without an explicit id
    const trimmed = next.trim();
    if (!trimmed) return null;
    return { flagIndex: i, valueIndex: i + 1, value: trimmed };
  }
  return null;
}

export function stripHappyInternalSettingsFlag(
  args: readonly string[],
  opts?: { warn?: (msg: string) => void },
): string[] {
  const warn = opts?.warn ?? console.warn;

  const stripped: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg !== '--settings') {
      stripped.push(arg);
      continue;
    }

    const settingsValue = args[i + 1];
    i++; // Consume the value (if any), like upstream's behavior.

    const displayedValue = typeof settingsValue === 'string' ? settingsValue : '<missing>';
    warn(presentationWarn('--settings is used internally by Happier for session tracking.'));
    warn(chalk.yellow(`   Your settings file "${displayedValue}" will be ignored.`));
    warn(chalk.yellow(`   To configure Claude, edit ~/.claude/settings.json instead.`));
  }
  return stripped;
}

function extractClaudeWrapperFlags(args: readonly string[]): {
  argsWithoutWrapperFlags: string[];
  chromeOverride: boolean | undefined;
  jsRuntime: StartOptions['jsRuntime'];
} {
  const argsWithoutWrapperFlags: string[] = [];
  let chromeOverride: boolean | undefined;
  let jsRuntime: StartOptions['jsRuntime'];

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (arg === '--chrome') {
      chromeOverride = true;
      continue;
    }
    if (arg === '--no-chrome') {
      chromeOverride = false;
      continue;
    }
    if (arg === '--js-runtime') {
      const runtime = args[i + 1];
      if (typeof runtime !== 'string' || runtime.startsWith('-')) {
        console.error(chalk.red('Missing value for --js-runtime. Expected: node|bun'));
        process.exit(1);
      }
      if (runtime !== 'node' && runtime !== 'bun') {
        console.error(chalk.red(`Invalid --js-runtime value: ${runtime}. Must be 'node' or 'bun'`));
        process.exit(1);
      }
      jsRuntime = runtime;
      i += 1;
      continue;
    }
    argsWithoutWrapperFlags.push(arg);
  }

  return { argsWithoutWrapperFlags, chromeOverride, jsRuntime };
}

/**
 * Build the Claude runner StartOptions from the partitioned Happier session args.
 *
 * Every session-control flag the daemon passes (`buildHappySessionControlArgs`) must be threaded
 * here: dropping one silently downgrades the session start. `--agent-mode plan` was dropped
 * before (incident cmq9hemcs), so plan-created sessions spawned without plan mode.
 */
export function buildClaudeStartOptionsFromParsedArgs(
  parsed: ProviderSessionArgPartitionResult,
  jsRuntime: StartOptions['jsRuntime'],
): StartOptions {
  return {
    ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {}),
    ...(typeof parsed.permissionModeUpdatedAt === 'number' ? { permissionModeUpdatedAt: parsed.permissionModeUpdatedAt } : {}),
    ...(parsed.agentModeId ? { agentModeId: parsed.agentModeId } : {}),
    ...(typeof parsed.agentModeUpdatedAt === 'number' ? { agentModeUpdatedAt: parsed.agentModeUpdatedAt } : {}),
    ...(parsed.modelId ? { modelId: parsed.modelId } : {}),
    ...(typeof parsed.modelUpdatedAt === 'number' ? { modelUpdatedAt: parsed.modelUpdatedAt } : {}),
    ...(parsed.startedBy ? { startedBy: parsed.startedBy } : {}),
    ...(parsed.existingSessionId ? { existingSessionId: parsed.existingSessionId } : {}),
    ...(jsRuntime ? { jsRuntime } : {}),
  };
}

function shouldPromoteTmuxRemoteStartToUnifiedLocal(params: Readonly<{
  terminalRuntime: CommandContext['terminalRuntime'];
  startedBy: StartOptions['startedBy'];
  startingMode: StartOptions['startingMode'];
  claudeRemoteMetaDefaults: Record<string, unknown> | null | undefined;
}>): boolean {
  return params.terminalRuntime?.mode === 'tmux'
    && (params.startedBy ?? 'terminal') === 'terminal'
    && params.startingMode === 'remote'
    && params.claudeRemoteMetaDefaults?.claudeUnifiedTerminalEnabled === true;
}

export async function handleClaudeCliCommand(context: CommandContext): Promise<void> {
  let args = [...context.args];

  // Support `happier claude ...` while keeping `happier ...` as the default Claude flow.
  const explicitClaudeSubcommand = args.length > 0 && args[0] === 'claude';
  if (explicitClaudeSubcommand) {
    args.shift();
  }

  // A root `--prompt` belongs to Happier and is the session's first prompt. After an explicit
  // `claude` subcommand the same spelling stays vendor passthrough.
  let initialPrompt: string | null = null;
  if (!explicitClaudeSubcommand) {
    const promptFlag = readRootPromptFlag(args);
    if (!promptFlag.ok) {
      console.error(chalk.red(promptFlag.error));
      process.exit(1);
    }
    if (promptFlag.applied) {
      initialPrompt = promptFlag.text;
      args = promptFlag.args;
    }
  }

  const strippedArgs = stripHappyInternalSettingsFlag(args);

  const claudeWrapperFlags = extractClaudeWrapperFlags(strippedArgs);
  const parsed = partitionClaudeSessionArgs(claudeWrapperFlags.argsWithoutWrapperFlags);

  const options: StartOptions = buildClaudeStartOptionsFromParsedArgs(parsed, claudeWrapperFlags.jsRuntime);
  if (parsed.startingMode) {
    if (parsed.startingMode !== 'local' && parsed.startingMode !== 'remote' && parsed.startingMode !== HAPPY_STARTING_MODE_UNIFIED) {
      console.error(chalk.red(`Invalid --happy-starting-mode: ${parsed.startingMode}. Use "local", "remote", or "unified".`));
      process.exit(1);
    }
    options.startingMode = parsed.startingMode === HAPPY_STARTING_MODE_UNIFIED ? 'local' : parsed.startingMode;
  }
  if (parsed.providerArgs.length > 0) {
    options.claudeArgs = [...parsed.providerArgs];
  }
  // The prompt leads: every launcher reads it as the positional prompt, and no flag with an
  // optional value (`--resume`) may take it. The help and version paths below use only
  // `parsed.providerArgs`, so they never print or probe with the prompt attached.
  if (initialPrompt !== null) {
    options.claudeArgs = [initialPrompt, ...(options.claudeArgs ?? [])];
  }

  const showHelp = parsed.helpRequested;
  const showVersion = parsed.versionRequested;
  const refreshSettings = parsed.refreshSettings;
  const profileQuery = parsed.profileQuery ?? null;
  const chromeOverride = claudeWrapperFlags.chromeOverride;

  if (typeof options.modelId === 'string' && options.modelId.trim()) {
    options.model = options.modelId.trim();
  }

  // Resolve Chrome mode: explicit flag > settings > false
  const settings = await readSettings();
  const chromeEnabled = chromeOverride ?? settings.chromeMode ?? false;
  if (chromeEnabled && !(options.claudeArgs || []).includes('--chrome')) {
    options.claudeArgs = [...(options.claudeArgs || []), '--chrome'];
  }

  if (showHelp) {
    const providerHelpArgs = [...parsed.providerArgs, '--help'];
    const providerHelpCommand = `claude ${providerHelpArgs.join(' ')}`;
    console.log(`${buildRootHelpText()}
${chalk.bold('Happier supports ALL Claude options!')}
  Use any claude flag with happier as you would with claude. Our favorite:

  happier --resume

${chalk.gray('─'.repeat(60))}
${chalk.bold.cyan(`Claude Code Options (from \`${providerHelpCommand}\`):`)}
`);

    // Run claude --help and display its output
    try {
      const { execFileSync } = await import('node:child_process');
      const helpInvocation = await resolveClaudeCliInfoInvocation(providerHelpArgs);
      const claudeHelp = execFileSync(
        helpInvocation.command,
        helpInvocation.args,
        {
          encoding: 'utf8',
          windowsHide: true,
          ...(helpInvocation.env ? { env: helpInvocation.env } : {}),
          ...(helpInvocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
          ...(configuration.vendorCliHelpTimeoutMs > 0 ? { timeout: configuration.vendorCliHelpTimeoutMs } : {}),
        },
      );
      console.log(claudeHelp);
    } catch (error) {
      if (error instanceof ReferenceError) {
        console.log(chalk.yellow(error.message));
        if (readProviderCliOverride('claude')) {
          process.exit(1);
        }
      } else {
        console.log(chalk.yellow('Could not retrieve claude help. Make sure claude is installed.'));
      }
    }

    process.exit(0);
  }

  if (showVersion) {
    try {
      const { execFileSync } = await import('node:child_process');
      const versionInvocation = await resolveClaudeCliInfoInvocation([parsed.versionFlag ?? '--version']);
      const claudeVersion = execFileSync(
        versionInvocation.command,
        versionInvocation.args,
        {
          encoding: 'utf8',
          windowsHide: true,
          ...(versionInvocation.env ? { env: versionInvocation.env } : {}),
          ...(versionInvocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
          ...(configuration.vendorCliHelpTimeoutMs > 0 ? { timeout: configuration.vendorCliHelpTimeoutMs } : {}),
        },
      );
      console.log(claudeVersion.trimEnd());
    } catch (error) {
      if (error instanceof ReferenceError) {
        console.log(chalk.yellow(error.message));
        if (readProviderCliOverride('claude')) {
          process.exit(1);
        }
      } else {
        console.log(chalk.yellow('Could not retrieve claude version. Make sure claude is installed.'));
      }
    }
    return;
  }

  const startedBy = options.startedBy ?? 'terminal';
  const startingMode = options.startingMode ?? 'local';
  const isDaemonStartedRemoteSession = startedBy === 'daemon' && startingMode === 'remote';
  const shouldPreferFastBootstrap = (startedBy === 'terminal' && startingMode === 'local') || isDaemonStartedRemoteSession;
  const accountSettingsBootstrapMode = shouldPreferFastBootstrap ? 'fast' : 'blocking';
  const shouldForceAccountSettingsRefresh = refreshSettings || isDaemonStartedRemoteSession;

  let credentials = context.sessionStart?.credentials ?? await readCredentials();
  if (!credentials) {
    const auth = await authAndSetupMachineIfNeeded();
    credentials = auth.credentials;
  } else {
    if (!context.sessionStart) await ensureMachineIdForCredentials(credentials);
    if (shouldAutoStartDaemonAfterAuth({ env: process.env, isDaemonProcess: configuration.isDaemonProcess, startedBy })) {
      void ensureDaemonRunningForSessionCommand().catch((error) => {
        logger.debug('[claude] Failed to auto-start daemon (non-fatal)', error);
      });
    }
  }

  if (!explicitClaudeSubcommand) {
    const resume = readResumeFlagValue(options.claudeArgs);
    if (resume && initialPrompt !== null) {
      console.error(chalk.red(
        `--prompt cannot be used with --resume <session id>: resuming "${resume.value}" reopens that session and takes no first prompt. `
        + 'Remove --prompt, or send the message once the session is open.',
      ));
      process.exit(1);
    }
    if (resume) {
      const exists = await fetchSessionById({ token: credentials.token, sessionId: resume.value }).catch(() => null);
      if (exists) {
        await handleResumeCommand([resume.value], { terminalRuntime: context.terminalRuntime, rawArgv: context.rawArgv });
        return;
      }
    }
  }

  let directConnectedServiceEnvironment: Awaited<
    ReturnType<typeof resolveDirectConnectedServiceEnvironment>
  > = null;
  let restoreDirectConnectedServiceEnvironment: (() => void) | null = null;
  let runCompleted = false;
  try {
    const snapshot = context.sessionStart?.accountSettingsContext ?? await bootstrapAccountSettingsContext({
      agentId: 'claude',
      credentials,
      mode: accountSettingsBootstrapMode,
      refresh: resolveSessionStartAccountSettingsRefreshMode({
        mode: accountSettingsBootstrapMode,
        refreshRequested: shouldForceAccountSettingsRefresh,
        minSettingsVersion: null,
      }),
    });
    const effectiveSnapshot = await resolveSessionStartAccountSettingsContext({
      startedBy,
      snapshot,
      refreshRequested: refreshSettings,
    });
    assertBackendEnabledByAccountSettings({ agentId: 'claude', settings: effectiveSnapshot.settings });
    options.claudeRemoteMetaDefaults = resolveProviderOutgoingMessageMetaExtras({
      agentId: 'claude',
      settings: effectiveSnapshot.settings,
      session: null,
    });
    options.accountSettings = effectiveSnapshot.settings;
    if (shouldPromoteTmuxRemoteStartToUnifiedLocal({
      terminalRuntime: context.terminalRuntime,
      startedBy: options.startedBy,
      startingMode: options.startingMode,
      claudeRemoteMetaDefaults: options.claudeRemoteMetaDefaults,
    })) {
      options.startingMode = 'local';
    }
    // Refuse before any provider process or connected service is started: the remote
    // (agent-SDK) launcher only waits for messages and would drop the first prompt silently.
    if (initialPrompt !== null && options.startingMode === 'remote'
      && options.claudeRemoteMetaDefaults?.claudeUnifiedTerminalEnabled !== true
    ) {
      console.error(chalk.red(
        '--prompt cannot be used in remote starting mode: a remote session does not deliver a first prompt. '
        + 'Remove --prompt, or enable the Claude unified terminal in your account settings.',
      ));
      process.exit(1);
    }
    if (
      startedBy !== 'daemon'
      && !process.env[HAPPIER_SESSION_CONNECTED_SERVICES_BINDINGS_ENV_KEY]
    ) {
      const connectedServices = await resolveDirectCliConnectedServiceBindings({
        agentId: 'claude',
        credentials,
        accountSettings: effectiveSnapshot.settings,
        authRaw: parsed.connectedServicesAuthRaw,
        authJsonRaw: parsed.connectedServicesAuthJsonRaw,
      });
      if (connectedServices) {
        directConnectedServiceEnvironment = await resolveDirectConnectedServiceEnvironment({
          agentId: 'claude',
          credentials,
          accountSettings: effectiveSnapshot.settings,
          directory: process.cwd(),
          sessionId: options.existingSessionId || `direct-${randomUUID()}`,
          connectedServices,
        });
        if (directConnectedServiceEnvironment) {
          restoreDirectConnectedServiceEnvironment = overlayDirectConnectedServiceEnvironment(
            directConnectedServiceEnvironment.env,
          );
        }
      }
    }
    if (profileQuery) {
      const { customProfiles } = readProfilesFromAccountSettings(effectiveSnapshot.settings);
      const profile = resolveProfileForAgent({ agentId: 'claude', query: profileQuery, customProfiles });
      const promptSecretFn = startedBy !== 'daemon' && isInteractiveTerminal()
        ? promptSecret
        : null;
      const overlay = await buildProfileEnvOverlay({
        agentId: 'claude',
        profile,
        accountSettings: effectiveSnapshot.settings,
        credentials,
        processEnv: process.env,
        promptSecretFn,
        startedBy,
      });
      applyProfileToProcessEnv({ profileId: overlay.profileId, envOverlayExpanded: overlay.envOverlayExpanded });

      if (typeof options.permissionMode !== 'string' && overlay.permissionModeSeed) {
        options.permissionMode = overlay.permissionModeSeed;
        options.permissionModeUpdatedAt = options.permissionModeUpdatedAt ?? Date.now();
      }
    }
    options.terminalRuntime = context.terminalRuntime;
    await withSessionRunnerOwnership(async () => {
      if (options.existingSessionId) await claimSessionRunnerOwnership(options.existingSessionId);
      await runClaude(credentials, options);
    });
    runCompleted = true;
  } catch (error) {
    logger.fatal(error);
    console.error(fail(error instanceof Error ? error.message : 'Unknown error'));
    if (process.env.DEBUG) {
      console.error(error);
    }
    process.exit(1);
  } finally {
    restoreDirectConnectedServiceEnvironment?.();
    if (runCompleted) directConnectedServiceEnvironment?.cleanupOnExit?.();
    else directConnectedServiceEnvironment?.cleanupOnFailure?.();
  }
}

async function resolveClaudeCliInfoInvocation(providerArgs: readonly string[]): Promise<{
  command: string;
  args: string[];
  env?: NodeJS.ProcessEnv;
  windowsVerbatimArguments?: boolean;
}> {
  const launch = requireProviderCliLaunchSpec('claude');
  if (isClaudeCliJavaScriptFile(launch.resolvedPath)) {
    const runtimeExecutable = await requireJavaScriptRuntimeExecutable({
      isBunRuntime: isBun(),
      targetLabel: 'Claude Code help',
    });
    const invocation = resolveWindowsCommandInvocation({
      command: runtimeExecutable,
      args: [launch.resolvedPath, ...providerArgs],
      env: process.env,
    });
    return {
      command: invocation.command,
      args: [...invocation.args],
      env: process.env,
      ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
    };
  }

  const invocation = resolveWindowsCommandInvocation({
    command: launch.command,
    args: [...launch.args, ...providerArgs],
    env: process.env,
  });
  return {
    command: invocation.command,
    args: [...invocation.args],
    ...(invocation.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}),
  };
}
