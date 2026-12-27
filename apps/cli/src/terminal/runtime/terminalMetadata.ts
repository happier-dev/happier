import { normalizeHerdrCoreTerminalIdentity } from '@happier-dev/protocol';

import type { Metadata } from '@/api/types';

import { isSelectableTerminalHost, isTerminalMode } from './terminalConfig';
import type { TerminalRuntimeFlags } from './terminalRuntimeFlags';

export function buildTerminalMetadataFromRuntimeFlags(
  flags: TerminalRuntimeFlags | null,
): Metadata['terminal'] | undefined {
  if (!flags) return undefined;

  const mode = flags.mode;
  if (!isTerminalMode(mode)) return undefined;

  const terminal: NonNullable<Metadata['terminal']> = {
    mode,
  };

  const attachmentId = typeof flags.attachmentId === 'string' ? flags.attachmentId.trim() : '';
  if (attachmentId) {
    terminal.controlServiceabilityV1 = {
      v: 1,
      attachmentId,
      state: 'servable',
      observedAt: Date.now(),
    };
  }

  if (
    flags.requested === 'plain'
    || isSelectableTerminalHost(flags.requested)
    || flags.requested === 'windows_terminal'
    || flags.requested === 'console'
  ) {
    terminal.requested = flags.requested;
  }
  if (typeof flags.fallbackReason === 'string' && flags.fallbackReason.trim().length > 0) {
    terminal.fallbackReason = flags.fallbackReason;
  }
  if (typeof flags.tmuxTarget === 'string' && flags.tmuxTarget.trim().length > 0) {
    terminal.tmux = {
      target: flags.tmuxTarget,
      ...(typeof flags.tmuxTmpDir === 'string' && flags.tmuxTmpDir.trim().length > 0
        ? { tmpDir: flags.tmuxTmpDir }
        : {}),
    };
  }

  if (mode === 'herdr' && flags.herdrSessionName?.trim() && flags.herdrSocketPath?.trim() && flags.herdrTerminalId?.trim()) {
    terminal.herdr = {
      sessionName: flags.herdrSessionName.trim(),
      socketPath: flags.herdrSocketPath.trim(),
      terminalId: flags.herdrTerminalId.trim(),
      ...(flags.herdrPaneId?.trim() ? { paneId: flags.herdrPaneId.trim() } : {}),
    };
  }

  const herdrCore = mode === 'herdr_core' ? normalizeHerdrCoreTerminalIdentity(flags.herdrCore) : null;
  if (herdrCore) terminal.herdrCore = herdrCore;

  if (mode === 'windows_terminal' || mode === 'windows_console') {
    terminal.windows = {
      host: mode === 'windows_terminal' ? 'windows_terminal' : 'console',
      ...(typeof flags.windowId === 'string' && flags.windowId.trim().length > 0
        ? { windowId: flags.windowId }
        : {}),
      ...(typeof flags.title === 'string' && flags.title.trim().length > 0
        ? { title: flags.title }
        : {}),
    };
  }

  return terminal;
}
