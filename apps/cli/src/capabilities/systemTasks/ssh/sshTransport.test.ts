import { describe, expect, it } from 'vitest';

import {
  buildSshCommand,
  SshKnownHostsStore,
} from './sshTransport';

describe('buildSshCommand', () => {
  it.each([
    { label: 'padded', password: '  fixture-ssh  ' },
    { label: 'spaces only', password: '   ' },
    { label: 'empty', password: '' },
  ])('handles a $label password at the askpass boundary', ({ password }) => {
    const build = () => buildSshCommand({
      sshBin: 'ssh',
      target: 'dev@example.test',
      remoteCommand: ['true'],
      knownHostsPath: '/tmp/happier-known-hosts',
      auth: { mode: 'password', password },
      connectTimeoutSec: 15,
      serverAliveIntervalSec: 20,
      serverAliveCountMax: 2,
    });
    if (password === '') {
      expect(build).toThrow('password is required for password auth');
    } else {
      expect(build().env?.HAPPIER_SSH_PASSWORD).toBe(password);
    }
  });

  it('builds strict ssh invocations with an isolated known_hosts file and selected identity', () => {
    expect(buildSshCommand({
      sshBin: 'ssh',
      target: 'dev@example.test',
      remoteCommand: ['bash', '-lc', 'echo ok'],
      sshConfigFile: '/tmp/lima-ssh.config',
      knownHostsPath: '/tmp/happier-known-hosts',
      auth: { mode: 'agent' },
      connectTimeoutSec: 15,
      serverAliveIntervalSec: 20,
      serverAliveCountMax: 2,
    })).toEqual({
      command: 'ssh',
      args: [
        '-F', '/tmp/lima-ssh.config',
        '-o', 'BatchMode=yes',
        '-o', 'LogLevel=ERROR',
        '-o', 'ConnectTimeout=15',
        '-o', 'ServerAliveInterval=20',
        '-o', 'ServerAliveCountMax=2',
        '-o', 'GlobalKnownHostsFile=/dev/null',
        '-o', 'UserKnownHostsFile=/tmp/happier-known-hosts',
        '-o', 'StrictHostKeyChecking=yes',
        'dev@example.test',
        'bash',
        '-lc',
        'echo ok',
      ],
      redactedLabel: 'ssh dev@example.test bash -lc …',
    });

    expect(buildSshCommand({
      sshBin: 'ssh',
      target: 'dev@example.test',
      remoteCommand: ['uname', '-s'],
      sshConfigFile: '/tmp/lima-ssh.config',
      knownHostsPath: '/tmp/happier-known-hosts',
      auth: { mode: 'keyFile', privateKeyPath: '/Users/alex/.ssh/id_ed25519' },
      connectTimeoutSec: 15,
      serverAliveIntervalSec: 20,
      serverAliveCountMax: 2,
    }).args).toContain('/Users/alex/.ssh/id_ed25519');
  });
});

describe('SshKnownHostsStore', () => {
  it('records trusted keys, detects mismatches, and forgets hosts deterministically', () => {
    const store = new SshKnownHostsStore({
      initialText: '',
    });

    expect(store.remember({
      host: 'example.test',
      keyType: 'ssh-ed25519',
      key: 'AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    })).toEqual({
      status: 'added',
      fingerprint: expect.stringMatching(/^SHA256:/),
    });

    expect(store.remember({
      host: 'example.test',
      keyType: 'ssh-ed25519',
      key: 'AAAAC3NzaC1lZDI1NTE5AAAAIBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
    })).toEqual({
      status: 'unchanged',
      fingerprint: expect.stringMatching(/^SHA256:/),
    });

    expect(store.remember({
      host: 'example.test',
      keyType: 'ssh-ed25519',
      key: 'AAAAC3NzaC1lZDI1NTE5AAAAICCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC',
    })).toEqual({
      status: 'mismatch',
      fingerprint: expect.stringMatching(/^SHA256:/),
      existingFingerprint: expect.stringMatching(/^SHA256:/),
    });

    store.forget('example.test');
    expect(store.toString()).toBe('');
  });
});
