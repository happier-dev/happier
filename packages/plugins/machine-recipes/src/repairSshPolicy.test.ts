import { Buffer } from 'node:buffer';
import { expect, it } from 'vitest';

import { readRepairPublicKey, unsupportedRepairSshPolicy } from './repairSshPolicy.js';

function effectiveOptions(overrides: Record<string, string[]> = {}) {
  return new Map(Object.entries({
    authenticationmethods: ['any'],
    authorizedkeyscommand: ['none'],
    authorizedkeysfile: ['.ssh/authorized_keys', '.ssh/authorized_keys2'],
    chrootdirectory: ['none'],
    forcecommand: ['none'],
    hostbasedauthentication: ['no'],
    hostkeyalgorithms: ['ssh-ed25519,ssh-rsa'],
    kbdinteractiveauthentication: ['no'],
    passwordauthentication: ['no'],
    permituserenvironment: ['no'],
    pubkeyacceptedalgorithms: ['ssh-ed25519,ssh-rsa'],
    pubkeyauthentication: ['yes'],
    trustedusercakeys: ['none'],
    usepam: ['yes'],
    ...overrides,
  }));
}

it('takes only a single bare, structurally valid Ed25519 public key', () => {
  const key = Buffer.concat([Buffer.of(0, 0, 0, 11), Buffer.from('ssh-ed25519'), Buffer.of(0, 0, 0, 32), Buffer.alloc(32, 7)]);
  const bare = `ssh-ed25519 ${key.toString('base64')}`;
  expect(readRepairPublicKey(bare)).toBe(bare);
  for (const invalid of [`${bare}\n`, `${bare} workstation`, `restrict ${bare}`, `\u0000${bare}`, `ssh-ed25519 ${Buffer.alloc(51).toString('base64')}`]) {
    expect(readRepairPublicKey(invalid) === null).toBe(true);
  }
});

it('refuses accepting client environments, Match, ForceCommand, and rules excluding the repair account', () => {
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions(), hasMatch: false })).toBe(null);
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ acceptenv: ['LANG LC_*', 'COLORTERM', 'NO_COLOR'] }), hasMatch: false })).toBe(null);
  for (const pattern of ['L*', '*', 'LC_ALL', 'PATH']) {
    expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ acceptenv: ['LANG LC_*', pattern] }), hasMatch: false })).toBe('accept_env');
  }
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ permituserenvironment: ['yes'] }), hasMatch: false })).toBe('authentication');
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions(), hasMatch: true })).toBe('match');
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ forcecommand: ['internal-sftp'] }), hasMatch: false })).toBe('force_command');
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ allowusers: ['admin@192.0.2.*'] }), hasMatch: false })).toBe('allow_users');
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ allowusers: ['admin', 'happier-repair'] }), hasMatch: false })).toBe(null);
});

it('recognizes paths under the owned home and refuses another authentication source', () => {
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ authorizedkeysfile: ['%h/.ssh/authorized_keys'] }), hasMatch: false })).toBe(null);
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ authorizedkeysfile: ['/etc/ssh/keys/%u'] }), hasMatch: false })).toBe('authorized_keys_file');
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ authorizedkeyscommand: ['/usr/local/bin/keys'] }), hasMatch: false })).toBe('authentication');
  expect(unsupportedRepairSshPolicy({ options: effectiveOptions({ passwordauthentication: ['yes'] }), hasMatch: false })).toBe('authentication');
});
