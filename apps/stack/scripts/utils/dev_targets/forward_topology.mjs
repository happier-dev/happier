import { readlinkSync } from 'node:fs';
import { readProcessHostIdentitySync } from '@happier-dev/cli-common/processInstance';
import { posixQuote } from './remote_commands.mjs';

export async function observeSharedLoopback({ target, sshArgs, env }, runProcess) {
  if (process.platform !== 'linux' || target.platform !== 'posix') return false;
  const bootId = readProcessHostIdentitySync()?.bootId;
  let namespace;
  try { namespace = readlinkSync('/proc/self/ns/net'); } catch { return false; }
  if (!bootId) return false;
  // A host name, account, or SSH address says nothing about loopback scope.
  // Ask the worker to prove it is on this boot and in this network namespace.
  const witness = 'HSTACK_SHARED_LOOPBACK';
  const probe = [
    'IFS= read -r hstack_boot < /proc/sys/kernel/random/boot_id',
    `[ "$hstack_boot" = ${posixQuote(bootId)} ]`,
    `[ "$(readlink /proc/self/ns/net)" = ${posixQuote(namespace)} ]`,
    `printf '%s\\n' ${posixQuote(witness)}`,
  ].join(' && ');
  try {
    const observation = await runProcess({
      label: `remote:${target.name}`, command: 'ssh',
      args: [...sshArgs, '-o', 'BatchMode=yes', target.ssh, probe], env,
    });
    return observation?.code === 0 && observation.out?.trim() === witness;
  } catch {
    // Only positive evidence can replace an SSH route.
    return false;
  }
}
