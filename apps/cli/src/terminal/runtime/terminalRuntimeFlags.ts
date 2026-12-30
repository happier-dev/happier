import { readCliInvocationOptionArgs } from '@/cli/invocationOptionArgs';

import { isTerminalMode, type TerminalMode } from './terminalConfig';

export type TerminalRuntimeFlags = {
  mode?: TerminalMode;
  requested?: TerminalMode | 'console';
  fallbackReason?: string;
  tmuxTarget?: string;
  tmuxTmpDir?: string;
  herdrSessionName?: string;
  herdrSocketPath?: string;
  herdrTerminalId?: string;
  herdrPaneId?: string;
  zellijSessionName?: string;
  zellijPaneId?: string;
  zellijSocketDir?: string;
  /** The person's own pane: found from the shell, not launched by Happier. */
  inheritedPane?: true;
  attachmentId?: string;
  windowId?: string;
  title?: string;
};

function parseTerminalMode(value: string | undefined): TerminalMode | undefined {
  return isTerminalMode(value) ? value : undefined;
}

function parseTerminalRequestedMode(value: string | undefined): TerminalMode | 'console' | undefined {
  if (value === 'console') return value;
  return parseTerminalMode(value);
}

function consumeFlagValue(argv: string[], index: number): { value: string | undefined; nextIndex: number } {
  const next = argv[index + 1];
  if (typeof next === 'string' && !next.startsWith('-')) {
    return { value: next, nextIndex: index + 1 };
  }
  return { value: undefined, nextIndex: index };
}

/** Keep runner controls outside the provider's literal argument tail. */
export function withTerminalRuntimeFlags(argv: readonly string[], runtimeArgs: readonly string[]): string[] {
  const boundary = argv.indexOf('--');
  return boundary < 0
    ? [...argv, ...runtimeArgs]
    : [...argv.slice(0, boundary), ...runtimeArgs, ...argv.slice(boundary)];
}

export function parseAndStripTerminalRuntimeFlags(argv: string[]): {
  terminal: TerminalRuntimeFlags | null;
  argv: string[];
} {
  const terminal: TerminalRuntimeFlags = {};
  const remaining: string[] = [];
  const options = readCliInvocationOptionArgs(argv);

  for (let i = 0; i < argv.length; i++) {
    const arg = options[i] ?? argv[i];

    if (arg === '--') {
      remaining.push(...argv.slice(i));
      break;
    }

    if (arg === '--happy-terminal-mode') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      terminal.mode = parseTerminalMode(consumed.value);
      continue;
    }
    if (arg === '--happy-terminal-requested') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      terminal.requested = parseTerminalRequestedMode(consumed.value);
      continue;
    }
    if (arg === '--happy-terminal-fallback-reason') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.fallbackReason = value;
      }
      continue;
    }
    if (arg === '--happy-tmux-target') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.tmuxTarget = value;
      }
      continue;
    }
    if (arg === '--happy-tmux-tmpdir') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.tmuxTmpDir = value;
      }
      continue;
    }
    if (arg === '--happy-herdr-session-name') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.herdrSessionName = value.trim();
      }
      continue;
    }
    if (arg === '--happy-herdr-socket-path') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      if (typeof consumed.value === 'string' && consumed.value.trim().length > 0) terminal.herdrSocketPath = consumed.value;
      continue;
    }
    if (arg === '--happy-terminal-attachment-id') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.attachmentId = value.trim();
      }
      continue;
    }
    if (arg === '--happy-terminal-window-id') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.windowId = value;
      }
      continue;
    }
    if (arg === '--happy-terminal-title') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.title = value;
      }
      continue;
    }
    if (arg === '--happy-terminal-launch-correlation') {
      const consumed = consumeFlagValue(argv, i);
      i = consumed.nextIndex;
      continue;
    }

    remaining.push(argv[i]);
  }

  const hasAny =
    terminal.mode !== undefined ||
    terminal.requested !== undefined ||
    terminal.fallbackReason !== undefined ||
    terminal.tmuxTarget !== undefined ||
    terminal.tmuxTmpDir !== undefined ||
    terminal.herdrSessionName !== undefined ||
    terminal.herdrSocketPath !== undefined ||
    terminal.attachmentId !== undefined ||
    terminal.windowId !== undefined ||
    terminal.title !== undefined;

  return { terminal: hasAny ? terminal : null, argv: remaining };
}
