import chalk from 'chalk';

import { buildHappyCliSubprocessLaunchSpec } from '@/utils/spawnHappyCLI';
import {
  buildCliApiTokenContinuationEnvironment,
  stripCliApiTokenEnvironment,
} from '@/auth/cliApiToken';
import { isTmuxAvailable, selectPreferredTmuxSessionName, TmuxUtilities } from '@/integrations/tmux';
import { resolveHeadlessTmuxAgentLaunchConfig } from './resolveHeadlessTmuxAgentLaunchConfig';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { SESSION_MCP_CONTEXT_FILE_ENV } from '@/mcp/runtime/sessionMcpLocalContext';
import { fail } from '@happier-dev/cli-common/output';
import { sessionProcessEnvironment, sessionWorkingDirectory } from '@/agent/runtime/lifecycle/hostedSessionScope';
import { withTerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';

function buildWindowEnv(environment: NodeJS.ProcessEnv): Record<string, string> {
  // The window isn't in the Agent's process tree, so the Agent's Session wouldn't answer it.
  const excludedKeys = new Set(['TMUX', 'TMUX_PANE', SESSION_MCP_CONTEXT_FILE_ENV]);
  return stripCliApiTokenEnvironment(Object.fromEntries(
    Object.entries(environment).filter(
      ([key, value]) => typeof value === 'string' && !excludedKeys.has(key),
    ),
  ) as Record<string, string>);
}

async function resolveTmuxSessionName(params: {
  requestedSessionName: string;
}): Promise<string> {
  if (params.requestedSessionName !== '') return params.requestedSessionName;

  const tmux = new TmuxUtilities();
  const listResult = await tmux.executeTmuxCommand([
    'list-sessions',
    '-F',
    '#{session_name}\t#{session_attached}\t#{session_last_attached}',
  ]);

  return selectPreferredTmuxSessionName(listResult?.stdout ?? '') ?? TmuxUtilities.DEFAULT_SESSION_NAME;
}

export async function startHappyHeadlessInTmux(
  argv: string[],
  options: Readonly<{ output?: 'human' | 'silent'; pluginCommandPath?: readonly string[]; rootPrompt?: boolean }> = {},
): Promise<void> {
  // Asked here: the window's own process has left the Agent's process tree, so the Session wouldn't answer it.
  await (await import('@/session/actions/agentShellAction')).assertAgentShellMayOpenAgent();
  const environment = sessionProcessEnvironment();
  // Resolve custody before any tmux/session preparation. Compound credentials
  // are invocation-local and must never be reduced to a bearer for a child.
  const apiTokenContinuationEnvironment = buildCliApiTokenContinuationEnvironment();
  const { label, childArgs } = options.pluginCommandPath
    ? { label: options.pluginCommandPath.join('-'), childArgs: argv }
    : await resolveHeadlessTmuxAgentLaunchConfig(argv, options.rootPrompt).then(({ agent, childArgs }) => ({ label: agent, childArgs }));

  if (!(await isTmuxAvailable())) {
    if (options.output === 'silent') {
      throw new Error('tmux is not available on this machine.');
    }
    console.error(fail('tmux is not available on this machine.'));
    process.exit(1);
  }

  const insideTmux = Boolean(environment.TMUX);
  const requestedSessionName = insideTmux ? '' : TmuxUtilities.DEFAULT_SESSION_NAME;
  const resolvedSessionName = await resolveTmuxSessionName({ requestedSessionName });

  // The target is embedded before tmux can report a native window ID. A dot would select a pane.
  const windowName = `happy-${Date.now()}-${label.replace(/[^a-zA-Z0-9_-]/g, '-')}`;
  const tmuxTarget = `${resolvedSessionName}:${windowName}`;
  const attachmentId = createTerminalAttachmentId();

  const terminalRuntimeArgs = [
    '--happy-terminal-mode',
    'tmux',
    '--happy-terminal-requested',
    'tmux',
    '--happy-tmux-target',
    tmuxTarget,
    '--happy-terminal-attachment-id',
    attachmentId,
  ];

  const launchSpec = buildHappyCliSubprocessLaunchSpec(withTerminalRuntimeFlags(childArgs, terminalRuntimeArgs));
  const commandTokens = [launchSpec.filePath, ...launchSpec.args];

  const tmux = new TmuxUtilities(resolvedSessionName);
  const result = await tmux.spawnInTmux(
    commandTokens,
    {
      sessionName: resolvedSessionName,
      windowName,
      cwd: sessionWorkingDirectory(),
    },
    {
      ...stripCliApiTokenEnvironment({
        ...buildWindowEnv(environment),
        ...(launchSpec.env ?? {}),
      }),
      ...apiTokenContinuationEnvironment,
    },
  );

  if (!result.success) {
    if (options.output === 'silent') {
      throw new Error(`Failed to start in tmux: ${result.error ?? 'unknown error'}`);
    }
    console.error(fail(`Failed to start in tmux: ${result.error ?? 'unknown error'}`));
    process.exit(1);
  }

  if (options.output === 'silent') return;
  console.log(chalk.green('✓ Started Happier in tmux'));
  console.log(`  Target: ${tmuxTarget}`);
  if (insideTmux) {
    console.log(`  Attach: tmux select-window -t ${tmuxTarget}`);
  } else {
    console.log(`  Attach: tmux attach -t ${resolvedSessionName}`);
    console.log(`          tmux select-window -t ${tmuxTarget}`);
  }
}
