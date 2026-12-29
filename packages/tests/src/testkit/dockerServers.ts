import { execFile } from 'node:child_process';
import { createHash, randomInt } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { connect, createServer as createTcpServer, type Socket } from 'node:net';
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
RUN apt-get update && apt-get install -y --no-install-recommends acl ca-certificates dbus-user-session git iptables libatomic1 libpam-systemd openssh-server procps sudo systemd systemd-sysv \\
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
  // Worker checkouts link to dependencies outside the source tree.
  const workerDependencies = process.env.HSTACK_RUNNING === 'worker'
    ? await realpath(join(root, 'node_modules', '.installed'))
    : undefined;
  const sourceMounts = [root, ...(workerDependencies ? [workerDependencies] : [])];
  await mkdir(join(scratch, 'package', 'happier'), { recursive: true });
  const name = `happier-own-server-${process.pid}-${randomInt(1_000_000)}`;
  const subnet = `10.${randomInt(64, 250)}.${randomInt(250)}`;
  await writeFile(join(scratch, 'Dockerfile'), IMAGE);
  await docker('build', '-q', '-t', 'happier-own-server-e2e', '-f', join(scratch, 'Dockerfile'), scratch);
  await docker('network', 'create', '--subnet', `${subnet}.0/24`, '--gateway', `${subnet}.1`, name);
  const address = (id: number) => `${subnet}.${id % 200 + 10}`;
  const container = (id: number) => `${name}-${id}`;
  const started = new Set<number>();
  const removals = new Map<number, Promise<void>>();
  const files = join(scratch, 'files');
  await mkdir(files);

  // Some workers allow Home -> guest SSH but filter guest -> host bridge ingress.
  // This socket carries raw TLS between the isolated guest and the same HTTPS test endpoint.
  const relaySockets = new Set<Socket>();
  let homeRelay: ReturnType<typeof createTcpServer> | undefined;
  let homePort: string;
  async function startHomeRelay(id: number) {
    await docker('exec', '-d', container(id), 'node', '/opt/journey/forward-home.cjs', homePort);
    const rule = ['OUTPUT', '-d', `${subnet}.1`, '-p', 'tcp', '--dport', homePort, '-j', 'REDIRECT', '--to-ports', homePort];
    await docker('exec', container(id), 'iptables', '-t', 'nat', '-C', ...rule).catch(() =>
      docker('exec', container(id), 'iptables', '-t', 'nat', '-A', ...rule));
  }
  const web = createHostedServerProviderWeb('hetzner', token, {
    address: server => address(server.id),
    async onCreate({ id, userData }) {
      const { users: [login], ssh_keys: keys } = JSON.parse(userData.replace('#cloud-config\n', ''));
      started.add(id);
      await docker('run', '-d', '--name', container(id), '--network', name, '--ip', address(id), '--privileged', '--cgroupns', 'private',
        '--tmpfs', '/run', '--tmpfs', '/run/lock',
        ...sourceMounts.flatMap(path => ['-v', `${path}:${path}:ro`]), '-v', `${files}:/opt/journey:ro`, 'happier-own-server-e2e');
      // Bind mounts under /home/happier create its parent as root, before the daemon account is created.
      const prepareMountedHome = sourceMounts.some(path => path.startsWith('/home/happier/'))
        ? 'useradd -M -d /home/happier -U -s /bin/bash happier; usermod --lock happier; chown happier:happier /home/happier'
        : '';
      // What cloud-init does with the same document on a rented server.
      const script = `set -eu
${prepareMountedHome}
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
      await startHomeRelay(id);
    },
    async onPower({ id, power }) {
      await docker(power === 'off' ? 'stop' : 'start', container(id));
      if (power === 'on') await startHomeRelay(id);
    },
  });
  const deleteServer = web.servers.delete.bind(web.servers);
  // A Run that ends deletes its server, so what it said last is kept first.
  let last = Promise.resolve('no server');
  const bootstrapFacts = [
    'test ! -d /run/systemd/system || echo fixture-systemd-running',
    'id happier >/dev/null 2>&1 && echo fixture-daemon-user-exists',
    'test "$(stat -c %u /home/happier)" = "$(id -u happier)" && echo fixture-daemon-home-owned',
    'ldconfig -p | grep -q libatomic.so.1 && echo fixture-libatomic-present',
    'runuser -u happier -- test -r /opt/journey/home-ca.pem && echo fixture-home-ca-readable',
    'runuser -u happier-bootstrap -- sudo -n true >/dev/null 2>&1 && echo fixture-bootstrap-sudo-ready',
  ].join('; ');
  const evidence = (id: number) => docker('exec', container(id), 'sh', '-c',
    bootstrapFacts + '; cat /tmp/journey-failed-*; systemctl --failed --no-pager; journalctl --no-pager -n 150; tail -n 60 /home/happier/.happier*/logs/*').catch(error => String(error));
  web.servers.delete = id => {
    last = evidence(id);
    removals.set(id, last.then(async () => {
      await docker('rm', '-f', container(id));
      started.delete(id);
    }).catch(() => {}));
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
    async env(caCertificatePath: string, guestHomeUrl: string) {
      const home = new URL(guestHomeUrl);
      homePort = home.port;
      await writeFile(join(files, 'forward-home.cjs'), `
const { connect, createServer } = require('node:net');
createServer(client => {
  const upstream = connect('/opt/journey/home.sock');
  client.on('error', () => upstream.destroy());
  upstream.on('error', () => client.destroy());
  client.pipe(upstream).pipe(client);
}).listen(Number(process.argv[2]), '127.0.0.1');
`);
      homeRelay = createTcpServer(client => {
        const upstream = connect({ host: home.hostname, port: Number(homePort) });
        for (const socket of [client, upstream]) {
          relaySockets.add(socket);
          socket.once('close', () => relaySockets.delete(socket));
        }
        client.on('error', () => upstream.destroy());
        upstream.on('error', () => client.destroy());
        client.pipe(upstream).pipe(client);
      }).listen(join(files, 'home.sock'));
      await once(homeRelay, 'listening');
      // The public CA is used by the unprivileged daemon in the guest.
      await writeFile(join(files, 'home-ca.pem'), await readFile(caCertificatePath), { mode: 0o644 });
      await writeFile(join(files, 'claude'), `#!/bin/sh
export HAPPIER_E2E_FAKE_CLAUDE_LOG=/tmp/newplace-vendor.jsonl HAPPIER_E2E_FAKE_CLAUDE_LOG_FULL_STDIN=0
exec node "${fakeClaudeFixturePath()}" "$@"
`, { mode: 0o755 });
      const payload = join(scratch, 'package', 'happier');
      await writeFile(join(payload, 'happier'), `#!/bin/sh
export NODE_EXTRA_CA_CERTS=/opt/journey/home-ca.pem HAPPIER_CLAUDE_PATH=/opt/journey/claude HAPPIER_LOG_LEVEL=debug DEBUG=1 HAPPIER_NO_BROWSER_OPEN=1 TSX_TSCONFIG_PATH="${root}/apps/cli/tsconfig.json"
# The exact worker checkout is mounted read-only. Source CLI children reuse a writable guest-local
# transform cache just as the worker's other source processes do.
export HAPPIER_SOURCE_RUNTIME_ONE_SHOT=1 HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR="/var/tmp/happier-own-server-transforms-$(id -u)"
mkdir -p -m 700 "$HAPPIER_SOURCE_RUNTIME_TRANSFORM_DIR"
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
    async inspectRunningGuest(id: number) {
      const processes = await docker('exec', container(id), 'ps', '-eo', 'pid,ppid,stat,comm').catch(() => 'process snapshot unavailable');
      const command = `find /home/happier -maxdepth 6 -type f -path "*/logs/*.log" -exec sh -c 'for log do echo "=== \${log##*/}"; tail -n 900 "$log"; done' sh {} +; if test -f /tmp/newplace-vendor.jsonl; then cat /tmp/newplace-vendor.jsonl; fi`;
      const logs = await docker('exec', container(id), 'sh', '-c', command).catch(() => 'guest logs unavailable');
      await writeFile(join(scratch, `guest-private-${id}.log`), logs, { mode: 0o600 });
      const lines = logs.split('\n');
      const signatures = lines.flatMap((line, index) => {
        if (/ETIMEDOUT|ERR_MODULE_NOT_FOUND|Process exit/i.test(line)) {
          const context = lines.slice(Math.max(index - 10, 0), index + 10).join(' ');
          const phases = [...new Set(context.match(/enrollment|provider.?broker|confinedWorkerClient|startDaemon|Automation.{0,4}claim|spawn.{0,5}sync|workspace|installation|connect|undici|axios|foregroundTurn|settleCurrentCandidate|[a-zA-Z]+(?:Session|Worker|Daemon|Runtime|Transport)(?=\.ts|\.js)/gi) ?? [])];
          const trace = [...context.matchAll(/([A-Za-z][A-Za-z0-9_-]+\.(?:tsx?|[cm]?js)):(\d+):(\d+)/g)].slice(0, 10).map(match => `${match[1]}:${match[2]}:${match[3]}`);
          return [`exception context: ${phases.join(', ')}; frames: ${trace.join(', ')}`];
        }

        const workflowPhase = line.includes('workflow_run_phase') ? line.match(/"phase":"([a-z_]+)"/)?.[1] : undefined;
        if (workflowPhase) return [`workflow phase: ${workflowPhase}`];
        if (line.startsWith('=== ')) return [line.includes('-daemon.log') ? 'log: daemon' : 'log: Session/CLI'];
        if (line.startsWith('{') && line.includes('"type":')) {
          try {
            const event = JSON.parse(line);
            if (['invocation', 'sdk_stdin', 'sdk_exited', 'sdk_stdout', 'sdk_auth_accepted', 'sdk_auth_refused'].includes(event.type)) {
              const message = ['control_request', 'control_response', 'assistant', 'result', 'user'].find(type => event.messageType === type);
              return [`vendor: ${event.type}${message ? ' ' + message : ''}${event.hasUserText === true ? ' with user input' : ''}`];
            }
          } catch { /* Irrelevant lines are not logged. */ }
        }
        const phase = line.match(/\[(?:[A-Za-z][A-Za-z-]{2,30})(?::[A-Za-z][A-Za-z-]{2,30}){0,3}\]/)?.[0];
        const facts = line.match(/Uncaught exception|permission(?:s)?(?: request| denied|required| mode| Request)|No such file or directory|is not executable|access denied|present_user_required|credential_scope_denied|no_grant|invalid_grant|ineligible|EACCES|EPERM|ENOENT|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|ERR_[A-Z_]{4,48}|(?:code|operation): '[a-z][a-z_.-]{2,70}'|status: [0-9]{3}|[a-z][a-z_]*(?:_failed|_unavailable|_required|_denied)|started.*(?:Session|process)|(?:child|process|Claude).{0,25}exit(?:ed)?|timed out|socket.{0,12}connected|listening on/gi);
        return facts ? [`${phase ?? 'log'} ${facts.map(fact => fact.replace(/[^a-zA-Z0-9_ .':-]/g, '')).join('; ')}`] : [];
      });
      return { processes, signatures: [...new Set(signatures)].slice(-100) };
    },
    /** Runs a command as root on the selected fixture server. */
    async inside(command: string, id = web.servers.keys().next().value) {
      return id === undefined ? 'no server' : await docker('exec', container(id), 'sh', '-c', command).catch(error => String(error));
    },
    async dispose() {
      await Promise.all(removals.values());
      for (const id of started) await docker('rm', '-f', container(id)).catch(() => {});
      await docker('network', 'rm', name).catch(() => {});
      for (const socket of relaySockets) socket.destroy();
      const relay = homeRelay;
      if (relay) await new Promise<void>(resolve => relay.close(() => resolve()));
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    },
  };
}
