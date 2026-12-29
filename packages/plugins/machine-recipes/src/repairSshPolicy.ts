import { Buffer } from 'node:buffer';

import { MANAGED_SSH_REPAIR_USERNAME } from './repairAccess.js';

export const REPAIR_HOME = '/var/lib/happier-ssh-repair';
export const REPAIR_KEY_PATH = `${REPAIR_HOME}/.ssh/authorized_keys`;

export type EffectiveRepairSshPolicy = Readonly<{
  options: ReadonlyMap<string, readonly string[]>;
  hasMatch: boolean;
}>;

export type UnsupportedRepairSshPolicy = 'accept_env' | 'match' | 'force_command' | 'allow_users'
  | 'authentication' | 'authorized_keys_file' | 'host_key';

export function readRepairPublicKey(value: string): string | null {
  const match = /^ssh-ed25519 ([A-Za-z0-9+/]{68})(?![\s\S])/.exec(value);
  if (!match) return null;
  const key = Buffer.from(match[1]!, 'base64');
  if (key.length !== 51 || key.readUInt32BE(0) !== 11
    || !key.subarray(4, 15).equals(Buffer.from('ssh-ed25519')) || key.readUInt32BE(15) !== 32) return null;
  return value;
}

export function repairPolicyValues(policy: EffectiveRepairSshPolicy, name: string): readonly string[] {
  return policy.options.get(name) ?? [];
}

export function unsupportedRepairSshPolicy(policy: EffectiveRepairSshPolicy): UnsupportedRepairSshPolicy | null {
  const values = (name: string) => repairPolicyValues(policy, name).flatMap(value => value.split(/\s+/).filter(Boolean));
  const is = (name: string, value: string) => values(name).join(' ') === value;
  const disabledIfSupported = (name: string) => values(name).length === 0 || is(name, 'no');
  if (policy.hasMatch) return 'match';
  const acceptedClientEnvironment = ['LANG', 'LC_*', 'COLORTERM', 'NO_COLOR'];
  if (values('acceptenv').some(pattern => !acceptedClientEnvironment.includes(pattern))) return 'accept_env';
  if (!is('forcecommand', 'none')) return 'force_command';

  const allowUsers = values('allowusers');
  const denyUsers = values('denyusers');
  const allowGroups = values('allowgroups');
  const denyGroups = values('denygroups');
  // The account's only group is its homonymous private group. An exact permit
  // proves all addresses; any unknown deny pattern could override that permit.
  const couldDeny = (entry: string) => !/^[a-zA-Z0-9_.-]+$/.test(entry) || entry === MANAGED_SSH_REPAIR_USERNAME;
  if ((allowUsers.length && !allowUsers.includes(MANAGED_SSH_REPAIR_USERNAME)) || denyUsers.some(couldDeny)
    || (allowGroups.length && !allowGroups.includes(MANAGED_SSH_REPAIR_USERNAME)) || denyGroups.some(couldDeny)) return 'allow_users';

  if (!is('authorizedkeyscommand', 'none') || !is('trustedusercakeys', 'none')
    || !is('hostbasedauthentication', 'no') || !disabledIfSupported('gssapiauthentication')
    || !disabledIfSupported('kerberosauthentication') || !is('permituserenvironment', 'no')
    || !is('pubkeyauthentication', 'yes') || !is('usepam', 'yes') || !is('chrootdirectory', 'none')
    || !values('pubkeyacceptedalgorithms').join(',').split(',').includes('ssh-ed25519')
    || !(is('authenticationmethods', 'publickey') || (is('authenticationmethods', 'any')
      && is('passwordauthentication', 'no') && is('kbdinteractiveauthentication', 'no')))) return 'authentication';

  const authorizedKeysNames = values('authorizedkeysfile').map(path => {
    if (path.startsWith('%h/')) return path.slice(3);
    if (path.startsWith(`${REPAIR_HOME}/`)) return path.slice(REPAIR_HOME.length + 1);
    return path;
  });
  if (!authorizedKeysNames.includes('.ssh/authorized_keys') || authorizedKeysNames.some(path =>
    path !== '.ssh/authorized_keys' && path !== '.ssh/authorized_keys2')) return 'authorized_keys_file';
  if (!values('hostkeyalgorithms').join(',').split(',').includes('ssh-ed25519')) return 'host_key';
  return null;
}
