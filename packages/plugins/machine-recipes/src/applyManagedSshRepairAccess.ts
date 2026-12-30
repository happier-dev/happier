import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access, chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

import { MANAGED_SSH_REPAIR_USERNAME, REPAIR_COMMAND_HEADER, REPAIR_COMMAND_PATH, REPAIR_COMMANDS, readRepairService, renderRepairCommand } from './repairAccess.js';
import { REPAIR_HOME, REPAIR_KEY_PATH, readRepairPublicKey, repairPolicyValues, unsupportedRepairSshPolicy, type EffectiveRepairSshPolicy, type UnsupportedRepairSshPolicy } from './repairSshPolicy.js';

const sudoPath = '/usr/bin/sudo';
const visudoPath = '/usr/sbin/visudo';
const sudoersPath = '/etc/sudoers.d/happier-ssh-repair';
const sudoersPrefix = `${MANAGED_SSH_REPAIR_USERNAME} ALL=(root) NOPASSWD: NOSETENV: `;
const sudoersCommands = REPAIR_COMMANDS.map(command => `${REPAIR_COMMAND_PATH} ${command}`);
const sudoers = `${sudoersPrefix}${sudoersCommands.join(', ')}\n`;
const keyPrefix = `restrict,command="${REPAIR_COMMAND_PATH}" `;
const execute = promisify(execFile);

export type ManagedSshRepairAccessRequest = Readonly<
  { kind: 'install'; repairPublicKey: string } | { kind: 'remove' }
>;

export type ManagedSshRepairAccessResult =
  | { status: 'installed'; hostPublicKey: string }
  | { status: 'removed' }
  | { status: 'refused'; reason: 'unsupported_sshd_configuration'; detail: ManagedSshRepairSshPolicyRefusal }
  | { status: 'refused'; reason: OtherRefusal };

export type ManagedSshRepairSshPolicyRefusal = UnsupportedRepairSshPolicy | 'probe_failed';
type OtherRefusal = 'invalid_repair_public_key' | 'unsupported_repair_service'
  | 'sudo_unavailable' | 'repair_access_conflict' | 'repair_access_apply_failed';
type NativeRepairContext = Readonly<{
  readEffectiveSshPolicy: () => Promise<EffectiveRepairSshPolicy>;
  manualBrokerInstall?: Readonly<{ daemonPid?: number }>;
  readHostFile?: (path: string) => Promise<string>;
  signal?: AbortSignal;
}>;

const refused = (reason: OtherRefusal): ManagedSshRepairAccessResult => ({ status: 'refused', reason });
const unsupportedSshPolicy = (detail: ManagedSshRepairSshPolicyRefusal): ManagedSshRepairAccessResult =>
  ({ status: 'refused', reason: 'unsupported_sshd_configuration', detail });

class AccessConflict extends Error {}

function missing(error: unknown): boolean {
  return error instanceof Error && 'code' in error && error.code === 'ENOENT';
}

function isManagedSudoers(content: string): boolean {
  return content.trimEnd().split('\n').every(line => line.startsWith(sudoersPrefix)
    && line.slice(sudoersPrefix.length).split(', ').every(command => sudoersCommands.includes(command)));
}

async function nativeStat(path: string) {
  try { return await lstat(path); } catch (error) {
    if (!missing(error)) throw error;
    return null;
  }
}

async function checkedDirectory(path: string, optional = false): Promise<boolean> {
  const entry = await nativeStat(path);
  if (!entry && optional) return false;
  if (!entry?.isDirectory() || entry.uid !== 0 || (entry.mode & 0o022) !== 0) throw new AccessConflict();
  return true;
}

async function readOwnedFile(path: string, mode: number): Promise<string | null> {
  const entry = await nativeStat(path);
  if (!entry) return null;
  if (!entry.isFile() || entry.uid !== 0 || entry.gid !== 0 || (entry.mode & 0o7777) !== mode) throw new AccessConflict();
  return readFile(path, 'utf8');
}

async function writeAtomically(path: string, content: string, mode: number, validate?: (candidate: string) => Promise<void>): Promise<void> {
  const staging = await mkdtemp(join(dirname(path), '.happier-ssh-repair-'));
  const candidate = join(staging, 'candidate');
  try {
    await writeFile(candidate, content, { flag: 'wx', mode });
    await chmod(candidate, mode);
    await validate?.(candidate);
    await rename(candidate, path);
  } finally {
    try { await unlink(candidate); } catch { /* The candidate was published or creation failed. */ }
    try { await rmdir(staging); } catch { /* The effect's result survives staging cleanup. */ }
  }
}

async function readSshHostPublicKey(policy: EffectiveRepairSshPolicy): Promise<string | null> {
  for (const hostKey of repairPolicyValues(policy, 'hostkey')) {
    if (!isAbsolute(hostKey)) continue;
    try {
      const publicPath = `${hostKey}.pub`;
      const entry = await nativeStat(publicPath);
      if (!entry?.isFile() || entry.uid !== 0 || (entry.mode & 0o022) !== 0) continue;
      const publicLine = await readFile(publicPath, 'utf8');
      const bare = /^ssh-ed25519 [A-Za-z0-9+/]{68}(?=[ \t\r\n]|$)/.exec(publicLine)?.[0];
      if (bare && readRepairPublicKey(bare)) return bare;
    } catch (error) {
      if (!missing(error)) throw error;
    }
  }
  return null;
}

/** Administrator-approved transition. The caller supplies only the admitted key. */
export function applyManagedSshRepairAccess(
  request: Extract<ManagedSshRepairAccessRequest, { kind: 'remove' }>,
): Promise<ManagedSshRepairAccessResult>;
export function applyManagedSshRepairAccess(
  request: ManagedSshRepairAccessRequest,
  context: NativeRepairContext,
): Promise<ManagedSshRepairAccessResult>;
export async function applyManagedSshRepairAccess(
  request: ManagedSshRepairAccessRequest,
  context?: NativeRepairContext,
): Promise<ManagedSshRepairAccessResult> {
  if (process.platform !== 'linux' || process.getuid?.() !== 0) return refused('repair_access_apply_failed');

  const run = async (executable: string, args: string[]) => (await execute(executable, args, {
    env: { LC_ALL: 'C', PATH: '/usr/sbin:/usr/bin:/sbin:/bin' }, signal: context?.signal,
  })).stdout.trimEnd();
  const getEntry = async (database: 'passwd' | 'group', name: string) => {
    try { return (await run('/usr/bin/getent', [database, name])).split(':'); } catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 2) return null;
      throw error;
    }
  };

  let command: string | null = null;
  let hostPublicKey: string | null = null;
  let publicKey: string | null = null;
  if (request.kind === 'install') {
    if (!context) return unsupportedSshPolicy('probe_failed');
    publicKey = readRepairPublicKey(request.repairPublicKey);
    if (!publicKey) return refused('invalid_repair_public_key');
    try {
      await access(sudoPath, constants.X_OK);
      await access(visudoPath, constants.X_OK);
    } catch (error) {
      return refused(missing(error) ? 'sudo_unavailable' : 'repair_access_apply_failed');
    }
    try {
      if (!context.manualBrokerInstall || context.manualBrokerInstall.daemonPid !== undefined) {
        const service = await readRepairService(context.manualBrokerInstall?.daemonPid ?? process.pid,
          context.readHostFile ?? (path => readFile(path, 'utf8')), uid => getEntry('passwd', uid));
        if (!service) return refused('unsupported_repair_service');
        command = renderRepairCommand(service);
      }
    } catch { return refused('unsupported_repair_service'); }
    try {
      const policy = await context.readEffectiveSshPolicy();
      const unsupported = unsupportedRepairSshPolicy(policy);
      if (unsupported) return unsupportedSshPolicy(unsupported);
      hostPublicKey = await readSshHostPublicKey(policy);
      if (!hostPublicKey) return unsupportedSshPolicy('host_key');
    } catch { return unsupportedSshPolicy('probe_failed'); }
  }

  try {
    for (const path of ['/etc', '/var', '/var/lib', '/usr', '/usr/local']) await checkedDirectory(path);
    const hadSudoersDirectory = await checkedDirectory(dirname(sudoersPath), request.kind === 'remove');
    const hadCommandDirectory = await checkedDirectory(dirname(REPAIR_COMMAND_PATH), true);
    const hadHome = await checkedDirectory(REPAIR_HOME, true);
    const hadSshDirectory = hadHome && await checkedDirectory(`${REPAIR_HOME}/.ssh`, true);
    const oldCommand = hadCommandDirectory ? await readOwnedFile(REPAIR_COMMAND_PATH, 0o755) : null;
    const oldSudoers = hadSudoersDirectory ? await readOwnedFile(sudoersPath, 0o440) : null;
    const oldKey = hadSshDirectory ? await readOwnedFile(REPAIR_KEY_PATH, 0o644) : null;
    const account = await getEntry('passwd', MANAGED_SSH_REPAIR_USERNAME);
    const group = await getEntry('group', MANAGED_SSH_REPAIR_USERNAME);
    const managedKeys = oldKey?.endsWith('\n') ? oldKey.slice(0, -1).split('\n').map(line =>
      line.startsWith(keyPrefix) ? readRepairPublicKey(line.slice(keyPrefix.length)) : null) : [];
    const checkedKeys = managedKeys.filter((key): key is string => key !== null);
    if ((oldCommand !== null && !oldCommand.startsWith(REPAIR_COMMAND_HEADER))
      || (oldSudoers !== null && !isManagedSudoers(oldSudoers)) || (oldKey !== null && (checkedKeys.length === 0 || checkedKeys.length !== managedKeys.length))
      || (hadSshDirectory && await nativeStat(`${REPAIR_HOME}/.ssh/authorized_keys2`))) throw new AccessConflict();
    if (account) {
      const [name, , uid, gid, , home, shell] = account;
      const [groupName, , groupId, members] = group ?? [];
      if (name !== MANAGED_SSH_REPAIR_USERNAME || !uid || !/^[1-9]\d*$/.test(uid)
        || home !== REPAIR_HOME || shell !== REPAIR_COMMAND_PATH || groupName !== name
        || !gid || !/^[1-9]\d*$/.test(gid) || gid !== groupId || members || !oldCommand
        || (await run('/usr/bin/id', ['-G', '--', name])) !== gid
        || !['L', 'LK'].includes((await run('/usr/bin/passwd', ['-S', name])).split(/\s+/)[1] ?? '')) throw new AccessConflict();
    } else if (group || oldKey) throw new AccessConflict();

    context?.signal?.throwIfAborted();
    if (request.kind === 'remove') {
      if ((hadHome && (await readdir(REPAIR_HOME)).some(name => name !== '.ssh'))
          || (hadSshDirectory && (await readdir(dirname(REPAIR_KEY_PATH))).some(name => name !== 'authorized_keys'))) {
        throw new AccessConflict();
      }
      if (oldKey) await unlink(REPAIR_KEY_PATH);
      if (account) {
        try {
          await run('/usr/sbin/userdel', [MANAGED_SSH_REPAIR_USERNAME]);
        } catch (error) {
          // Ubuntu PAM can keep this restricted account's user manager alive after
          // SSH closes. The key is withdrawn; stop only that manager before retrying
          // the normal deletion, which still refuses a live login session.
          if (!(error instanceof Error && 'code' in error && error.code === 8)) throw error;
          await run('/usr/bin/systemctl', ['--system', '--no-ask-password', 'stop', `user@${account[2]}.service`]);
          await run('/usr/sbin/userdel', [MANAGED_SSH_REPAIR_USERNAME]);
        }
      }
      if (oldSudoers) await unlink(sudoersPath);
      if (hadSshDirectory) await rmdir(dirname(REPAIR_KEY_PATH));
      if (hadHome) await rmdir(REPAIR_HOME);
      if (oldCommand) await unlink(REPAIR_COMMAND_PATH);
      return { status: 'removed' };
    }

    // Publish the key only after the fixed shell, locked UID, and exact sudo rule exist.
    if (!command && context?.manualBrokerInstall) command = oldCommand;
    if (!command || !hostPublicKey || !publicKey) return refused('unsupported_repair_service');
    if (!hadCommandDirectory) await mkdir(dirname(REPAIR_COMMAND_PATH), { mode: 0o755 });
    if (!oldCommand || oldCommand !== command) await writeAtomically(REPAIR_COMMAND_PATH, command, 0o755);
    if (!account) await run('/usr/sbin/useradd', ['--system', '--no-create-home', '--user-group',
      '--home-dir', REPAIR_HOME, '--shell', REPAIR_COMMAND_PATH, '--password', '!', MANAGED_SSH_REPAIR_USERNAME]);
    if (!hadHome) await mkdir(REPAIR_HOME, { mode: 0o755 });
    if (!hadSshDirectory) await mkdir(`${REPAIR_HOME}/.ssh`, { mode: 0o755 });
    if (oldSudoers !== sudoers) await writeAtomically(sudoersPath, sudoers, 0o440, async candidate => {
      await run(visudoPath, ['-c', '-q', '-f', candidate]);
    });
    for (const operation of REPAIR_COMMANDS) {
      await run(sudoPath, ['-n', '-l', '-U', MANAGED_SSH_REPAIR_USERNAME, '-u', 'root', '--', REPAIR_COMMAND_PATH, operation]);
    }
    context?.signal?.throwIfAborted();
    const keys = context?.manualBrokerInstall ? new Set([...checkedKeys, publicKey]) : new Set([publicKey]);
    const authorizedKeys = Array.from(keys, key => `${keyPrefix}${key}\n`).join('');
    if (oldKey !== authorizedKeys) await writeAtomically(REPAIR_KEY_PATH, authorizedKeys, 0o644);
    return { status: 'installed', hostPublicKey };
  } catch (error) {
    return refused(error instanceof AccessConflict ? 'repair_access_conflict' : 'repair_access_apply_failed');
  }
}
