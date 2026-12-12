import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { TmuxCommandResult, TmuxSpawnOptions } from '@/integrations/tmux';
import {
  spyRunClaude,
  stubAccountSettings,
  stubClaudeCliSessionBoundaries,
} from '@/testkit/cli/claudeCliSessionBoundaries';

import { extractClaudeTerminalInitialPrompt } from '@/backends/claude/cli/terminalInitialPrompt';
import { captureStdoutJsonOutput } from '@/testkit/logger/captureOutput';
import { parseAndStripTerminalRuntimeFlags } from '@/terminal/runtime/terminalRuntimeFlags';
import { dispatchCli } from './dispatch';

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

describe('dispatchCli unknown command', () => {
  let consoleErrorSpy: MockInstance;
  let consoleLogSpy: MockInstance;
  let runClaudeSpy: ReturnType<typeof spyRunClaude>;
  const stderr = () => consoleErrorSpy.mock.calls.flat().join(' ');
  const claudeArgs = () => {
    const options = runClaudeSpy.mock.calls[0]?.[1];
    return Array.isArray(options?.claudeArgs) ? options.claudeArgs : [];
  };

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('HAPPIER_NONINTERACTIVE', '1');
    vi.stubEnv('HAPPIER_SESSION_AUTOSTART_DAEMON', '0');
    consoleLogSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code ?? 0})`);
    });
    stubClaudeCliSessionBoundaries();
    stubAccountSettings({});
    runClaudeSpy = spyRunClaude();
    tmuxHostCalls.spawnInTmux.mockClear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
  });

  it('refuses an unknown first word in an unattended invocation', async () => {
    await expect(dispatch(['presence'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('Unknown command "presence"');
    expect(stderr()).toContain('--prompt');
    // The hint must stay generic: echoing the word as a prompt would recreate the accident.
    expect(stderr()).not.toContain('--prompt "presence"');
  });

  it.each(['review this change', 'constructor'])('accepts the positional prompt %j in an interactive terminal', async (prompt) => {
    vi.stubEnv('HAPPIER_NONINTERACTIVE', undefined);
    const stdinIsTty = Object.getOwnPropertyDescriptor(process.stdin, 'isTTY');
    const stdoutIsTty = Object.getOwnPropertyDescriptor(process.stdout, 'isTTY');
    try {
      Object.defineProperty(process.stdin, 'isTTY', { configurable: true, value: true });
      Object.defineProperty(process.stdout, 'isTTY', { configurable: true, value: true });
      await dispatch([prompt]);
      expect(extractClaudeTerminalInitialPrompt(claudeArgs()).prompt).toBe(prompt);
    } finally {
      if (stdinIsTty) Object.defineProperty(process.stdin, 'isTTY', stdinIsTty);
      else Reflect.deleteProperty(process.stdin, 'isTTY');
      if (stdoutIsTty) Object.defineProperty(process.stdout, 'isTTY', stdoutIsTty);
      else Reflect.deleteProperty(process.stdout, 'isTTY');
    }
  });

  it('names the closest registered command when it is a single typo away', async () => {
    await expect(dispatch(['claud', 'fix the bug'])).rejects.toThrow('process.exit(1)');
    expect(stderr()).toContain('Did you mean "claude"?');
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it('points help and version at their flags and does not guess otherwise', async () => {
    await expect(dispatch(['help'])).rejects.toThrow('process.exit(1)');
    expect(stderr()).toContain('Did you mean "--help"?');
    expect(runClaudeSpy).not.toHaveBeenCalled();

    consoleErrorSpy.mockClear();
    await expect(dispatch(['version'])).rejects.toThrow('process.exit(1)');
    expect(stderr()).toContain('Did you mean "--version"?');

    // Two commands fit; a guess would send the caller somewhere it did not mean to go.
    consoleErrorSpy.mockClear();
    await expect(dispatch(['fi'])).rejects.toThrow('process.exit(1)');
    expect(stderr()).not.toContain('Did you mean');
  });

  it('treats inherited object property names as unknown commands', async () => {
    await expect(dispatch(['constructor'])).rejects.toThrow('process.exit(1)');
    expect(stderr()).toContain('Unknown command "constructor"');
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it.each([
    { args: [], flags: [], prompt: null },
    { args: ['--system-prompt', 'rules'], flags: ['--system-prompt', 'rules'], prompt: null },
    { args: ['review this change', '--print'], flags: ['--print'], prompt: 'review this change' },
    { args: ['-p', 'review this change'], flags: ['-p'], prompt: 'review this change' },
    { args: ['--continue', 'review this change'], flags: ['--continue'], prompt: 'review this change' },
    { args: ['--started-by', 'terminal', 'review this change'], flags: [], prompt: 'review this change' },
    { args: ['--yolo', '--', 'fix the bug'], flags: ['--dangerously-skip-permissions'], prompt: 'fix the bug' },
  ])('keeps deliberate noninteractive invocations on the session path for $args', async ({ args, flags, prompt }) => {
    await dispatch(args);
    expect(runClaudeSpy).toHaveBeenCalled();
    expect(extractClaudeTerminalInitialPrompt(claudeArgs(), undefined, { keepPrintMode: true })).toEqual({
      prompt,
      claudeArgs: flags,
    });
  });

  it.each([
    { args: ['presence', '--tmux'] },
    { args: ['--tmux', 'presence'] },
    { args: ['presence', '--help'] },
    { args: ['--tmux', 'presence', '--help'] },
  ])('refuses an unknown word in the parent for argv $args', async ({ args }) => {
    await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    expect(stderr()).toContain('Unknown command "presence"');
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it.each(['status', 'capabilities'])('refuses to open tmux for the %s controller in either flag order', async (command) => {
    for (const args of [[command, '--tmux'], ['--tmux', command]]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
    expect(consoleLogSpy).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it('routes controller and agent commands normally', async () => {
    consoleLogSpy.mockRestore();
    const output = captureStdoutJsonOutput<{ kind: string }>();
    try {
      await dispatch(['capabilities', '--json']);
      expect(output.json().kind).toBe('capabilities_describe');
      expect(runClaudeSpy).not.toHaveBeenCalled();
    } finally {
      output.restore();
    }

    await dispatch(['claude', 'fix the bug']);
    expect(extractClaudeTerminalInitialPrompt(claudeArgs()).prompt).toBe('fix the bug');
  });

  it('does not set daemon autostart for a controller omitted from root help', async () => {
    vi.stubEnv('HAPPIER_SESSION_AUTOSTART_DAEMON', undefined);
    const output = captureStdoutJsonOutput<{ kind: string }>();
    try {
      await dispatch(['plugins', 'list', '--json']);
      expect(output.json().kind).toBe('plugins_list');
      expect(process.env.HAPPIER_SESSION_AUTOSTART_DAEMON).toBeUndefined();
    } finally {
      output.restore();
    }
  });

  it.each([
    { args: ['--json', 'presence'] },
    { args: ['--tmux', '--json', 'presence'] },
    { args: ['-unknown', 'presence'] },
    { args: ['--system-prompt', 'rules', 'presence'] },
    { args: ['--system-prompt', '--print', 'presence'] },
  ])('refuses unrecognized noninteractive fallback options in $args', async ({ args }) => {
    await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it.each([
    { args: ['--tools', 'Read', '--model', 'sonnet', 'presence'] },
    { args: ['--add-dir=src', 'presence'] },
    { args: ['--add-dir', 'src', 'presence'] },
    { args: ['--betas', 'first-beta', 'presence'] },
    { args: ['--debug', 'presence'] },
    { args: ['--worktree', 'presence'] },
    { args: ['--file', 'file_a:a.txt', 'presence'] },
    { args: ['--mcp-config', '/tmp/mcp.json', 'presence'] },
  ])('refuses a bare word even when removing flags could reclassify it in $args', async ({ args }) => {
    await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    expect(stderr()).toContain('Unknown command "presence"');
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it.each([
    ['--debug=hooks,mcp'],
    ['--worktree=feature'],
    ['--add-dir', 'src', '--add-dir', '-', '--add-dir', 'tests'],
  ].map((args) => ({ args })))('keeps native option values in noninteractive argv $args', async ({ args }) => {
    await dispatch(args);
    expect(claudeArgs()).toEqual(args);
  });

  it('prints root help without opening tmux', async () => {
    for (const args of [['--help'], ['--tmux', '--help'], ['--help', '--tmux']]) {
      await dispatch(args);
      expect(consoleLogSpy).toHaveBeenLastCalledWith(expect.stringContaining('Usage'));
    }
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it('routes the effective agent and preserves literal tmux arguments after --', async () => {
    await dispatch(['--tmux', 'claude', '--', '--tmux', '--happy-starting-mode', 'local']);
    const child = parseAndStripTerminalRuntimeFlags(tmuxHostCalls.spawnInTmux.mock.calls[0]![0]);
    expect(child.terminal?.mode).toBe('tmux');
    expect(child.argv.slice(-7)).toEqual([
      'claude', '--happy-starting-mode', 'remote', '--', '--tmux', '--happy-starting-mode', 'local',
    ]);
  });

  it('leaves a word after the option terminator to the session it was typed for', async () => {
    await dispatch(['--', 'presence']);
    expect(claudeArgs()).toEqual(['--', 'presence']);
  });
});
