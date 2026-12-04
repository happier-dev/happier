import { posix as pathPosix } from 'node:path';

import { resolveMacOSTmuxSocketRoot, type TmuxSocketRuntime } from '@/integrations/tmux/socketRoot';

export const TERMINAL_MODES = ['plain', 'tmux', 'zellij', 'herdr', 'herdr_core', 'agent_manager', 'windows_terminal', 'windows_console'] as const;
export type TerminalMode = (typeof TERMINAL_MODES)[number];

export function isTerminalMode(value: unknown): value is TerminalMode {
  return (TERMINAL_MODES as readonly unknown[]).includes(value);
}

/** Hosts a Session selects for its terminal; the daemon passes the selection on as `--happy-terminal-requested`. */
export const SELECTABLE_TERMINAL_HOSTS = ['tmux', 'zellij', 'herdr', 'herdr_core', 'agent_manager'] as const satisfies readonly TerminalMode[];
export type SelectableTerminalHost = (typeof SELECTABLE_TERMINAL_HOSTS)[number];

export function isSelectableTerminalHost(value: unknown): value is SelectableTerminalHost {
  return (SELECTABLE_TERMINAL_HOSTS as readonly unknown[]).includes(value);
}

export type TerminalTmuxSpawnOptions = {
  /**
   * tmux session to create/select.
   *
   * Note: empty string is allowed for legacy behavior ("current/most recent session"),
   * but should only be used for terminal-initiated flows where "current" is well-defined.
   */
  sessionName?: string;
  /**
   * When true, prefer an isolated tmux server socket (via TMUX_TMPDIR) to avoid
   * interfering with the user's global tmux server.
   */
  isolated?: boolean;
  /**
   * Optional override for TMUX_TMPDIR. When null/undefined and isolated=true, we derive
   * a managed directory for this Happier installation.
   */
  tmpDir?: string | null;
};

export type TerminalSpawnOptions = {
  mode?: TerminalMode;
  tmux?: TerminalTmuxSpawnOptions;
  herdr?: { sessionName?: string };
};

export type ResolvedTerminalRequest =
  | { requested: 'plain' }
  | { requested: 'zellij' }
  | { requested: 'agent_manager' }
  | { requested: 'herdr'; herdr: { sessionName: string } }
  | { requested: 'herdr_core' }
  | {
    requested: 'tmux';
    tmux: {
      sessionName: string;
      isolated: boolean;
      tmpDir: string | null;
      source: 'typed' | 'legacy';
    };
  }
  | { requested: null };

function normalizeOptionalPath(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

export function resolveTerminalRequestFromSpawnOptions(params: {
  happyHomeDir: string;
  terminal?: TerminalSpawnOptions;
  environmentVariables?: Record<string, string>;
  tmuxSocketRuntime?: TmuxSocketRuntime;
}): ResolvedTerminalRequest {
  const terminal = params.terminal;
  if (terminal?.mode === 'plain') {
    return { requested: 'plain' };
  }

  if (terminal?.mode === 'zellij' || terminal?.mode === 'agent_manager') {
    return { requested: terminal.mode };
  }

  if (terminal?.mode === 'herdr_core') {
    return { requested: 'herdr_core' };
  }

  if (terminal?.mode === 'herdr') {
    return { requested: 'herdr', herdr: { sessionName: terminal.herdr?.sessionName?.trim() || 'default' } };
  }

  if (terminal?.mode === 'tmux') {
    const sessionName = terminal.tmux?.sessionName ?? 'happy';
    const isolated = terminal.tmux?.isolated ?? true;
    const tmpDirOverride = normalizeOptionalPath(terminal.tmux?.tmpDir ?? null);
    const tmpDir = isolated
      ? (tmpDirOverride ?? resolveMacOSTmuxSocketRoot(params.happyHomeDir, params.tmuxSocketRuntime) ?? pathPosix.join(params.happyHomeDir, 'tmux'))
      : tmpDirOverride;

    return {
      requested: 'tmux',
      tmux: {
        sessionName,
        isolated,
        tmpDir,
        source: 'typed',
      },
    };
  }

  const env = params.environmentVariables ?? {};
  if (Object.prototype.hasOwnProperty.call(env, 'TMUX_SESSION_NAME')) {
    const sessionName = env.TMUX_SESSION_NAME;
    const tmpDir = normalizeOptionalPath(env.TMUX_TMPDIR ?? null);
    return {
      requested: 'tmux',
      tmux: {
        sessionName,
        isolated: false,
        tmpDir,
        source: 'legacy',
      },
    };
  }

  return { requested: null };
}
