import { describe, expect, it } from 'vitest';
import { parseAndStripTerminalRuntimeFlags } from './terminalRuntimeFlags';

describe('parseAndStripTerminalRuntimeFlags', () => {
  it('preserves literal text after the option terminator while extracting preceding runtime flags', () => {
    const literal = ['--', '--happy-terminal-mode', 'tmux', '--happy-terminal-title', 'literal title'];
    expect(parseAndStripTerminalRuntimeFlags([
      'session', 'send', 'session-id', '--happy-terminal-mode', 'plain', ...literal,
    ])).toEqual({ terminal: { mode: 'plain' }, argv: ['session', 'send', 'session-id', ...literal] });
  });

  it('preserves Herdr and Zellij host selections for daemon-started runners', () => {
    expect(parseAndStripTerminalRuntimeFlags([
      'codex', '--happy-terminal-mode', 'herdr', '--happy-terminal-requested', 'herdr',
      '--happy-herdr-session-name', 'work terminals',
      '--happy-herdr-socket-path', '/tmp/selected-herdr.sock',
    ])).toEqual({
      terminal: { mode: 'herdr', requested: 'herdr', herdrSessionName: 'work terminals', herdrSocketPath: '/tmp/selected-herdr.sock' },
      argv: ['codex'],
    });
    expect(parseAndStripTerminalRuntimeFlags([
      'claude', '--happy-terminal-mode', 'zellij', '--happy-terminal-requested', 'zellij',
    ])).toEqual({ terminal: { mode: 'zellij', requested: 'zellij' }, argv: ['claude'] });
    expect(parseAndStripTerminalRuntimeFlags([
      'claude', '--happy-terminal-mode', 'agent_manager', '--happy-terminal-requested', 'agent_manager',
      '--happy-terminal-attachment-id', 'attachment-1',
    ])).toEqual({ terminal: { mode: 'agent_manager', requested: 'agent_manager', attachmentId: 'attachment-1' }, argv: ['claude'] });
  });
  it('keeps a herdr-core request for the headless runner that creates its terminal', () => {
    expect(parseAndStripTerminalRuntimeFlags([
      'claude', '--happy-terminal-mode', 'plain', '--happy-terminal-requested', 'herdr_core',
    ])).toEqual({ terminal: { mode: 'plain', requested: 'herdr_core' }, argv: ['claude'] });
  });

  it('extracts tmux runtime info and strips internal flags from argv', () => {
    const parsed = parseAndStripTerminalRuntimeFlags([
      'claude',
      '--happy-terminal-mode',
      'tmux',
      '--happy-tmux-target',
      'happy:win-123',
      '--happy-tmux-tmpdir',
      '/tmp/happy-tmux',
      '--happy-terminal-attachment-id',
      'attachment-123',
      '--model',
      'sonnet',
    ]);

    expect(parsed).toEqual({
      terminal: {
        mode: 'tmux',
        tmuxTarget: 'happy:win-123',
        tmuxTmpDir: '/tmp/happy-tmux',
        attachmentId: 'attachment-123',
      },
      argv: ['claude', '--model', 'sonnet'],
    });
  });

  it('extracts fallback info when tmux was requested but plain mode was used', () => {
    const parsed = parseAndStripTerminalRuntimeFlags([
      '--happy-terminal-mode',
      'plain',
      '--happy-terminal-requested',
      'tmux',
      '--happy-terminal-fallback-reason',
      'tmux not available',
      '--foo',
      'bar',
    ]);

    expect(parsed).toEqual({
      terminal: {
        mode: 'plain',
        requested: 'tmux',
        fallbackReason: 'tmux not available',
      },
      argv: ['--foo', 'bar'],
    });
  });

  it('does not swallow following flags when runtime flags are missing values', () => {
    const parsed = parseAndStripTerminalRuntimeFlags([
      '--happy-terminal-mode',
      '--foo',
      'bar',
    ]);

    expect(parsed).toEqual({
      terminal: null,
      argv: ['--foo', 'bar'],
    });
  });

  it('does not consume single-dash tokens as runtime flag values', () => {
    const parsed = parseAndStripTerminalRuntimeFlags([
      '--happy-terminal-mode',
      '-v',
      'claude',
    ]);

    expect(parsed).toEqual({
      terminal: null,
      argv: ['-v', 'claude'],
    });
  });

  it('strips unknown runtime values while keeping non-runtime args', () => {
    const parsed = parseAndStripTerminalRuntimeFlags([
      '--happy-terminal-mode',
      'invalid-mode',
      '--happy-terminal-requested',
      'invalid-requested',
      '--verbose',
    ]);

    expect(parsed).toEqual({
      terminal: null,
      argv: ['--verbose'],
    });
  });

  it('extracts windows terminal runtime info', () => {
    const parsed = parseAndStripTerminalRuntimeFlags([
      '--happy-terminal-mode',
      'windows_terminal',
      '--happy-terminal-requested',
      'windows_terminal',
      '--happy-terminal-window-id',
      'happy-session-1',
      '--happy-terminal-title',
      'Happier claude sess_1',
      '--foo',
      'bar',
    ]);

    expect(parsed).toEqual({
      terminal: {
        mode: 'windows_terminal',
        requested: 'windows_terminal',
        windowId: 'happy-session-1',
        title: 'Happier claude sess_1',
      },
      argv: ['--foo', 'bar'],
    });
  });
});
