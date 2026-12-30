import { execFile } from 'node:child_process';
import { randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { repoRootDir } from './paths';

const run = promisify(execFile);
export const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

// A plain Debian server: systemd, sshd and nothing of Happier.
const IMAGE_TAG = 'happier-own-server-e2e';
const IMAGE = `FROM node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be
ENV container=docker
RUN apt-get update && apt-get install -y --no-install-recommends acl ca-certificates dbus-user-session git iptables libatomic1 libpam-systemd openssh-server procps sudo systemd systemd-sysv \\
  && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* && systemctl enable ssh
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
`;

/** A network of its own for servers with a real sshd and systemd; `files` is what they see at /opt/journey. */
export async function createServerContainerNetwork(scratch: string, files: string) {
  const root = repoRootDir();
  // A checkout that borrows its foreign packages links to the installation they lie in.
  const packages = await realpath(join(root, 'node_modules', '.installed')).catch(() => root);
  const sourceMounts = [...new Set([root, packages])];
  const name = `happier-own-server-${process.pid}-${randomInt(1_000_000)}`;
  const subnet = `10.${randomInt(64, 250)}.${randomInt(250)}`;
  await mkdir(scratch, { recursive: true });
  await writeFile(join(scratch, 'Dockerfile'), IMAGE);
  await docker('build', '-q', '-t', IMAGE_TAG, '-f', join(scratch, 'Dockerfile'), scratch);
  await docker('network', 'create', '--subnet', `${subnet}.0/24`, '--gateway', `${subnet}.1`, name);
  return {
    subnet,
    /** Where the servers see this source and its packages, at the same paths as here. */
    sourceMounts,
    container: (id: number) => `${name}-${id}`,
    async start(id: number, address: string) {
      await docker('run', '-d', '--name', `${name}-${id}`, '--network', name, '--ip', address, '--privileged', '--cgroupns', 'private',
        '--tmpfs', '/run', '--tmpfs', '/run/lock',
        ...sourceMounts.flatMap(path => ['-v', `${path}:${path}:ro`]), '-v', `${files}:/opt/journey:ro`, IMAGE_TAG);
    },
    /** Runs a script as root on a server. */
    async script(id: number, script: string) {
      const child = execFile('docker', ['exec', '-i', `${name}-${id}`, 'sh', '-s']);
      let output = '';
      child.stdout!.on('data', chunk => { output += chunk; });
      child.stderr!.on('data', chunk => { output += chunk; });
      child.stdin!.end(script);
      const [status] = await once(child, 'close');
      if (status !== 0) throw new Error(`The server could not be prepared:\n${output.slice(-4_000)}`);
    },
    remove: async () => { await docker('network', 'rm', name).catch(() => {}); },
  };
}
