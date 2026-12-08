import { readFile, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { beforeEach, expect, it, vi } from 'vitest';
import { runOpenSshRemoteCommand } from '../../ssh/openSshRunner.js';
import { runServerRepairReboot } from './serverRepairTransport.js';

vi.mock('node:fs/promises', async (original) => ({
  ...await original<typeof import('node:fs/promises')>(),
  rm: vi.fn((await original<typeof import('node:fs/promises')>()).rm),
}));
vi.mock('../../ssh/openSshRunner.js', async (original) => ({
  ...await original<typeof import('../../ssh/openSshRunner.js')>(),
  runOpenSshRemoteCommand: vi.fn(),
}));
const ssh = vi.mocked(runOpenSshRemoteCommand);
const trustedHostKey = 'host.example ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==';

beforeEach(() => { ssh.mockReset(); });

it('uses only the pinned repair key for the fixed reboot command and removes it afterward', async () => {
  let keyPath = '';
  let knownHostsPath = '';
  ssh.mockImplementation(async request => {
    expect(request.target).toBe('happier-repair@host.example');
    expect(request.remoteCommand).toEqual(['reboot']);
    expect(request.knownHostsMode).toBe('app');
    expect(request.auth).toMatchObject({ mode: 'keyFile', identitiesOnly: true });
    if (request.auth.mode !== 'keyFile') throw new Error('Expected key-file authentication');
    keyPath = request.auth.privateKeyPath;
    knownHostsPath = request.knownHostsPath!;
    expect(await readFile(keyPath, 'utf8')).toBe('fixture-private-key');
    expect(await readFile(knownHostsPath, 'utf8')).toBe(`${trustedHostKey}\n`);
    return { status: 0, stdout: '', stderr: '' };
  });

  await runServerRepairReboot({ address: 'host.example', privateKey: 'fixture-private-key', trustedHostKey });
  expect(ssh).toHaveBeenCalledTimes(1);
  if (process.platform === 'linux') expect(keyPath.startsWith('/dev/shm/happier-repair-')).toBe(true);
  await expect(readFile(keyPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(knownHostsPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('removes the repair credential when SSH refuses the connection', async () => {
  let keyPath = '';
  let knownHostsPath = '';
  ssh.mockImplementation(async request => {
    if (request.auth.mode !== 'keyFile') throw new Error('Expected key-file authentication');
    keyPath = request.auth.privateKeyPath;
    knownHostsPath = request.knownHostsPath!;
    throw new Error('SSH refused the connection');
  });

  await expect(runServerRepairReboot({ address: 'host.example', privateKey: 'fixture-private-key', trustedHostKey }))
    .rejects.toThrow('SSH refused the connection');
  await expect(readFile(keyPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(readFile(knownHostsPath, 'utf8')).rejects.toMatchObject({ code: 'ENOENT' });
});

it('retains the confirmed reboot when removing the staging directory fails', async () => {
  let directory = '';
  ssh.mockImplementation(async request => {
    if (request.auth.mode !== 'keyFile') throw new Error('Expected key-file authentication');
    directory = dirname(request.auth.privateKeyPath);
    return { status: 0, stdout: '', stderr: '' };
  });
  vi.mocked(rm).mockRejectedValueOnce(new Error('Private staging path could not be removed'));

  try {
    await expect(runServerRepairReboot({ address: 'host.example', privateKey: 'fixture-private-key', trustedHostKey }))
      .resolves.toEqual({ kind: 'dispatched', cleanupFailure: 'repair_key_cleanup_failed' });
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true });
  }
});

it('refuses a pin for another host before opening SSH', async () => {
  await expect(runServerRepairReboot({ address: 'host.example', privateKey: 'fixture-private-key',
    trustedHostKey: 'other.example ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==' }))
    .rejects.toThrow('Invalid repair SSH target or credential');
  expect(ssh).not.toHaveBeenCalled();
});
