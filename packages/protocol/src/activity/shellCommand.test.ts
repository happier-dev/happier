import { describe, expect, it } from 'vitest';

import { extractShellCommand, stripShellCommandPreludeForDisplay } from './shellCommand.js';

describe('extractShellCommand', () => {
  it('unwraps the persisted native commandExecution input', () => {
    // c29 initial/ordinary-history-final.json: native Bash input carries both fields.
    expect(extractShellCommand({ command: '/bin/bash -lc pwd', cmd: '/bin/bash -lc pwd' })).toBe('pwd');
    expect(extractShellCommand({ cmd: '/bin/bash -lc pwd' })).toBe('pwd');
  });

  it.each([
    ["/bin/bash -lc 'ls -la'", 'ls -la'],
    ['/bin/zsh -lc "ls -la"', 'ls -la'],
    [String.raw`bash -lc 'printf '\''%s\n'\'' '\''hello world'\'''`, String.raw`printf '%s\n' 'hello world'`],
    [String.raw`zsh -lc "printf '%s\n' \"hello world\""`, String.raw`printf '%s\n' "hello world"`],
    [String.raw`bash -lc "printf '%s' \$HOME"`, "printf '%s' $HOME"],
    [String.raw`bash -lc ls\ -la`, 'ls -la'],
    ["bash -lc ''", ''],
  ])('unwraps a shell-joined script without changing its contents: %s', (command, script) => {
    expect(extractShellCommand({ command })).toBe(script);
  });

  it.each([
    'git status --short',
    "printf '%s' 'hello world'",
    "/bin/bash -lc 'ls -la",
    '/bin/zsh -lc "ls -la',
    'bash -lc pwd\\',
    'bash -lc pwd; touch /tmp/other',
    'bash -lc pwd && touch /tmp/other',
    'bash -lc pwd > /tmp/other',
    'bash -lc "$(touch /tmp/other)pwd"',
    'bash -lc "$COMMAND"',
    'bash -lc `echo pwd`',
    'bash -lc p*d',
    'bash -lc #comment',
    'bash -lc pwd extra',
    'bash -c pwd',
  ])('keeps non-wrappers and ambiguous shell strings unchanged: %s', (command) => {
    expect(extractShellCommand({ command })).toBe(command);
  });

  it('extracts a command from argv arrays', () => {
    expect(extractShellCommand(JSON.stringify({ argv: ['/bin/bash', '-lc', 'ls -la'] }))).toBe('ls -la');
  });

  it('extracts nested commands from toolCall.rawInput', () => {
    expect(
      extractShellCommand(JSON.stringify({ toolCall: { rawInput: { command: ['/bin/zsh', '-lc', 'git status'] } } })),
    ).toBe('git status');
  });

  it.each([
    ['an execute call', { kind: 'execute', title: 'git status --short' }],
    ['a shell tool', { kind: 'other', toolName: 'Bash', title: 'pnpm test' }],
    ['shell metadata', { kind: 'execute', rawInput: { title: 'Shell' }, title: 'Run terminal command: git status' }],
  ])('never reads the title of %s as its command', (_name, toolCall) => {
    expect(extractShellCommand({ toolCall })).toBeNull();
  });

  it('shows where each argument of an argument list begins and ends', () => {
    expect(extractShellCommand({ argv: ['rm', '-rf', 'my build', "it's; ls"] })).toBe("rm -rf 'my build' 'it'\\''s; ls'");
    expect(extractShellCommand({ argv: ['bash', '-lc', '"$0" "$1"', 'rm', 'notes.txt'] }))
      .toBe(`bash -lc '"$0" "$1"' rm notes.txt`);
  });

  it('extracts a command from raw argv arrays', () => {
    expect(extractShellCommand(['echo', 'hi'])).toBe('echo hi');
  });

  it('returns null for malformed or non-object inputs', () => {
    expect(extractShellCommand('{not-json')).toBeNull();
    expect(extractShellCommand('hello')).toBeNull();
  });
});

describe('stripShellCommandPreludeForDisplay', () => {
  it('removes env assignments and unset prelude noise', () => {
    expect(
      stripShellCommandPreludeForDisplay(
        'FOO=bar unset ANTHROPIC_API_KEY ANTHROPIC_AUTH_TOKEN; git status --short',
      ),
    ).toBe('git status --short');
  });
});

describe('a command shown without the variables set before it', () => {
  it.each([
    ['CI=1 PATH=$PATH:/opt/bin pnpm test', 'pnpm test'],
    ['NAME="two words" ./greet.sh', './greet.sh'],
    // An assignment that is its own command, or that runs one, is part of what happens.
    ['TARGET=/tmp/x && mkdir -p "$TARGET"', 'TARGET=/tmp/x && mkdir -p "$TARGET"'],
    ['TARGET=/tmp/x; rm -r "$TARGET"', 'TARGET=/tmp/x; rm -r "$TARGET"'],
    ['TARGET=/tmp/x  && ls', 'TARGET=/tmp/x  && ls'],
    ['TARGET=/tmp/x\nrm -r "$TARGET"', 'TARGET=/tmp/x\nrm -r "$TARGET"'],
    ['OUT=$(rm -r build) ls', 'OUT=$(rm -r build) ls'],
    ['CI=1 cat <<EOF\n  two  spaces\nEOF', 'cat <<EOF\n  two  spaces\nEOF'],
  ])('%j reads %j', (command, shown) => {
    expect(stripShellCommandPreludeForDisplay(command)).toBe(shown);
  });
});
