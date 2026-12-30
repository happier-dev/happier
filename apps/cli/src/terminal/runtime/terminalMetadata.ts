import type { Metadata } from '@/api/types';
import type { TerminalHostHandle } from '@happier-dev/agents';
import { normalizeHerdrCoreTerminalIdentity, readAgentManagerTerminalIdentity } from '@happier-dev/protocol/sessions/metadata/terminalMetadata';
import type { TerminalHostAttachmentInfo } from '@/terminal/attachment/terminalAttachmentInfo';

import { isHostedTerminalMode, isTerminalMode, terminalModesRealizedByHostKind, type HostedTerminalMode } from './terminalConfig';
import type { TerminalRuntimeFlags } from './terminalRuntimeFlags';

export function resolveTerminalHostRealizedMode(input: Readonly<{
  hostKind: TerminalHostHandle['kind'];
  attachmentId: string;
  terminal: Metadata['terminal'] | undefined;
  launchedTerminal?: Metadata['terminal'];
}>): HostedTerminalMode | null {
  if (input.hostKind !== 'pty') return input.hostKind;
  const realizedModes = terminalModesRealizedByHostKind(input.hostKind);
  // The launch owner can prove the replacement's realized mode before its first Session report.
  const launched = input.launchedTerminal?.controlServiceabilityV1?.attachmentId === input.attachmentId
    ? input.launchedTerminal : undefined;
  for (const terminal of [input.terminal, launched]) {
    const binding = terminal?.controlServiceabilityV1?.attachmentId;
    if (binding !== undefined && binding !== input.attachmentId) continue;
    const mode = terminal?.mode;
    if (isHostedTerminalMode(mode) && realizedModes.includes(mode)) return mode;
  }
  return null;
}

function buildTerminalControlServiceability(
  attachmentId: string | undefined,
): NonNullable<Metadata['terminal']>['controlServiceabilityV1'] | undefined {
  const normalized = attachmentId?.trim();
  return normalized
    ? { v: 1, attachmentId: normalized, state: 'servable', observedAt: Date.now() }
    : undefined;
}

export function buildTerminalHostProbeHandleFromMetadata(
  terminal: NonNullable<Metadata['terminal']>,
): TerminalHostHandle | null {
  if (terminal.mode !== 'tmux') return null;
  const target = typeof terminal.tmux?.target === 'string'
    ? terminal.tmux.target.trim()
    : '';
  const separatorIndex = target.lastIndexOf(':');
  if (separatorIndex <= 0 || separatorIndex >= target.length - 1) return null;
  const sessionName = target.slice(0, separatorIndex).trim();
  const paneId = target.slice(separatorIndex + 1).trim();
  if (!sessionName || !paneId) return null;
  const socketDir = typeof terminal.tmux?.tmpDir === 'string'
    ? terminal.tmux.tmpDir.trim()
    : '';
  return {
    kind: 'tmux',
    sessionName,
    paneId,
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

export function buildActiveTerminalHostHandleFromMetadata(
  terminal: NonNullable<Metadata['terminal']>,
): TerminalHostHandle | null {
  if (terminal.controlServiceabilityV1?.retired === true) return null;
  return buildTerminalHostHandleFromMetadata(terminal);
}

/** Historical placement is a restoration hint, never an active ownership proof. */
export function buildTerminalHostHandleFromMetadata(
  terminal: NonNullable<Metadata['terminal']>,
): TerminalHostHandle | null {
  const attachmentId = terminal.controlServiceabilityV1?.attachmentId?.trim();
  const common = {
    ...(attachmentId ? { attachmentId: attachmentId as NonNullable<TerminalHostHandle['attachmentId']> } : {}),
    attachMetadata: {
      attachStrategy: 'terminal_host' as const,
      topology: 'shared' as const,
      locality: 'same_machine' as const,
      maxClients: null,
      requiresLocalAttachmentInfo: true,
      liveProbe: 'required' as const,
    },
  };
  if (terminal.mode === 'tmux') {
    const handle = buildTerminalHostProbeHandleFromMetadata(terminal);
    return handle ? { ...handle, ...common } : null;
  }
  if (terminal.mode === 'zellij') {
    const sessionName = terminal.zellij?.sessionName?.trim() ?? '';
    const paneId = terminal.zellij?.paneId?.trim() ?? '';
    if (!sessionName || !paneId) return null;
    return {
      kind: 'zellij',
      sessionName,
      paneId,
      ...(terminal.zellij?.socketDirV1?.trim() ? { socketDir: terminal.zellij.socketDirV1.trim() } : {}),
      ...common,
    };
  }
  if (terminal.mode === 'herdr_core') {
    const identity = normalizeHerdrCoreTerminalIdentity(terminal.herdrCore);
    return identity ? { ...common, ...identity, kind: 'herdr_core' } : null;
  }
  if (terminal.mode === 'agent_manager') {
    const identity = readAgentManagerTerminalIdentity(terminal.agentManager);
    return identity ? {
      ...common, ...identity, kind: 'agent_manager',
      attachMetadata: { ...common.attachMetadata, topology: 'exclusive' },
    } : null;
  }
  if (terminal.mode === 'herdr') {
    const sessionName = terminal.herdr?.sessionName?.trim() ?? '';
    const socketPath = terminal.herdr?.socketPath?.trim() ?? '';
    const terminalId = terminal.herdr?.terminalId?.trim() ?? '';
    if (!sessionName || !socketPath || !terminalId) return null;
    return {
      kind: 'herdr',
      sessionName,
      socketPath,
      terminalId,
      ...(terminal.herdr?.paneId?.trim() ? { paneId: terminal.herdr.paneId.trim() } : {}),
      ...common,
    };
  }
  return null;
}

/** What a launch knows about its current terminal beyond the saved Session metadata. */
export type CurrentTerminalMetadata = Readonly<Pick<Metadata, 'terminal' | 'startedBy'> & { inheritedPane?: true }>;

/**
 * A Herdr pane tells by who started the Session. A Zellij or tmux host that Happier made is owned
 * whoever started it, so a person's own Zellij pane has to be named by the launch itself.
 */
export function isInheritedTerminalPane(hostKind: string | undefined, startedBy: unknown): boolean {
  return hostKind === 'herdr' && startedBy !== 'daemon';
}

export function resolveExistingTerminalHostLifecycle(
  metadata: CurrentTerminalMetadata | null | undefined,
  attachmentInfo?: TerminalHostAttachmentInfo | null,
): 'owned' | 'borrowed' | null {
  const handle = metadata?.terminal
    ? buildActiveTerminalHostHandleFromMetadata(metadata.terminal)
    : null;
  if (!handle) return null;
  if (
    attachmentInfo && attachmentInfo.version !== 1
    && attachmentInfo.attachmentId === handle.attachmentId
    && attachmentInfo.handle.kind === handle.kind
  ) {
    return attachmentInfo.version === 3 ? 'borrowed' : 'owned';
  }
  return metadata?.inheritedPane || isInheritedTerminalPane(handle.kind, metadata?.startedBy) ? 'borrowed' : 'owned';
}

export function buildTerminalMetadataFromHostHandle(
  handle: TerminalHostHandle,
): NonNullable<Metadata['terminal']> {
  const controlServiceabilityV1 = buildTerminalControlServiceability(handle.attachmentId);
  const binding = controlServiceabilityV1 ? { controlServiceabilityV1 } : {};
  if (handle.kind === 'tmux') {
    return {
      ...binding,
      mode: 'tmux',
      tmux: {
        target: handle.paneId
          ? `${handle.sessionName}:${handle.paneId}`
          : handle.sessionName,
        ...(handle.socketDir ? { tmpDir: handle.socketDir } : {}),
      },
    };
  }

  // The PTY terminal host: its Agent runs in the Session holder's terminal (POSIX pty or
  // Windows ConPTY) on every OS and is attached by Session id. Sessions written before keep
  // their `windows_console` metadata.
  if (handle.kind === 'pty') {
    return { ...binding, mode: 'pty', pty: { host: 'holder' } };
  }

  if (handle.kind === 'herdr_core') {
    const herdrCore = normalizeHerdrCoreTerminalIdentity(handle);
    if (!herdrCore) throw new Error('Herdr Core terminal identity is incomplete');
    return { ...binding, mode: 'herdr_core', herdrCore };
  }
  if (handle.kind === 'agent_manager') {
    const agentManager = readAgentManagerTerminalIdentity(handle);
    if (!agentManager) throw new Error('Agent Manager terminal identity is incomplete');
    return { ...binding, mode: 'agent_manager', agentManager };
  }
  if (handle.kind === 'herdr') {
    if (!handle.socketPath?.trim() || !handle.terminalId?.trim()) {
      throw new Error('Herdr terminal identity is incomplete');
    }
    return {
      ...binding,
      mode: 'herdr',
      herdr: {
        sessionName: handle.sessionName,
        socketPath: handle.socketPath,
        terminalId: handle.terminalId,
        ...(handle.paneId ? { paneId: handle.paneId } : {}),
      },
    };
  }

  return {
    ...binding,
    mode: 'zellij',
    zellij: {
      sessionName: handle.sessionName,
      ...(handle.paneId ? { paneId: handle.paneId } : {}),
      ...(handle.socketDir ? { socketDirV1: handle.socketDir } : {}),
    },
  };
}

export function buildTerminalMetadataFromRuntimeFlags(
  flags: TerminalRuntimeFlags | null,
): Metadata['terminal'] | undefined {
  if (!flags) return undefined;

  const mode = flags.mode;
  if (!isTerminalMode(mode)) return undefined;

  const terminal: NonNullable<Metadata['terminal']> = {
    mode,
  };

  const controlServiceabilityV1 = buildTerminalControlServiceability(flags.attachmentId);
  if (controlServiceabilityV1) terminal.controlServiceabilityV1 = controlServiceabilityV1;

  if (
    flags.requested === 'plain'
    || flags.requested === 'tmux'
    || flags.requested === 'zellij'
    || flags.requested === 'herdr'
    || flags.requested === 'herdr_core'
    || flags.requested === 'agent_manager'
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

  if (mode === 'herdr') {
    const sessionName = flags.herdrSessionName?.trim();
    const socketPath = flags.herdrSocketPath?.trim();
    const terminalId = flags.herdrTerminalId?.trim();
    if (sessionName && socketPath && terminalId) {
      terminal.herdr = {
        sessionName,
        socketPath,
        terminalId,
        ...(flags.herdrPaneId?.trim() ? { paneId: flags.herdrPaneId.trim() } : {}),
      };
    }
  }

  if (mode === 'zellij' && flags.zellijSessionName?.trim() && flags.zellijPaneId?.trim()) {
    terminal.zellij = {
      sessionName: flags.zellijSessionName.trim(),
      paneId: flags.zellijPaneId.trim(),
      ...(flags.zellijSocketDir?.trim() ? { socketDirV1: flags.zellijSocketDir.trim() } : {}),
    };
  }

  if (mode === 'pty') terminal.pty = { host: 'holder' };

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
