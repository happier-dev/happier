import type { Metadata } from '@/api/types';
import { appendArgvOptions } from '@/cli/commands/shared/argvFlags';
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
  /** The herdr-core terminal this terminal-started process runs in; resolved at dispatch, never passed as a flag. */
  herdrCore?: NonNullable<NonNullable<Metadata['terminal']>['herdrCore']>;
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
  return appendArgvOptions(argv, runtimeArgs);
}

export function parseAndStripTerminalRuntimeFlags(argv: string[]): {
  terminal: TerminalRuntimeFlags | null;
  argv: string[];
} {
  const terminal: TerminalRuntimeFlags = {};
  const remaining: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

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
      const value = consumed.value;
      if (typeof value === 'string' && value.trim().length > 0) {
        terminal.herdrSocketPath = value;
      }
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

    remaining.push(arg);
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
