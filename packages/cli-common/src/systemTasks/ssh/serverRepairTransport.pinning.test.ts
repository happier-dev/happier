import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { runServerRepairReboot } from './serverRepairTransport.js';

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn,
}));

it('gives OpenSSH only the daemon pin and repair identity, independent of host configuration', async () => {
  const child = new EventEmitter();
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => child.emit('close', 0, null));
    return child;
  });

  await runServerRepairReboot({
    address: 'repair.example.test',
    port: 2222,
    privateKey: 'fixture-private-key',
    trustedHostKey: '[repair.example.test]:2222 ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==',
  });

  const [command, args] = spawn.mock.lastCall ?? [];
  expect(command).toBe('ssh');
  expect(args).toEqual(expect.arrayContaining([
    'StrictHostKeyChecking=yes',
    'GlobalKnownHostsFile=/dev/null',
    expect.stringMatching(/^UserKnownHostsFile=.+[/\\]known_hosts$/),
    'IdentitiesOnly=yes',
    'IdentityAgent=none',
  ]));
  expect(args?.slice(-2)).toEqual(['happier-repair@repair.example.test', 'reboot']);
  const configOption = args?.indexOf('-F') ?? -1;
  expect(configOption).toBeGreaterThanOrEqual(0);
  expect(args?.[configOption + 1]).toBe('none');
});

it('preserves a changed host key as a typed refusal and drops the native diagnostic', async () => {
  const child = Object.assign(new EventEmitter(), { stderr: new PassThrough() });
  const nativeDiagnostic = 'REMOTE HOST IDENTIFICATION HAS CHANGED! Offending key for private.example';
  spawn.mockImplementationOnce(() => {
    queueMicrotask(() => {
      child.stderr.write(nativeDiagnostic);
      child.emit('close', 255, null);
    });
    return child;
  });

  const result = runServerRepairReboot({
    address: 'repair.example.test',
    privateKey: 'fixture-private-key',
    trustedHostKey: 'repair.example.test ssh-ed25519 Zml4dHVyZS1ob3N0LWtleQ==',
  });
  await expect(result).rejects.toMatchObject({ code: 'ssh_host_key_changed' });
  await expect(result).rejects.not.toThrow(nativeDiagnostic);
});
