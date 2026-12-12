import { describe, expect, it } from 'vitest';

import { extractClaudeTerminalInitialPrompt } from './terminalInitialPrompt';

describe('extractClaudeTerminalInitialPrompt', () => {
  it('extracts positional CLI prompts while preserving provider flags', () => {
    expect(extractClaudeTerminalInitialPrompt([
      '--verbose',
      'fix the bug in main.ts',
      '--model',
      'opus',
      '--effort',
      'high',
    ])).toEqual({
      prompt: 'fix the bug in main.ts',
      claudeArgs: ['--verbose', '--model', 'opus', '--effort', 'high'],
    });
  });

  it('converts Claude print prompt flags into terminal-injected prompts', () => {
    expect(extractClaudeTerminalInitialPrompt([
      '-p',
      'HELLO_FROM_PRINT_FLAG',
      '--model',
      'sonnet',
    ])).toEqual({
      prompt: 'HELLO_FROM_PRINT_FLAG',
      claudeArgs: ['--model', 'sonnet'],
    });

    expect(extractClaudeTerminalInitialPrompt([
      '--print=HELLO_FROM_PRINT_EQUALS',
      '--fallback-model',
      'haiku',
    ])).toEqual({
      prompt: 'HELLO_FROM_PRINT_EQUALS',
      claudeArgs: ['--fallback-model', 'haiku'],
    });
  });

  it('treats tokens after -- as prompt text and strips the delimiter from provider args', () => {
    expect(extractClaudeTerminalInitialPrompt([
      '--mcp-config',
      '/tmp/user-mcp.json',
      '--',
      'write',
      '--literal-flag',
      'content',
    ])).toEqual({
      prompt: 'write --literal-flag content',
      claudeArgs: ['--mcp-config', '/tmp/user-mcp.json'],
    });
  });

  it('keeps native optional and variadic values out of the explicit first prompt', () => {
    const args = ['--debug', 'hooks,mcp', '--add-dir', 'src', '-', 'tests'];

    expect(extractClaudeTerminalInitialPrompt(args, 'Explain the layout')).toEqual({
      prompt: 'Explain the layout',
      claudeArgs: ['--debug', 'hooks,mcp', '--add-dir', 'src', '--add-dir', '-', '--add-dir', 'tests'],
    });
  });

  it('treats an inline variadic operand as complete', () => {
    expect(extractClaudeTerminalInitialPrompt(['--add-dir=src', 'fix tests'])).toEqual({
      prompt: 'fix tests',
      claudeArgs: ['--add-dir=src'],
    });
  });

  it.each(['--debug', '--worktree'])('keeps the legacy first message after %s', option => {
    expect(extractClaudeTerminalInitialPrompt([option, 'first message'])).toEqual({
      prompt: 'first message',
      claudeArgs: [option],
    });
  });

  it('preserves legacy terminal prompts after a single MCP configuration', () => {
    expect(extractClaudeTerminalInitialPrompt(['--mcp-config', '/tmp/user-mcp.json', 'fix tests'])).toEqual({
      prompt: 'fix tests',
      claudeArgs: ['--mcp-config', '/tmp/user-mcp.json'],
    });
  });

  it('preserves legacy positional text after a single tool allowlist value', () => {
    expect(extractClaudeTerminalInitialPrompt(['--allowedTools', 'Read', 'Bash'])).toEqual({
      prompt: 'Bash',
      claudeArgs: ['--allowedTools', 'Read'],
    });
  });

  it('preserves Claude option values before extracting the positional prompt', () => {
    expect(extractClaudeTerminalInitialPrompt([
      '--name',
      'D8 CLI startup fix',
      'D8_CLI_STARTUP_FIX prompt',
    ])).toEqual({
      prompt: 'D8_CLI_STARTUP_FIX prompt',
      claudeArgs: ['--name', 'D8 CLI startup fix'],
    });
  });
});
