import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { tryPrintFamilyHelp } from './familyHelp';

it.each([
  ['logout', 'Authentication management'],
  ['status', 'Usage: happier status'],
  ['tools', 'Usage: happier tools'],
  ['acp-catalog', 'Usage: happier acp-catalog'],
  ['completion', 'Usage: happier completion'],
  ['browser', 'managed Chromium'],
  ['setup', 'Choose or create a Home'],
  ['mcp', 'happier mcp serve'],
  ['bridge', 'happier mcp serve'],
  ['connect', 'happier connect'],
  ['agents', 'Agent CLI helpers'],
  ['agent', 'Agent CLI helpers'],
  ['plugins', 'Plugin discovery, local authoring'],
  ['install', 'Installation helpers'],
  ['home', 'Create, connect, and administer'],
  ['machines', 'Discover machines'],
  ['actions', 'Discover and invoke'],
  ['session', 'happier session'],
  ['sessions', 'happier session'],
  ['spawn', 'happier spawn'],
  ['history', 'happier history'],
  ['delegate', 'happier delegate'],
])('keeps %s help local without invoking its command', async (root, expected) => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp([root, '--help'])).toBe(true);
    expect([...output.logs, ...output.stdoutChunks].join('\n')).toContain(expected);
  } finally { output.restore(); }
});

it('does not reinterpret help after the argument terminator', async () => {
  expect(await tryPrintFamilyHelp(['provider', '--', '--help'])).toBe(false);
});

it.each([
  ['mcp', '--arg', '--help'], ['mcp', '--arg', '-h'], ['mcp', '--arg=--help'], ['bridge', '--arg', '--help'],
])(
  'leaves a child help operand in %s server arguments (%j)',
  async (root, ...operand) => {
    expect(await tryPrintFamilyHelp([root, 'servers', 'add', ...operand])).toBe(false);
  },
);

it('still handles standalone MCP server add help after a child help operand', async () => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp(['mcp', 'servers', 'add', '--arg', '-h', '--help'])).toBe(true);
    expect(output.logs.join('\n')).toContain('mcp servers add');
  } finally { output.restore(); }
});

it.each([
  ['send', 'session-1', 'help'],
  ['session', 'send', 'session-1', 'help'],
  ['session', 'title', 'session-1', 'help'],
  ['send', 'help'],
  ['spawn', 'help'],
  ['resume', 'help'],
  ['attach', 'help'],
  ['service', 'help'],
  ['completion', 'help'],
])('does not reinterpret positional help bytes in %j', async (...args) => {
  expect(await tryPrintFamilyHelp(args)).toBe(false);
});

it.each(['auth', 'provider', 'profile', 'agents', 'session', 'teams', 'browser'])('retains the %s family help subcommand', async (root) => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp([root, 'help'])).toBe(true);
    expect([...output.logs, ...output.stdoutChunks].join('\n')).not.toBe('');
  } finally { output.restore(); }
});

it.each([
  ['attach', 'happier attach\nhappier attach <session-id-or-prefix>\n\nAttaches a terminal to a running session on this computer.\n\nFor a session on the built-in terminal host, press Ctrl-] to detach;\nthe session keeps running.'],
  ['resume', 'happier resume [<session-id-or-prefix> [--background]]\n\nAttaches to a running session, or resumes a stopped session when supported.\nUse --background with a session ID or prefix to resume through the daemon.'],
])('preserves the existing dedicated %s help bytes', async (root, expected) => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp([root, '--help'])).toBe(true);
    expect(output.logs.join('\n')).toBe(expected);
  } finally { output.restore(); }
});

it.each([
  [['list'], 'session_list'],
  [['ls'], 'session_list'],
  [['send'], 'session_send'],
  [['stop'], 'session_stop'],
  [['wait'], 'wait'],
  [['session', 'wait'], 'session_wait'],
  [['session', 'run', 'send'], 'session_run_send'],
  [['session', 'status'], 'session_status'],
])('preserves the published JSON envelope for %j', async (path, kind) => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp([...path, '--help', '--json'])).toBe(true);
    expect(JSON.parse(output.stdoutChunks.join(''))).toMatchObject({ v: 1, ok: true, kind, data: { help: expect.any(String) } });
  } finally { output.restore(); }
});

it.each([false, true])('shows the local Team logo file option in top-level help (JSON=%s)', async (json) => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp(['teams', 'logo', 'set', '--help', ...(json ? ['--json'] : [])])).toBe(true);
    const help = json ? JSON.parse(output.stdoutChunks.join('')).data.help : output.logs.join('\n');
    expect(help).toContain('--image-file <path>');
  } finally { output.restore(); }
});

it.each([
  [['auth', 'api-tokens', '--help'], 'Usage: happier auth api-tokens'],
  [['auth', 'security', 'get', '--help'], 'Usage: happier auth security get'],
  [['mcp', 'serve', '--help'], 'happier mcp serve [--session <session-id>]'],
  [['browser', 'sandbox', 'install', '--help'], 'executable-scoped AppArmor'],
  [['relay', 'host', 'install', '--help'], 'Host a Home for several people (advanced)'],
  [['session', 'create', '--help'], 'happier session create'],
  [['plugins', 'settings', '--help', '--json'], '"kind":"plugins.settings"'],
  [['teams', '--help'], 'Action-backed teams commands'],
])('retains dedicated or compiled nested help for %j', async (args, expected) => {
  const output = captureConsoleLogAndMuteStdout();
  try {
    expect(await tryPrintFamilyHelp(args)).toBe(true);
    expect([...output.logs, ...output.stdoutChunks].join('\n').replaceAll(' ', '')).toContain(expected.replaceAll(' ', ''));
  } finally { output.restore(); }
});


it('serves default-agent and multi-word bundled-agent help on the fast declaration path while failing closed on non-help flags and reserved roots', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'happier-family-help-agent-'));
  const binDir = join(dir, 'bin');
  const homeDir = join(dir, 'home');
  const argsFile = join(dir, 'claude-args.txt');
  await mkdir(binDir, { recursive: true });
  await mkdir(homeDir, { recursive: true });
  const stubPath = join(binDir, 'claude');
  await writeFile(stubPath, `#!/bin/sh\nprintf "%s" "$*" > "${argsFile}"\n`, 'utf8');
  await chmod(stubPath, 0o755);

  const prevPath = process.env.PATH;
  const prevHome = process.env.HAPPIER_HOME_DIR;
  vi.stubEnv('PATH', `${binDir}:${prevPath ?? ''}`);
  vi.stubEnv('HAPPIER_HOME_DIR', homeDir);
  try {
    for (const [args, expectedForwarded] of [
      [['plugin', '--help'], 'plugin --help'],
      [['workspace', '--help'], 'workspace --help'],
      [['claude', 'plugin', '--help'], 'plugin --help'],
    ] as const) {
      const output = captureConsoleLogAndMuteStdout();
      try {
        expect(await tryPrintFamilyHelp([...args])).toBe(true);
        const text = [...output.logs, ...output.stdoutChunks].join('\n');
        expect(text).toContain('Happier session options:');
        expect(text).toContain('happier claude [options]');
      } finally {
        output.restore();
      }
      expect(await readFile(argsFile, 'utf8')).toBe(expectedForwarded);
    }

    // Non-help flags, bare help on unregistered roots, and handler-only reserved static roots must fail closed.
    for (const failClosedArgs of [
      ['plugin', '--help', '--json'],
      ['claude', '--model', 'sonnet', '--help'],
      ['plugin', 'help'],
      ['agent-launch', '--help'],
      ['session-host', '--help'],
    ]) {
      expect(await tryPrintFamilyHelp(failClosedArgs)).toBe(false);
    }
  } finally {
    vi.unstubAllEnvs();
    if (prevPath !== undefined) process.env.PATH = prevPath;
    if (prevHome !== undefined) process.env.HAPPIER_HOME_DIR = prevHome;
    await rm(dir, { recursive: true, force: true });
  }
});
