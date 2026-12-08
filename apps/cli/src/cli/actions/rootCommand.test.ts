import { afterEach, describe, expect, it, vi } from 'vitest';

import { captureConsoleText } from '@/testkit/logger/captureOutput';

const hoisted = vi.hoisted(() => ({
  compiledCommandsLoadSpy: vi.fn(),
}));

vi.mock('./compiledCommands', () => {
  hoisted.compiledCommandsLoadSpy();
  return {
    listCompiledActionCliCommands: () => {
      throw new Error('rootCommand must not compile all Action CLI commands');
    },
  };
});

import { handleActionCliRootCommand, renderActionCliRootHelp } from './rootCommand';
import { renderPublishedActionCliRootHelp } from './publishedHelp';

describe('Action CLI family root commands', () => {
  afterEach(() => {
    process.exitCode = undefined;
    hoisted.compiledCommandsLoadSpy.mockClear();
  });

  it('renders plural root help and unknown-subcommand diagnostics without compiling Action schemas', async () => {
    const output = captureConsoleText();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const rendered = renderActionCliRootHelp('projects');
      expect(rendered).toBe(renderPublishedActionCliRootHelp('projects'));
      expect(hoisted.compiledCommandsLoadSpy).not.toHaveBeenCalled();

      await handleActionCliRootCommand('projects', {
        args: ['projects', 'compute', 'exec', '--badflag'],
        rawArgv: ['happier', 'projects', 'compute', 'exec', '--badflag'],
        terminalRuntime: null,
      });

      expect(output.text()).toBe('');
      expect(error).toHaveBeenCalledWith(
        expect.anything(),
        'Unknown command: happier projects compute exec.',
      );
      expect(error).toHaveBeenCalledWith(rendered);
      expect(process.exitCode).toBe(1);
      expect(hoisted.compiledCommandsLoadSpy).not.toHaveBeenCalled();
    } finally {
      output.restore();
      error.mockRestore();
    }
  });

  it('keeps help and JSON-looking bytes after -- literal', async () => {
    const output = captureConsoleText();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      await handleActionCliRootCommand('credentials', {
        args: ['credentials', 'unexpected', '--', '--help', '--json'],
        rawArgv: ['happier', 'credentials', 'unexpected', '--', '--help', '--json'],
        terminalRuntime: null,
      });
      expect(output.text()).toBe('');
      expect(error).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('Unknown command: happier credentials unexpected.'),
      );
      expect(process.exitCode).toBe(1);
      expect(hoisted.compiledCommandsLoadSpy).not.toHaveBeenCalled();
    } finally {
      output.restore();
      error.mockRestore();
    }
  });
});
