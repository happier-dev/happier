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
import { profileBringsClaudeEndpoint } from '../auth/claudeProfileEndpoint';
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
import { appendArgvOptions, argvOptionIndices } from '@/cli/commands/shared/argvFlags';
import { countClaudeSessionOptionValues } from './flagArity';
import { readExplicitClaudeResumeSessionIdFromArgs } from '@/backends/claude/utils/claudeResumeArgs';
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

const EXISTING_SESSION_INITIAL_PROMPT_ERROR = '--prompt cannot reopen a Happier session. Open the session first, then send your message.';

export function stripHappyInternalSettingsFlag(
  args: readonly string[],
  opts?: { warn?: (msg: string) => void },
): string[] {
  const warn = opts?.warn ?? console.warn;

  const removed = new Set<number>();
  for (const index of argvOptionIndices(args, countClaudeSessionOptionValues)) {
    if (args[index] !== '--settings') continue;
    const value = args[index + 1];
    removed.add(index);
    if (value !== undefined && value !== '--') removed.add(index + 1);
    warn(presentationWarn('--settings is used internally by Happier for session tracking.'));
    warn(chalk.yellow(`   Your settings file "${removed.has(index + 1) ? value : '<missing>'}" will be ignored.`));
    warn(chalk.yellow(`   To configure Claude, edit ~/.claude/settings.json instead.`));
  }
  return args.filter((_, index) => !removed.has(index));
}

function extractClaudeWrapperFlags(args: readonly string[]): {
  argsWithoutWrapperFlags: string[];
  chromeOverride: boolean | undefined;
  jsRuntime: StartOptions['jsRuntime'];
} {
  const removed = new Set<number>();
  let chromeOverride: boolean | undefined;
  let jsRuntime: StartOptions['jsRuntime'];

  for (const i of argvOptionIndices(args, countClaudeSessionOptionValues)) {
    const arg = args[i];
    if (arg === '--chrome') {
      removed.add(i);
      chromeOverride = true;
      continue;
    }
    if (arg === '--no-chrome') {
      removed.add(i);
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
      removed.add(i);
      removed.add(i + 1);
    }
  }

  return { argsWithoutWrapperFlags: args.filter((_, index) => !removed.has(index)), chromeOverride, jsRuntime };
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
  const { initialPrompt, omittedArgIndices } = context;
  const firstArg = context.args.find((_, index) => !omittedArgIndices?.has(index));
  const explicitClaudeSubcommand = initialPrompt === undefined && firstArg === 'claude';
  const parsed = partitionClaudeSessionArgs(context.args, explicitClaudeSubcommand ? 'claude' : null, {
    explicitPrompt: initialPrompt !== undefined,
    omittedArgIndices,
  });
  const strippedArgs = stripHappyInternalSettingsFlag(parsed.providerArgs);
  const claudeWrapperFlags = extractClaudeWrapperFlags(strippedArgs);

  const options: StartOptions = buildClaudeStartOptionsFromParsedArgs(parsed, claudeWrapperFlags.jsRuntime);
  if (parsed.startingMode) {
    if (parsed.startingMode !== 'local' && parsed.startingMode !== 'remote' && parsed.startingMode !== HAPPY_STARTING_MODE_UNIFIED) {
      console.error(chalk.red(`Invalid --happy-starting-mode: ${parsed.startingMode}. Use "local", "remote", or "unified".`));
      process.exit(1);
    }
    options.startingMode = parsed.startingMode === HAPPY_STARTING_MODE_UNIFIED ? 'local' : parsed.startingMode;
  }
  if (claudeWrapperFlags.argsWithoutWrapperFlags.length > 0) {
    options.claudeArgs = claudeWrapperFlags.argsWithoutWrapperFlags;
  }
  options.initialPrompt = initialPrompt;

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
    options.claudeArgs = appendArgvOptions(options.claudeArgs ?? [], ['--chrome']);
  }

  if (showHelp) {
    const providerHelpArgs = appendArgvOptions(claudeWrapperFlags.argsWithoutWrapperFlags, ['--help']);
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

  if (initialPrompt !== undefined && parsed.existingSessionId) {
    console.error(fail(EXISTING_SESSION_INITIAL_PROMPT_ERROR));
    process.exit(1);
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
    const sessionId = readExplicitClaudeResumeSessionIdFromArgs(options.claudeArgs);
    if (sessionId) {
      const exists = await fetchSessionById({ token: credentials.token, sessionId }).catch(() => null);
      if (exists) {
        if (initialPrompt !== undefined) {
          console.error(fail(EXISTING_SESSION_INITIAL_PROMPT_ERROR));
          process.exit(1);
        }
        await handleResumeCommand([sessionId], { terminalRuntime: context.terminalRuntime, rawArgv: context.rawArgv });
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
    const profile = profileQuery
      ? resolveProfileForAgent({
        agentId: 'claude', query: profileQuery,
        customProfiles: readProfilesFromAccountSettings(effectiveSnapshot.settings).customProfiles,
      })
      : null;
    if (
      startedBy !== 'daemon'
      && !profileBringsClaudeEndpoint({ profile, accountSettings: effectiveSnapshot.settings, processEnv: process.env })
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
    if (profile) {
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
