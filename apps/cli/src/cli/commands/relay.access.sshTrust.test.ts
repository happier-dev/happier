import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { promptInput, promptSecret, remoteCommand, unreadableTrust } = vi.hoisted(() => ({
  promptInput: vi.fn<(message: string) => Promise<string>>(),
  promptSecret: vi.fn<(message: string) => Promise<string>>(),
  remoteCommand: vi.fn(async () => { throw new Error('Stopped at the SSH execution boundary'); }),
  unreadableTrust: { path: '' },
}));

vi.mock('node:fs', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs')>();
  return {
    ...actual,
    readFileSync: (...args: Parameters<typeof actual.readFileSync>) => {
      if (String(args[0]) === unreadableTrust.path) throw Object.assign(new Error('Read refused'), { code: 'EACCES' });
      return actual.readFileSync(...args);
    },
  };
});

vi.mock('@/terminal/prompts/promptInput', async importOriginal => ({
  ...await importOriginal<typeof import('@/terminal/prompts/promptInput')>(),
  isInteractiveTerminal: () => true,
  promptInput,
}));
vi.mock('@/terminal/prompts/promptSecret', () => ({ promptSecret }));
vi.mock('node:child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return {
    ...actual,
    spawn: (...args: Parameters<typeof import('node:child_process').spawn>) => {
      expect(args[0]).toBe('ssh');
      expect(args[1]).toContain('-G');
      const target = args[1]?.at(-1)?.split('@').at(-1);
      const host = target === 'home-alias' ? 'home.example.test' : target;
      const stdout = `hostname ${host}\nport 22\n`;
      return actual.spawn(process.execPath, ['-e', `process.stdout.write(${JSON.stringify(stdout)})`]);
    },
    spawnSync: (command: string, args: readonly string[]) => {
      if (command !== 'ssh-keyscan') throw new Error('Unexpected process');
      return { status: 0, stdout: `${args.at(-1)} ssh-ed25519 AAAATEST\n`, stderr: '' };
    },
  };
});
vi.mock('@happier-dev/cli-common/ssh', async importOriginal => ({
  ...await importOriginal<typeof import('@happier-dev/cli-common/ssh')>(),
  runOpenSshRemoteCommand: remoteCommand,
}));

import { runRelayAccessSubcommand } from './relay/access';
import { runRelayHostSubcommand } from './relay/host';

beforeEach(() => vi.clearAllMocks());

it('reuses saved relay access trust for a hostname from default SSH configuration', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-relay-alias-trust-'));
  const path = join(root, 'known_hosts');
  const saved = 'home.example.test ssh-ed25519 AAAATEST\n';
  await writeFile(path, saved);
  promptInput.mockRejectedValue(new Error('Unexpected SSH trust prompt'));
  try {
    await expect(runRelayAccessSubcommand([
      'status', '--ssh', 'dev@home-alias', '--ssh-auth', 'agent', '--known-hosts-path', path,
    ])).rejects.toThrow('Stopped at the SSH execution boundary');
    expect(await readFile(path, 'utf8')).toBe(saved);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ['access', runRelayAccessSubcommand],
  ['host', runRelayHostSubcommand],
] as const)('seeds explicit relay %s trust while retaining other saved hosts', async (_kind, run) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-relay-access-trust-'));
  const path = join(root, 'known_hosts');
  const original = 'retained.test ssh-ed25519 AAAARETAINED\r\n';
  const approved = 'example.test ssh-ed25519 AAAATEST';
  await writeFile(path, original);
  try {
    await expect(run([
      'status', '--ssh', 'dev@example.test', ...(_kind === 'access' ? ['--ssh-auth', 'agent'] : []), '--known-hosts-path', path,
      '--trusted-host-key', approved,
    ])).rejects.toThrow('Stopped at the SSH execution boundary');
    expect(await readFile(path, 'utf8')).toBe(`${original}${approved}\r\n`);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each([
  ['access', runRelayAccessSubcommand],
  ['host', runRelayHostSubcommand],
] as const)('preserves unreadable saved trust when seeding an explicit relay %s host key', async (_kind, run) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-relay-access-trust-'));
  const path = join(root, 'known_hosts');
  const original = 'retained.test ssh-ed25519 AAAARETAINED\n';
  await writeFile(path, original);
  unreadableTrust.path = path;
  try {
    const outcome = await run([
      'status', '--ssh', 'dev@example.test', ...(_kind === 'access' ? ['--ssh-auth', 'agent'] : []), '--known-hosts-path', path,
      '--trusted-host-key', 'example.test ssh-ed25519 AAAATEST',
    ]).then(() => null, (error: unknown) => error);
    expect(await readFile(path, 'utf8')).toBe(original);
    expect(outcome).toMatchObject({ code: 'EACCES' });
  } finally {
    unreadableTrust.path = '';
    await rm(root, { recursive: true, force: true });
  }
});

it('merges overlapping relay access approvals with the latest real known_hosts contents', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-relay-access-trust-'));
  const path = join(root, 'known_hosts');
  const retained = 'retained.test ssh-ed25519 AAAARETAINED';
  await writeFile(path, `${retained}\r\n`, 'utf8');
  const answers: Array<() => void> = [];
  promptInput.mockImplementation(() => new Promise(resolve => answers.push(() => resolve('yes'))));
  const attempts = ['a.test', 'b.test'].map(host => runRelayAccessSubcommand([
    'status', '--ssh', `dev@${host}`, '--ssh-auth', 'agent', '--known-hosts-path', path,
  ]).then(() => null, (error: unknown) => error));
  try {
    await vi.waitFor(() => expect(answers).toHaveLength(2));
    answers[0]!();
    expect(await attempts[0]).toBeInstanceOf(Error);
    answers[1]!();
    expect(await attempts[1]).toBeInstanceOf(Error);
    const persisted = await readFile(path, 'utf8');
    expect(persisted).toContain(retained);
    expect(persisted).toContain('a.test ssh-ed25519 AAAATEST');
    expect(persisted).toContain('b.test ssh-ed25519 AAAATEST');
    expect(remoteCommand).toHaveBeenCalledTimes(2);
  } finally {
    for (const answer of answers) answer();
    await Promise.all(attempts);
    await rm(root, { recursive: true, force: true });
  }
});

describe.each(['status', 'configure', 'disable'] as const)('SSH password for relay access %s', command => {
  it.each([
    { label: 'padded environment', env: '  fixture-ssh  ', answer: '' },
    { label: 'spaces-only environment', env: '   ', answer: '' },
    { label: 'padded prompt', env: '', answer: '  fixture-ssh  ' },
    { label: 'spaces-only prompt', env: '', answer: '   ' },
    { label: 'empty prompt', env: '', answer: '' },
  ])('passes $label input to the SSH execution boundary', async ({ env, answer }) => {
    const root = await mkdtemp(join(tmpdir(), 'happier-relay-password-'));
    const path = join(root, 'known_hosts');
    await writeFile(path, 'example.test ssh-ed25519 AAAATEST\n');
    vi.stubEnv('HAPPIER_SSH_PASSWORD', env);
    promptSecret.mockResolvedValue(answer);
    try {
      await expect(runRelayAccessSubcommand([
        command, '--ssh', 'dev@example.test', '--ssh-auth', 'password', '--known-hosts-path', path,
        ...(command === 'configure' ? ['--provider', 'lan', '--url', 'https://relay.example.test'] : []),
        ...(command === 'disable' ? ['--yes'] : []),
      ])).rejects.toThrow('Stopped at the SSH execution boundary');
      expect(remoteCommand).toHaveBeenCalledWith(expect.objectContaining({
        auth: { mode: 'password', password: env || answer },
      }));
      if (env) expect(promptSecret).not.toHaveBeenCalled();
      else expect(promptSecret).toHaveBeenCalledOnce();
    } finally {
      vi.unstubAllEnvs();
      await rm(root, { recursive: true, force: true });
    }
  });
});
