import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';

import type { TmuxCommandResult, TmuxSpawnOptions } from '@/integrations/tmux';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { logger } from '@/ui/logger';
import {
  spyFetchSessionById,
  spyResumeCommand,
  spyRunClaude,
  stubAccountSettings,
  stubClaudeCliSessionBoundaries,
} from '@/testkit/cli/claudeCliSessionBoundaries';

import { dispatchCli } from './dispatch';
import { buildRootHelpText } from './buildRootHelpText';
import { extractClaudeTerminalInitialPrompt } from '@/backends/claude/cli/terminalInitialPrompt';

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
    vi.unstubAllEnvs();
  });

  it.each([['--prompt', 'first-message-sentinel'], ['--prompt=first-message-sentinel']])(
    'omits an explicit first message from debug logs (%j)',
    async (...args) => {
      const debug = vi.spyOn(logger, 'debug').mockImplementation(() => {});
      await dispatch(args);
      expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('first-message-sentinel');
      expect(JSON.stringify(debug.mock.calls)).not.toContain('first-message-sentinel');
    },
  );

  it('delivers the root --prompt value as the initial prompt, ahead of the provider flags', async () => {
    await dispatch(['--prompt', 'fix the bug']);
    expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('fix the bug');
    expect(claudeArgs()).toEqual([]);

    await dispatch(['--prompt=explain this', '--yolo']);
    const options = runClaudeSpy.mock.calls[1]?.[1];
    const args = Array.isArray(options?.claudeArgs) ? options.claudeArgs : [];
    expect(options?.initialPrompt).toBe('explain this');
    expect(args).toEqual(['--dangerously-skip-permissions']);
    expect(options?.permissionMode).toBe('yolo');
  });

  it('delivers a prompt that happens to equal a subcommand or session word', async () => {
    await dispatch(['--prompt', 'claude', 'claude']);
    expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('claude');
    expect(extractClaudeTerminalInitialPrompt(claudeArgs(), 'claude').prompt).toBe('claude claude');
  });

  it('keeps the prompt out of the --resume optional value', async () => {
    await dispatch(['--resume', '--prompt', 'fix the tests']);
    expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('fix the tests');
    expect(claudeArgs()).toEqual(['--resume']);
    // The prompt must not be looked up as a Happier session id.
    expect(fetchSessionSpy).not.toHaveBeenCalled();
  });

  it('keeps prompt words separate from an optional native value', async () => {
    await dispatch(['--debug', '--prompt', 'Explain', 'the code']);
    expect(extractClaudeTerminalInitialPrompt(claudeArgs(), runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt)).toEqual({
      prompt: 'Explain the code',
      claudeArgs: ['--debug'],
    });
  });

  it('keeps the positional prompt separate from a variadic option when consuming the session model', async () => {
    await dispatch(['claude', '--tools', 'Read', '--model', 'sonnet', 'Explain the code']);
    expect(runClaudeSpy.mock.calls[0]?.[1]?.model).toBe('sonnet');
    expect(extractClaudeTerminalInitialPrompt(claudeArgs())).toEqual({
      prompt: 'Explain the code',
      claudeArgs: ['--tools', 'Read'],
    });
  });

  it('keeps repeated MCP configs and a positional prompt in an existing named Claude launch', async () => {
    await dispatch(['claude', '--mcp-config', 'a.json', '--mcp-config', 'b.json', 'Explain the code']);
    expect(extractClaudeTerminalInitialPrompt(claudeArgs())).toEqual({
      prompt: 'Explain the code',
      claudeArgs: ['--mcp-config', 'a.json', '--mcp-config', 'b.json'],
    });
  });

  it('refuses a missing or blank --prompt value', async () => {
    for (const args of [['--prompt'], ['--prompt', '   '], ['--prompt', '--']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('--prompt');
  });

  it.each(['--system-prompt', '--add-dir'])('preserves --prompt when it is a value belonging to %s', async (option) => {
    await dispatch([option, '--prompt', '--prompt=x']);
    expect(claudeArgs()).toEqual([option, '--prompt']);
    expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('x');
  });

  it('refuses a prompt that starts with a dash in either form, because it would be read as a flag', async () => {
    for (const args of [['--prompt', '--not-a-flag'], ['--prompt=--not-a-flag'], ['--prompt', '-']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('cannot start with');
  });

  it('validates the original prompt before starting tmux', async () => {
    await expect(dispatch(['--prompt', '--tmux', 'presence'])).rejects.toThrow('process.exit(1)');
    expect(tmuxHostCalls.spawnInTmux).not.toHaveBeenCalled();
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
      expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('session');
    } finally {
      if (original === undefined) delete process.env.HAPPIER_SESSION_AUTOSTART_DAEMON;
      else process.env.HAPPIER_SESSION_AUTOSTART_DAEMON = original;
    }
  });

  it('refuses --prompt when a launch profile selects an agent that cannot take it', async () => {
    stubAccountSettings({
      profiles: [{ id: 'work', name: 'Work', defaultBackendTargetKey: 'agent:codex' }],
    });
    await expect(dispatch(['--prompt', 'x', '--launch-profile', 'work'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('codex');
  });

  it('leaves everything after the option terminator literal', async () => {
    await dispatch(['--prompt=x', '--', '--resume', 'literal', '--help']);
    expect(claudeArgs()).toEqual(['--', '--resume', 'literal', '--help']);
    expect(fetchSessionSpy).not.toHaveBeenCalled();
  });

  it('does not reinterpret --prompt after an agent subcommand', async () => {
    await dispatch(['claude', '--prompt', 'x']);
    expect(claudeArgs()).toEqual(['--prompt', 'x']);
  });

  const resumeForms = [['--resume', 'session_id'], ['--resume=session_id'], ['-r', 'session_id'], ['-r=session_id']];

  it.each(resumeForms.map((argv) => ({ argv })))('keeps --prompt when $argv names a native session', async ({ argv }) => {
    fetchSessionSpy.mockResolvedValue(null);
    await dispatch([...argv, '--prompt', 'x']);
    expect(fetchSessionSpy).toHaveBeenCalledWith({ token: 'x', sessionId: 'session_id' });
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(runClaudeSpy.mock.calls[0]?.[1]?.initialPrompt).toBe('x');
    expect(claudeArgs()).toEqual(argv);
  });

  it.each(resumeForms.map((argv) => ({ argv })))('refuses --prompt when $argv names a Happier session', async ({ argv }) => {
    fetchSessionSpy.mockResolvedValue({ id: 'session_id' } as Awaited<ReturnType<typeof import('@/session/transport/http/sessionsHttp').fetchSessionById>>);
    await expect(dispatch([...argv, '--prompt', 'x'])).rejects.toThrow('process.exit(1)');
    expect(fetchSessionSpy).toHaveBeenCalledWith({ token: 'x', sessionId: 'session_id' });
    expect(resumeSpy).not.toHaveBeenCalled();
    expect(runClaudeSpy).not.toHaveBeenCalled();
    expect(stderr()).toContain('--prompt');
  });

  it('refuses a first prompt for an explicitly selected existing Happier session', async () => {
    await expect(dispatch(['--prompt=x', '--existing-session', 'existing_session_id'])).rejects.toThrow('process.exit(1)');
    expect(runClaudeSpy).not.toHaveBeenCalled();
  });

  it('passes real account settings and the explicit first prompt to the unified runner', async () => {
    stubAccountSettings({ claudeUnifiedTerminalEnabled: true });
    await dispatch(['--prompt', 'x', '--happy-starting-mode', 'remote']);
    expect(runClaudeSpy.mock.calls[0]?.[1]).toMatchObject({
      initialPrompt: 'x',
      startingMode: 'remote',
      claudeRemoteMetaDefaults: { claudeUnifiedTerminalEnabled: true },
    });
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

  it.each([{ promptArgs: [] }, { promptArgs: ['--prompt', 'first message'] }])('keeps the native resume target across the tmux flag ($promptArgs)', async ({ promptArgs }) => {
    await dispatch([...promptArgs, '--resume', '--tmux', 'native_session_id']);
    const childArgv = tmuxHostCalls.spawnInTmux.mock.calls[0]?.[0] ?? [];
    expect(hasConsecutivePair(childArgv, '--resume', 'native_session_id')).toBe(true);
  });

  it('keeps an existing Happier session target identifiable across the tmux flag', async () => {
    await dispatch(['--prompt=x', '--existing-session', '--tmux', 'existing_session_id']);
    const childArgv = tmuxHostCalls.spawnInTmux.mock.calls[0]?.[0] ?? [];
    expect(hasConsecutivePair(childArgv, '--existing-session', 'existing_session_id')).toBe(true);
  });

  it('leaves --prompt with an explicit Claude command when --tmux comes first', async () => {
    await dispatch(['--tmux', 'claude', '--prompt']);
    const childArgv = tmuxHostCalls.spawnInTmux.mock.calls[0]?.[0] ?? [];
    expect(hasConsecutivePair(childArgv, 'claude', '--prompt')).toBe(true);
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
