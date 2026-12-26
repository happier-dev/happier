import { execFile } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { createHostedServerProviderWeb } from '../../../../apps/server/sources/app/workers/hostedServerProviderWeb.testkit';
import { fakeClaudeFixturePath } from './fakeClaude';
import { repoRootDir } from './paths';

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run('docker', args, { maxBuffer: 16 * 1024 * 1024 })).stdout.trim();

// A plain Debian server: systemd, sshd and nothing of Happier.
const IMAGE = `FROM node:26.15.1-bookworm@sha256:46b1474ea201f33d5e7e48161021d9951de265d886ec0e638ebfb430ac3e84be
ENV container=docker
RUN apt-get update && apt-get install -y --no-install-recommends acl ca-certificates dbus-user-session git libpam-systemd openssh-server procps sudo systemd systemd-sysv \\
  && rm -rf /var/lib/apt/lists/* /etc/ssh/ssh_host_* && systemctl enable ssh
STOPSIGNAL SIGRTMIN+3
CMD ["/sbin/init"]
`;

/**
 * Answers the server provider's HTTP API and rents out each server as a container with a real sshd and systemd.
 * Power off and on are a real shutdown and boot. The Happier package this Home offers runs the CLI from this source.
 */
export async function startDockerServers(scratch: string, token: string) {
  const root = repoRootDir();
  await mkdir(join(scratch, 'package', 'happier'), { recursive: true });
  const name = `happier-own-server-${process.pid}-${randomInt(1_000_000)}`;
  const subnet = `10.${randomInt(64, 250)}.${randomInt(250)}`;
  await writeFile(join(scratch, 'Dockerfile'), IMAGE);
  await docker('build', '-q', '-t', 'happier-own-server-e2e', '-f', join(scratch, 'Dockerfile'), scratch);
  await docker('network', 'create', '--subnet', `${subnet}.0/24`, '--gateway', `${subnet}.1`, name);
  const address = (id: number) => `${subnet}.${id % 200 + 10}`;
  const container = (id: number) => `${name}-${id}`;
  const files = join(scratch, 'files');
  await mkdir(files);

  const web = createHostedServerProviderWeb('hetzner', token, {
    address: server => address(server.id),
    async onCreate({ id, userData }) {
      const { users: [login], ssh_keys: keys } = JSON.parse(userData.replace('#cloud-config\n', ''));
      await docker('run', '-d', '--name', container(id), '--network', name, '--ip', address(id), '--privileged', '--cgroupns', 'private',
        '--tmpfs', '/run', '--tmpfs', '/run/lock', '-v', `${root}:${root}:ro`, '-v', `${files}:/opt/journey:ro`, 'happier-own-server-e2e');
      // What cloud-init does with the same document on a rented server.
      const script = `set -eu
useradd -m -s ${login.shell} ${login.name}
install -d -m 700 -o ${login.name} -g ${login.name} /home/${login.name}/.ssh
printf '%s\\n' '${login.ssh_authorized_keys[0]}' > /home/${login.name}/.ssh/authorized_keys
chown ${login.name}: /home/${login.name}/.ssh/authorized_keys
printf '%s %s\\n' '${login.name}' '${login.sudo}' > /etc/sudoers.d/90-cloud-init-users
umask 077
printf '%s' '${keys.ed25519_private}' > /etc/ssh/ssh_host_ed25519_key
printf '%s\\n' '${keys.ed25519_public}' > /etc/ssh/ssh_host_ed25519_key.pub
systemctl restart ssh || true
`;
      const child = execFile('docker', ['exec', '-i', container(id), 'sh', '-s']);
      child.stdin!.end(script);
      const [status] = await once(child, 'exit');
      if (status !== 0) throw new Error('The server could not be prepared');
    },
    async onPower({ id, power }) { await docker(power === 'off' ? 'stop' : 'start', container(id)); },
  });
  const deleteServer = web.servers.delete.bind(web.servers);
  // A Run that ends deletes its server, so what it said last is kept first.
  let last = 'no server';
  const evidence = (id: number) => docker('exec', container(id), 'sh', '-c',
    'cat /tmp/journey-failed-*; systemctl --failed --no-pager; journalctl --no-pager -n 150; tail -n 60 /home/happier/.happier*/logs/*').catch(error => String(error));
  web.servers.delete = id => {
    void evidence(id).then(text => { last = text; return docker('rm', '-f', container(id)); }).catch(() => {});
    return deleteServer(id);
  };

  const server = createServer((request, response) => void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const answer = await web.fetch(`https://${request.headers['x-sandbox-provider-host']}${request.url}`, { method: request.method,
      headers: { authorization: String(request.headers.authorization) }, ...(chunks.length ? { body: Buffer.concat(chunks).toString('utf8') } : {}) });
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(Buffer.from(await answer.arrayBuffer()));
  })().catch(error => { console.error(error); response.destroy(error); })).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const listening = server.address();
  if (!listening || typeof listening === 'string') throw new Error('The provider stand-in has no port');

  return {
    /** Where these servers reach the computer the Home runs on. */
    homeHost: `${subnet}.1`,
    async env(caCertificatePath: string) {
      await copyFile(caCertificatePath, join(files, 'home-ca.pem'));
      const payload = join(scratch, 'package', 'happier');
      await writeFile(join(payload, 'happier'), `#!/bin/sh
export NODE_EXTRA_CA_CERTS=/opt/journey/home-ca.pem HAPPIER_CLAUDE_PATH="${fakeClaudeFixturePath()}" HAPPIER_NO_BROWSER_OPEN=1 TSX_TSCONFIG_PATH="${root}/apps/cli/tsconfig.json"
cd "${root}/apps/cli"
cli() { node --conditions=happier-source --import "${root}/packages/cli-common/registerSourceRuntime.mjs" src/index.ts "$@"; }
case " $* " in *" start-sync "*) exec node --conditions=happier-source --import "${root}/packages/cli-common/registerSourceRuntime.mjs" src/index.ts "$@";; esac
errors=$(mktemp); status=0; cli "$@" 2>"$errors" || status=$?
cat "$errors" >&2
[ "$status" = 0 ] || { echo "exit $status: $*"; cat "$errors"; } >> "/tmp/journey-failed-$(id -un)"
rm -f "$errors"; exit "$status"
`, { mode: 0o755 });
      await writeFile(join(payload, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: '0.3.0' }));
      const archivePath = join(scratch, 'package', 'happier.tar.gz');
      await run('tar', ['-czf', archivePath, '-C', join(scratch, 'package'), 'happier']);
      const sha256 = createHash('sha256').update(await readFile(archivePath)).digest('hex');
      return { HAPPIER_E2E_SANDBOX_PROVIDER_ORIGIN: `http://127.0.0.1:${listening.port}`, HAPPIER_DEV_GUEST_CLI_EXPORT: '1',
        HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_METADATA: JSON.stringify({ archives: [{ target: { os: 'linux', arch: process.arch }, sha256, archivePath }] }),
        NODE_EXTRA_CA_CERTS: caCertificatePath,
        NODE_OPTIONS: `--import=${new URL('./sandboxProvider.preload.mjs', import.meta.url).href}` };
    },
    web,
    /** What the server there is, or the last one there was, has to say about a failure. */
    async diagnose() {
      const [id] = [...web.servers.keys()];
      return id === undefined ? last : await evidence(id);
    },
    /** Runs a command as root on the one server there is. */
    async inside(command: string) {
      const [id] = [...web.servers.keys()];
      return id === undefined ? 'no server' : await docker('exec', container(id), 'sh', '-c', command).catch(error => String(error));
    },
    async dispose() {
      for (const id of web.servers.keys()) await docker('rm', '-f', container(id)).catch(() => {});
      await docker('network', 'rm', name).catch(() => {});
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    },
  };
}
