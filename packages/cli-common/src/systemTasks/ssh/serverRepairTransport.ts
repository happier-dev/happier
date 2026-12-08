import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { OpenSshExecutionError, runOpenSshRemoteCommand } from '../../ssh/openSshRunner.js';
import { parseSshKnownHostLine } from '../kinds/sshKnownHostLine.js';
import { sshCommandFailure } from './sshCommandFailure.js';

/** Use the daemon-observed host key and the dedicated repair identity for one reboot. */
export async function runServerRepairReboot(input: Readonly<{
  address: string;
  port?: number;
  privateKey: string;
  trustedHostKey: string;
  signal?: AbortSignal;
}>): Promise<Readonly<{ kind: 'dispatched'; cleanupFailure?: 'repair_key_cleanup_failed' }>> {
  const host = input.port && input.port !== 22 ? `[${input.address}]:${input.port}` : input.address;
  let trusted: ReturnType<typeof parseSshKnownHostLine>;
  try { trusted = parseSshKnownHostLine(input.trustedHostKey); }
  catch { trusted = null; }
  if (!input.address || input.address.trim() !== input.address || /^[\-@]/u.test(input.address)
    || /[\s\0@,]/u.test(input.address)
    || !trusted || trusted.host !== host || trusted.line !== input.trustedHostKey
    || !input.privateKey.trim()
    || input.port !== undefined && (!Number.isInteger(input.port) || input.port < 1 || input.port > 65535)) {
    throw new Error('Invalid repair SSH target or credential');
  }
  // The server image is Linux. Keep the unsealed key on tmpfs for this one
  // provider operation, then remove it even when SSH fails or is cancelled.
  const root = await mkdtemp(join(process.platform === 'linux' ? '/dev/shm' : tmpdir(), 'happier-repair-'));
  const keyPath = join(root, 'identity');
  const knownHostsPath = join(root, 'known_hosts');
  let dispatchError: unknown;
  let cleanupFailure: 'repair_key_cleanup_failed' | undefined;
  try {
    await writeFile(keyPath, input.privateKey, { mode: 0o600 });
    await chmod(keyPath, 0o600);
    await writeFile(knownHostsPath, `${trusted.line}\n`, { mode: 0o600 });
    await chmod(knownHostsPath, 0o600);
    await runOpenSshRemoteCommand({ target: `happier-repair@${input.address}`,
      ...(input.port ? { port: input.port } : {}),
      sshConfigFile: 'none',
      auth: { mode: 'keyFile', privateKeyPath: keyPath, identitiesOnly: true },
      knownHostsMode: 'app', knownHostsPath, remoteCommand: ['reboot'],
      ...(input.signal ? { signal: input.signal } : {}),
      includeStdoutInError: false,
    });
  } catch (error) {
    dispatchError = error instanceof OpenSshExecutionError && error.code === 'command_failed'
      ? sshCommandFailure(error)
      : error;
    throw dispatchError;
  } finally {
    try { await rm(root, { recursive: true, force: true }); }
    catch {
      cleanupFailure = 'repair_key_cleanup_failed';
      if (dispatchError instanceof Error) Object.defineProperty(dispatchError, 'cleanupFailure', { value: cleanupFailure });
    }
  }
  return cleanupFailure ? { kind: 'dispatched', cleanupFailure } : { kind: 'dispatched' };
}
