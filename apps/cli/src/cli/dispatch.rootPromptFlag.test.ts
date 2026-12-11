import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { TmuxCommandResult, TmuxSpawnOptions } from '@/integrations/tmux';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import * as providerSettingsModule from '@/settings/providerSettings';
import { extractClaudeTerminalInitialPrompt } from '@/backends/claude/cli/terminalInitialPrompt';
import {
  spyFetchSessionById,
  spyResumeCommand,
  spyRunClaude,
  stubAccountSettings,
  stubClaudeCliSessionBoundaries,
} from '@/testkit/cli/claudeCliSessionBoundaries';

import { commandRegistry } from '@/cli/commandRegistry';
import { dispatchCli } from './dispatch';
import { buildRootHelpText } from './buildRootHelpText';

// The tmux host is the only stub on the --tmux path: the launcher itself stays real.
const tmuxHostCalls = vi.hoisted(() => ({
  spawnInTmux: vi.fn(
    async (_args: string[], _options: TmuxSpawnOptions, _env?: Record<string, string>) => ({ success: true as const }),
  ),
  executeTmuxCommand: vi.fn(
    async (): Promise<TmuxCommandResult> => ({ returncode: 0, stdout: 'picked\t1\t1\n', stderr: '', command: ['tmux'] }),
  ),
}));

vi.mock('@/integrations/tmux', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/integrations/tmux')>();
  class TmuxUtilities {
    static DEFAULT_SESSION_NAME = actual.TmuxUtilities.DEFAULT_SESSION_NAME;
    executeTmuxCommand = tmuxHostCalls.executeTmuxCommand;
    spawnInTmux = tmuxHostCalls.spawnInTmux;
  }
  return { ...actual, isTmuxAvailable: vi.fn(async () => true), TmuxUtilities };
});

const dispatch = (args: string[]) => dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });

function hasConsecutivePair(argv: readonly string[], flag: string, value: string): boolean {
  return argv.some((arg, index) => arg === flag && argv[index + 1] === value);
}

describe('dispatchCli --prompt', () => {
  let consoleErrorSpy: MockInstance;
  let exitSpy: MockInstance;
  let runClaudeSpy: ReturnType<typeof spyRunClaude>;
  let fetchSessionSpy: ReturnType<typeof spyFetchSessionById>;
  let resumeSpy: ReturnType<typeof spyResumeCommand>;
  const stderr = () => consoleErrorSpy.mock.calls.flat().join(' ');
  const claudeArgs = () => {
    const options = runClaudeSpy.mock.calls[0]?.[1];
    return Array.isArray(options?.claudeArgs) ? options.claudeArgs : [];
  };

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code ?? 0})`);
    });
    tmuxHostCalls.spawnInTmux.mockClear();
    stubClaudeCliSessionBoundaries();
    stubAccountSettings({});
    runClaudeSpy = spyRunClaude();
    fetchSessionSpy = spyFetchSessionById();
    resumeSpy = spyResumeCommand();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('delivers the root --prompt value as the initial prompt, ahead of the provider flags', async () => {
    await dispatch(['--prompt', 'fix the bug']);
    expect(claudeArgs()[0]).toBe('fix the bug');

    await dispatch(['--prompt=explain this', '--yolo']);
    const options = runClaudeSpy.mock.calls[1]?.[1];
    const args = Array.isArray(options?.claudeArgs) ? options.claudeArgs : [];
    expect(args[0]).toBe('explain this');
    expect(options?.permissionMode).toBe('yolo');
  });

  it('delivers a prompt that happens to equal a subcommand or session word', async () => {
    await dispatch(['--prompt', 'claude']);
    expect(claudeArgs()).toEqual(['claude']);
    expect(extractClaudeTerminalInitialPrompt(claudeArgs()).prompt).toBe('claude');
  });

  it('keeps the prompt out of the --resume optional value', async () => {
    await dispatch(['--resume', '--prompt', 'fix the tests']);
    expect(claudeArgs()).toEqual(['fix the tests', '--resume']);
    expect(extractClaudeTerminalInitialPrompt(claudeArgs())).toEqual({
      prompt: 'fix the tests',
      claudeArgs: ['--resume'],
    });
    // The prompt must not be looked up as a Happier session id.
    expect(fetchSessionSpy).not.toHaveBeenCalled();
  });

  it('refuses a missing or blank --prompt value, or one that belongs to the preceding option', async () => {
    for (const args of [['--prompt'], ['--prompt', '   '], ['--prompt', '--'], ['--system-prompt', '--prompt']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('--prompt');
  });

  it('refuses a prompt that starts with a dash in either form, because it would be read as a flag', async () => {
    for (const args of [['--prompt', '--not-a-flag'], ['--prompt=--not-a-flag'], ['--prompt', '-']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('cannot start with');
  });

  it('refuses --prompt given more than once without starting a session', async () => {
    await expect(dispatch(['--prompt', 'a', '--prompt', 'b'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('once');
  });

  it('does not let the prompt become the value of a valueless preceding option', async () => {
    await expect(dispatch(['--permission-mode', '--prompt', 'yolo'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('--permission-mode');
  });

  it('keeps the typed flags, not the prompt text, as the invocation arguments', async () => {
    const original = process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
    try {
      delete process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
      await dispatch(['--prompt', 'session']);
      expect(process.env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('1');
    } finally {
      if (original === undefined) delete process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
      else process.env.HAPPIER_SESSION_AUTOSTART_DAEMON = original;
    }
  });

  it('autostarts the daemon when a launch profile routes the prompt to the default agent', async () => {
    stubAccountSettings({
      profiles: [{ id: 'claude', name: 'Claude', defaultBackendTargetKey: 'agent:claude' }],
    });
    const original = process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
    try {
      delete process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
      await dispatch(['--prompt', 'session', '--launch-profile', 'claude']);
      expect(process.env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBe('1');
      expect(claudeArgs()).toEqual(['session']);
    } finally {
      if (original === undefined) delete process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
      else process.env.HAPPIER_SESSION_AUTOSTART_DAEMON = original;
    }
  });

  it('refuses --prompt when a launch profile selects an agent that cannot take it', async () => {
    stubAccountSettings({
      profiles: [{ id: 'work', name: 'Work', defaultBackendTargetKey: 'agent:codex' }],
    });
    const codexHandlerSpy = vi.fn(async () => {});
    const previous = (commandRegistry as any).codex as unknown;
    (commandRegistry as any).codex = codexHandlerSpy;
    try {
      await expect(dispatch(['--prompt', 'x', '--launch-profile', 'work'])).rejects.toThrow('process.exit(1)');
      expect(codexHandlerSpy).not.toHaveBeenCalled();
      expect(stderr()).toContain('codex');
    } finally {
      (commandRegistry as any).codex = previous;
    }
  });

  it('leaves everything after the option terminator literal', async () => {
    await dispatch(['--', '--prompt', 'x']);
    expect(claudeArgs()).toEqual(['--', '--prompt', 'x']);
    expect(extractClaudeTerminalInitialPrompt(claudeArgs()).prompt).toBe('--prompt x');
  });

  it('does not reinterpret --prompt after an agent subcommand', async () => {
    await dispatch(['claude', '--prompt', 'x']);
    expect(claudeArgs()).toEqual(['--prompt', 'x']);
  });

  it('refuses --prompt when --resume names a Happier session instead of dropping it', async () => {
    fetchSessionSpy.mockResolvedValue({ id: 'session_happy_123' } as any);
    await expect(dispatch(['--resume', 'session_happy_123', '--prompt', 'x'])).rejects.toThrow('process.exit(1)');
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('--prompt');
  });

  it('refuses --prompt in remote starting mode, where no first prompt is delivered', async () => {
    await expect(dispatch(['--prompt', 'x', '--happy-starting-mode', 'remote'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('remote');

    // The unified terminal does deliver a first prompt, so remote mode is allowed there.
    consoleErrorSpy.mockClear();
    vi.spyOn(providerSettingsModule, 'resolveProviderOutgoingMessageMetaExtras').mockReturnValue({
      claudeUnifiedTerminalEnabled: true,
    });
    await dispatch(['--prompt', 'x', '--happy-starting-mode', 'remote']);
    expect(claudeArgs()).toEqual(['x']);
  });

  it('refuses an invalid --prompt before the tmux launcher opens a window', async () => {
    await expect(dispatch(['--tmux', '--prompt', ''])).rejects.toThrow('process.exit(1)');
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
  });

  it('hands an unchanged --prompt invocation to the tmux launcher', async () => {
    await dispatch(['--prompt', 'x', '--tmux']);
    const childArgv = tmuxHostCalls.spawnInTmux.mock.calls[0]?.[0] ?? [];
    expect(hasConsecutivePair(childArgv, '--prompt', 'x')).toBe(true);
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it('lists --prompt in the root help', () => {
    const output = captureConsoleText();
    try {
      expect(buildRootHelpText()).toContain('happier --prompt');
    } finally {
      output.restore();
    }
  });
});
