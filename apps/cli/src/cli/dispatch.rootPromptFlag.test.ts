import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import type { CommandContext } from './commandRegistry';

const defaultHandlerSpy = vi.fn(async (_context: CommandContext) => {});
const claudeHandlerSpy = vi.fn(async (_context: CommandContext) => {});
const startHappyHeadlessInTmux = vi.fn(async (_args: string[]) => {});

// Provider CLIs and the tmux launcher touch the host; stub them as boundaries.
vi.mock('@/backends/catalog', async () => ({
  AGENTS: {
    claude: { cliSubcommand: 'claude', getCliCommandHandler: () => async (context: CommandContext) => { await claudeHandlerSpy(context); } },
  },
  requireCatalogEntry: vi.fn(() => ({
    getCliCommandHandler: async () => defaultHandlerSpy,
  })),
}));
vi.mock('@/terminal/tmux/startHappyHeadlessInTmux', () => ({
  startHappyHeadlessInTmux,
}));

import { dispatchCli } from './dispatch';
import { buildRootHelpText } from './buildRootHelpText';

const dispatch = (args: string[]) => dispatchCli({ args, rawArgv: ['happier', ...args], terminalRuntime: null });

describe('dispatchCli --prompt', () => {
  let consoleErrorSpy: MockInstance;
  let exitSpy: MockInstance;

  beforeEach(() => {
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    exitSpy = vi.spyOn(process, 'exit').mockImplementation((code?: string | number | null) => {
      throw new Error(`process.exit(${code ?? 0})`);
    });
    defaultHandlerSpy.mockClear();
    claudeHandlerSpy.mockClear();
    startHappyHeadlessInTmux.mockClear();
  });

  afterEach(() => {
    consoleErrorSpy.mockRestore();
    exitSpy.mockRestore();
  });

  it('delivers the root --prompt value to the default agent as its initial prompt', async () => {
    await dispatch(['--prompt', 'fix the bug']);
    expect(defaultHandlerSpy).toHaveBeenCalledWith(expect.objectContaining({ args: ['fix the bug'] }));

    await dispatch(['--yolo', '--prompt', 'explain this']);
    expect(defaultHandlerSpy).toHaveBeenLastCalledWith(expect.objectContaining({ args: ['--yolo', 'explain this'] }));
  });

  it('accepts --prompt=<text> as the inline form', async () => {
    await dispatch(['--prompt=explain this']);
    expect(defaultHandlerSpy).toHaveBeenCalledWith(expect.objectContaining({ args: ['explain this'] }));
  });

  it('refuses a prompt that starts with a dash in either form, because it would be read as a flag', async () => {
    for (const args of [['--prompt', '--not-a-flag'], ['--prompt=--not-a-flag'], ['--prompt', '-']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(defaultHandlerSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy.mock.calls.flat().join(' ')).toContain('cannot start with');
  });

  it('keeps the typed flags, not the prompt text, as the invocation arguments', async () => {
    // A one-word prompt that happens to equal a command name must not be classified as one.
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

  it('refuses a missing or blank --prompt value without starting a session', async () => {
    for (const args of [['--prompt'], ['--prompt', '   ']]) {
      await expect(dispatch(args)).rejects.toThrow('process.exit(1)');
    }
    expect(defaultHandlerSpy).not.toHaveBeenCalled();
    expect(consoleErrorSpy.mock.calls.flat().join(' ')).toContain('--prompt');
  });

  it('leaves everything after the option terminator literal', async () => {
    await dispatch(['--', '--prompt', 'x']);
    expect(defaultHandlerSpy).toHaveBeenCalledWith(expect.objectContaining({ args: ['--', '--prompt', 'x'] }));

    await dispatch(['--prompt', 'a', '--', 'b']);
    expect(defaultHandlerSpy).toHaveBeenLastCalledWith(expect.objectContaining({ args: ['a', '--', 'b'] }));
  });

  it('does not reinterpret --prompt after an agent subcommand', async () => {
    await dispatch(['claude', '--prompt', 'x']);
    expect(claudeHandlerSpy).toHaveBeenCalledWith(expect.objectContaining({ args: ['claude', '--prompt', 'x'] }));
    expect(defaultHandlerSpy).not.toHaveBeenCalled();
  });

  it('hands an unchanged --prompt invocation to the tmux launcher', async () => {
    await dispatch(['--prompt', 'x', '--tmux']);
    expect(startHappyHeadlessInTmux).toHaveBeenCalledWith(['--prompt', 'x', '--tmux']);
    expect(defaultHandlerSpy).not.toHaveBeenCalled();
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
