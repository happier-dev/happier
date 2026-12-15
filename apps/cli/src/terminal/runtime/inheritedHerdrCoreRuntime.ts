import { configuration } from '@/configuration';
import { adoptedHerdrCoreSessionName } from '@/integrations/herdrCore/adapter';
import { createHerdrCoreClient } from '@/integrations/herdrCore/client';
import { createTerminalAttachmentId } from '@/terminal/attachment/terminalAttachmentInfo';
import { logger } from '@/ui/logger';

import { readProcessAncestry } from './processAncestry';
import type { TerminalRuntimeFlags } from './terminalRuntimeFlags';

/**
 * Adopt the herdr-core (`hc`) terminal a terminal-started session runs in, as Herdr panes are adopted.
 * herdr-core puts `HC_TERMINAL_ID` and `HC_TERMINAL_SOCKET` in every terminal's environment, and
 * programs it did not start (tmux panes, nested sessions) can inherit them. So the terminal is adopted
 * only when the core still runs it and its program is an ancestor of this process.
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
    throw new Error(
      `This shell runs in herdr-core terminal ${terminalId}, but its herdr-core could not be used `
      + `(${error instanceof Error ? error.message : String(error)}). Make sure herdr-core is running and current `
      + '(`hc server status`, `hc update`), or start the session from a shell outside herdr-core.',
      { cause: error },
    );
  }
  const pid = terminal?.state === 'live' ? terminal.pid : null;
  if (!terminal || pid === null || !(await readProcessAncestry()).descendsFrom(process.pid, pid)) {
    logger.infoFile('[herdr-core] Not adopting the terminal named by HC_TERMINAL_ID; this process does not run in it', {
      terminalId, state: terminal?.state ?? 'missing',
    });
    return params.terminalRuntime;
  }
  return {
    ...params.terminalRuntime,
    mode: 'herdr_core',
    requested: 'herdr_core',
    herdrCore: { sessionName: adoptedHerdrCoreSessionName({ address: terminal.address, pid }), socketPath, terminalId: terminal.address },
    attachmentId: params.env.HAPPIER_TERMINAL_ATTACHMENT_ID?.trim() || createTerminalAttachmentId(),
  };
}
