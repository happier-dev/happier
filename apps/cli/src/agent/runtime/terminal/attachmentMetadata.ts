import { normalizeHerdrCoreTerminalIdentity } from '@happier-dev/protocol';

import type { Metadata } from '@/api/types';
import type { TerminalHostHandle } from '@/integrations/terminalHost/_types';

/**
 * Herdr panes and herdr-core terminals are the hosts whose current terminal shared CLI dispatch verifies.
 * A terminal-started process borrows that terminal; a daemon-started runner was placed in its own.
 */
export function resolveInheritedTerminalHostLifecycle(metadata: Readonly<{
  terminal?: Metadata['terminal'];
  startedBy?: Metadata['startedBy'];
}>): 'owned' | 'borrowed' | null {
  const terminal = metadata.terminal;
  if (!terminal || (terminal.mode !== 'herdr' && terminal.mode !== 'herdr_core')) return null;
  if (!buildTerminalHostHandleFromAttachmentMetadata(terminal)) return null;
  return metadata.startedBy === 'daemon' ? 'owned' : 'borrowed';
}

export function buildTerminalAttachmentMetadataFromHostHandle(
  handle: TerminalHostHandle,
): NonNullable<Metadata['terminal']> | null {
  if (handle.kind === 'herdr_core') {
    const herdrCore = normalizeHerdrCoreTerminalIdentity(handle);
    return herdrCore ? { mode: 'herdr_core', herdrCore } : null;
  }

  const sessionName = handle.sessionName.trim();
  if (!sessionName) return null;

  if (handle.kind === 'zellij') {
    const paneId = typeof handle.paneId === 'string' ? handle.paneId.trim() : '';
    const socketDirV1 = typeof handle.socketDir === 'string' ? handle.socketDir.trim() : '';
    return {
      mode: 'zellij',
      zellij: {
        sessionName,
        ...(paneId ? { paneId } : {}),
        ...(socketDirV1 ? { socketDirV1 } : {}),
      },
    };
  }

  if (handle.kind === 'herdr') {
    const socketPath = handle.socketPath?.trim();
    const terminalId = handle.terminalId?.trim();
    if (!socketPath || !terminalId) return null;
    const paneId = handle.paneId?.trim();
    return {
      mode: 'herdr',
      herdr: {
        sessionName,
        socketPath,
        terminalId,
        ...(paneId ? { paneId } : {}),
      },
    };
  }

  if (handle.kind === 'agent_manager') {
    const socketPath = handle.socketPath?.trim();
    const terminalId = handle.terminalId?.trim();
    if (!socketPath || !terminalId) return null;
    const paneId = handle.paneId?.trim();
    return {
      mode: 'agent_manager',
      agentManager: {
        sessionName,
        socketPath,
        terminalId,
        ...(paneId ? { paneId } : {}),
      },
    };
  }

  if (handle.kind === 'tmux') {
    const windowName = typeof handle.paneId === 'string' ? handle.paneId.trim() : '';
    const tmpDir = typeof handle.socketDir === 'string' ? handle.socketDir.trim() : '';
    const target = windowName ? `${sessionName}:${windowName}` : sessionName;

    return {
      mode: 'tmux',
      tmux: {
        target,
        ...(tmpDir ? { tmpDir } : {}),
      },
    };
  }

  if (handle.kind === 'windows_console') {
    return {
      mode: 'windows_console',
      requested: 'console',
      windows: {
        host: 'console',
      },
    };
  }

  return null;
}

export function buildTerminalHostHandleFromAttachmentMetadata(
  terminal: NonNullable<Metadata['terminal']>,
): TerminalHostHandle | null {
  if (terminal.mode === 'herdr') {
    const sessionName = terminal.herdr?.sessionName?.trim();
    const socketPath = terminal.herdr?.socketPath?.trim();
    const terminalId = terminal.herdr?.terminalId?.trim();
    if (!sessionName || !socketPath || !terminalId) return null;
    const paneId = terminal.herdr?.paneId?.trim();
    return {
      kind: 'herdr',
      sessionName,
      socketPath,
      terminalId,
      ...(paneId ? { paneId } : {}),
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    };
  }
  if (terminal.mode === 'agent_manager') {
    const sessionName = terminal.agentManager?.sessionName?.trim();
    const socketPath = terminal.agentManager?.socketPath?.trim();
    const terminalId = terminal.agentManager?.terminalId?.trim();
    if (!sessionName || !socketPath || !terminalId) return null;
    const paneId = terminal.agentManager?.paneId?.trim();
    return {
      kind: 'agent_manager',
      sessionName,
      socketPath,
      terminalId,
      ...(paneId ? { paneId } : {}),
      attachMetadata: {
        attachStrategy: 'terminal_host',
        // Happier created the row, so it owns the row's whole tmux session.
        topology: 'exclusive',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    };
  }
  if (terminal.mode === 'herdr_core') {
    const identity = normalizeHerdrCoreTerminalIdentity(terminal.herdrCore);
    if (!identity) return null;
    return {
      kind: 'herdr_core',
      ...identity,
      paneId: identity.terminalId,
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    };
  }
  if (terminal.mode === 'zellij') {
    const sessionName = typeof terminal.zellij?.sessionName === 'string'
      ? terminal.zellij.sessionName.trim()
      : '';
    if (!sessionName) return null;
    const paneId = typeof terminal.zellij?.paneId === 'string' ? terminal.zellij.paneId.trim() : '';
    const socketDir = typeof terminal.zellij?.socketDirV1 === 'string' ? terminal.zellij.socketDirV1.trim() : '';
    return {
      kind: 'zellij',
      sessionName,
      ...(paneId ? { paneId } : {}),
      ...(socketDir ? { socketDir } : {}),
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    };
  }

  if (terminal.mode === 'tmux') {
    const target = typeof terminal.tmux?.target === 'string' ? terminal.tmux.target.trim() : '';
    if (!target) return null;
    const separatorIndex = target.lastIndexOf(':');
    const sessionName = separatorIndex >= 0 ? target.slice(0, separatorIndex).trim() : target;
    const paneId = separatorIndex >= 0 ? target.slice(separatorIndex + 1).trim() : '';
    const socketDir = typeof terminal.tmux?.tmpDir === 'string' ? terminal.tmux.tmpDir.trim() : '';
    if (!sessionName) return null;
    return {
      kind: 'tmux',
      sessionName,
      ...(paneId ? { paneId } : {}),
      ...(socketDir ? { socketDir } : {}),
      attachMetadata: {
        attachStrategy: 'terminal_host',
        topology: 'shared',
        locality: 'same_machine',
        maxClients: null,
        requiresLocalAttachmentInfo: true,
        liveProbe: 'required',
      },
    };
  }

  return null;
}
