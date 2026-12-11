import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { TmuxCommandResult, TmuxSpawnOptions } from '@/integrations/tmux';
import {
  spyRunClaude,
  stubAccountSettings,
  stubClaudeCliSessionBoundaries,
} from '@/testkit/cli/claudeCliSessionBoundaries';

import { commandRegistry } from '@/cli/commandRegistry';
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
  let exitSpy: MockInstance;
  let runClaudeSpy: ReturnType<typeof spyRunClaude>;
  const pluginsHandlerSpy = vi.fn(async () => {});
  let previousPluginsHandler: unknown;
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
    stubClaudeCliSessionBoundaries();
    stubAccountSettings({});
    runClaudeSpy = spyRunClaude();
    // Registered non-session commands are observed where dispatch looks them up; the
    // registry itself stays real so the typo suggestion reads the real command list.
    previousPluginsHandler = (commandRegistry as any).plugins as unknown;
    (commandRegistry as any).plugins = pluginsHandlerSpy;
    pluginsHandlerSpy.mockClear();
    tmuxHostCalls.spawnInTmux.mockClear();
  });

  afterEach(() => {
    (commandRegistry as any).plugins = previousPluginsHandler;
    vi.restoreAllMocks();
  });

  it('refuses an unknown first word instead of starting a session with it as the prompt', async () => {
    await expect(dispatch(['presence'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('Unknown command "presence"');
    expect(stderr()).toContain('--prompt');
    // The hint must stay generic: echoing the word as a prompt would recreate the accident.
    expect(stderr()).not.toContain('--prompt "presence"');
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

  it('keeps flag-first invocations on the session path', async () => {
    await dispatch(['--yolo', 'fix the bug']);
    expect(runClaudeSpy.mock.calls[0]?.[1]?.permissionMode).toBe('yolo');
    // `--yolo` is Happier sugar; the prompt stays the positional argument after it.
    expect(claudeArgs()).toEqual(['--dangerously-skip-permissions', 'fix the bug']);
  });

  it('fails in the parent process even when --tmux or --help follows the unknown word', async () => {
    for (const args of [['presence', '--tmux'], ['presence', '--help']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it('keeps registered commands and agent subcommands on their own paths', async () => {
    await dispatch(['plugins', 'list', '--json']);
    expect(pluginsHandlerSpy).toHaveBeenCalledWith(expect.objectContaining({ args: ['plugins', 'list', '--json'] }));
    expect(runClaudeSpy).not.toHaveBeenCalled();

    await dispatch(['claude', 'fix the bug']);
    expect(claudeArgs()).toEqual(['fix the bug']);
  });

  it('leaves a word after the option terminator to the session it was typed for', async () => {
    await dispatch(['--', 'presence']);
    expect(claudeArgs()).toEqual(['--', 'presence']);
  });
});
