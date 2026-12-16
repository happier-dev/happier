import { configuration } from '@/configuration';
import { adoptedHerdrCoreSessionName } from '@/integrations/herdrCore/adapter';
import { createHerdrCoreClient } from '@/integrations/herdrCore/client';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { logger } from '@/ui/logger';

import { readProcessAncestry, readProcessGroup } from './processAncestry';
import type { TerminalRuntimeFlags } from './terminalRuntimeFlags';

/**
 * Adopt the herdr-core (`hc`) terminal a terminal-started session runs in, as Herdr panes are adopted.
 * herdr-core puts `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET` in every terminal's environment, and
 * programs it did not start (tmux panes, nested sessions) can inherit them. So the terminal is adopted
 * only when the core still runs it and its program is an ancestor of this process; an unusable core
 * leaves the usual host in place with a warning.
 */
export async function resolveInheritedHerdrCoreRuntime(params: Readonly<{
  terminalRuntime: TerminalRuntimeFlags | null;
  env: NodeJS.ProcessEnv;
  /** A daemon-started runner is headless; a daemon started inside a terminal still passes on its variables. */
  startedBy?: 'daemon' | 'terminal' | null;
  platform?: NodeJS.Platform;
}>): Promise<TerminalRuntimeFlags | null> {
  if (params.terminalRuntime?.mode || params.startedBy === 'daemon') return params.terminalRuntime;
  const terminalId = params.env.HC_TERMINAL_ID?.trim();
  const socketPath = params.env.HC_TERMINAL_SOCKET?.trim();
  if (!terminalId || !socketPath || (params.platform ?? process.platform) === 'win32') return params.terminalRuntime;

  const client = createHerdrCoreClient({
    socketPath, actionTimeoutMs: configuration.claudeUnifiedTerminalHostActionTimeoutMs,
  });
  let terminal;
  try {
    await client.assertSupportedCore();
    terminal = await client.get(terminalId);
  } catch (error) {
    // A process running in an hc terminal cannot outlive the core that owns it, so an unusable core
    // almost always means variables inherited by another program (a tmux server, for example).
    logger.warn(
      `[herdr-core] HC_TERMINAL_ID names herdr-core terminal ${terminalId}, but its herdr-core could not be used; `
      + 'starting in the usual terminal host instead. If this shell does run in that terminal, check '
      + '`hc server status` and `hc update`.',
      { error: error instanceof Error ? error.message : String(error) },
    );
    return params.terminalRuntime;
  }
  const pid = terminal?.state === 'live' ? terminal.pid : null;
  if (!terminal || pid === null || !(await readProcessAncestry()).descendsFrom(process.pid, pid)) {
    logger.infoFile('[herdr-core] Not adopting the terminal named by HC_TERMINAL_ID; this process does not run in it', {
      terminalId, state: terminal?.state ?? 'missing',
    });
    return params.terminalRuntime;
  }
  const processGroup = await readProcessGroup(process.pid);
  if (processGroup === null) {
    logger.warn(`[herdr-core] Could not read this process's group, so herdr-core terminal ${terminalId} is not used; starting in the usual terminal host instead.`);
    return params.terminalRuntime;
  }
  return {
    ...params.terminalRuntime,
    mode: 'herdr_core',
    requested: 'herdr_core',
    herdrCore: {
      sessionName: adoptedHerdrCoreSessionName({ address: terminal.address, pid, processGroup }),
      socketPath,
      terminalId: terminal.address,
    },
    attachmentId: params.env.HAPPIER_TERMINAL_ATTACHMENT_ID?.trim() || createTerminalAttachmentId(),
  };
}
