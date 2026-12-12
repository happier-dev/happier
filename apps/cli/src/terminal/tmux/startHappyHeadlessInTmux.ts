import chalk from 'chalk';

import { buildHappyCliSubprocessLaunchSpec } from '@/utils/spawnHappyCLI';
import { isTmuxAvailable, selectPreferredTmuxSessionName, TmuxUtilities } from '@/integrations/tmux';
import type { AgentCatalogEntry } from '@/backends/catalog';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { fail } from '@happier-dev/cli-common/output';
import { withTerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
function buildWindowEnv(): Record<string, string> {
  const excludedKeys = new Set(['TMUX', 'TMUX_PANE']);
  return Object.fromEntries(
    Object.entries(process.env).filter(
      ([key, value]) => typeof value === 'string' && !excludedKeys.has(key),
    ),
  ) as Record<string, string>;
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

export async function startHappyHeadlessInTmux(argv: string[], entry: AgentCatalogEntry): Promise<void> {
  const transform = entry.getHeadlessTmuxArgvTransform ? await entry.getHeadlessTmuxArgvTransform() : null;
  const childArgs = transform ? transform(argv) : argv;

  if (!(await isTmuxAvailable())) {
    console.error(fail('tmux is not available on this machine.'));
    process.exit(1);
  }

  const insideTmux = Boolean(process.env.TMUX);
  const requestedSessionName = insideTmux ? '' : TmuxUtilities.DEFAULT_SESSION_NAME;
  const resolvedSessionName = await resolveTmuxSessionName({ requestedSessionName });

  const windowName = `happy-${Date.now()}-${entry.cliSubcommand}`;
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
      cwd: process.cwd(),
    },
    { ...buildWindowEnv(), ...(launchSpec.env ?? {}) },
  );

  if (!result.success) {
    console.error(fail(`Failed to start in tmux: ${result.error ?? 'unknown error'}`));
    process.exit(1);
  }

  console.log(chalk.green('✓ Started Happier in tmux'));
  console.log(`  Target: ${tmuxTarget}`);
  if (insideTmux) {
    console.log(`  Attach: tmux select-window -t ${tmuxTarget}`);
  } else {
    console.log(`  Attach: tmux attach -t ${resolvedSessionName}`);
    console.log(`          tmux select-window -t ${tmuxTarget}`);
  }
}
