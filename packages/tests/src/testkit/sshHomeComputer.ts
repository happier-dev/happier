import { execFile } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

import { writePersonalHomeServerArtifactCapability } from '@happier-dev/cli-common/firstPartyRuntime';

import { repoRootDir } from './paths';
import { createServerContainerNetwork, docker } from './sshServerContainer';
import type { HsetupLaunch } from './uiE2e/desktopSetup/desktopSystemTaskHost';
import {
  readPackageVersion, resolveHsetupLaunch, sourceRuntimeHook, stageServerSchemaTemplate, writeLocalCliPayload, writeLocalServerPayload,
} from './uiE2e/desktopSetup/hermeticDesktopComputer';

const run = promisify(execFile);
const USERNAME = 'dev';
const RELEASE_PORT = 8099;

/** Publishes a server package the way a release does: archive, checksums and their signature. Returns the publisher's key line. */
async function writeSignedServerRelease(releaseDir: string, stageDir: string): Promise<string> {
  const version = readPackageVersion('apps/server/package.json');
  const archive = `happier-server-v${version}-linux-${process.arch}.tar.gz`;
  await run('tar', ['-czf', join(releaseDir, archive), '-C', stageDir, 'happier-server']);
  const checksums = `${createHash('sha256').update(await readFile(join(releaseDir, archive))).digest('hex')}  ${archive}\n`;
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const prefix = Buffer.concat([Buffer.from('Ed'), Buffer.alloc(8)]);
  const signature = sign(null, Buffer.from(checksums), privateKey);
  const comment = 'fixture';
  const commentSignature = sign(null, Buffer.concat([signature, Buffer.from(comment)]), privateKey);
  const list = `checksums-happier-server-v${version}.txt`;
  await writeFile(join(releaseDir, list), checksums);
  await writeFile(join(releaseDir, `${list}.minisig`), `untrusted comment: ${comment}\n${Buffer.concat([prefix, signature]).toString('base64')}\n`
    + `trusted comment: ${comment}\n${commentSignature.toString('base64')}\n`);
  await writeFile(join(releaseDir, 'release.json'), JSON.stringify({ assets: [archive, list, `${list}.minisig`].map(name => ({
    name, browser_download_url: `http://127.0.0.1:${RELEASE_PORT}/${name}`,
  })) }));
  return Buffer.concat([prefix, publicKey.export({ type: 'spki', format: 'der' }).subarray(-32)]).toString('base64');
}

/**
 * A person's other computer: real sshd and systemd in a container, reached with a key, and this computer's `hsetup`
 * to set it up with. The CLI and the server there are this checkout. No 0.3 server is published, so the computer
 * finds one on its own loopback, signed by a publisher only that computer's CLI trusts.
 */
export async function startSshHomeComputer(scratch: string) {
  const files = join(scratch, 'files');
  const release = join(files, 'release');
  const serverPayload = join(scratch, 'server', 'happier-server');
  const cliPayload = join(scratch, 'cli');
  const homeDir = join(scratch, 'home');
  await Promise.all([release, serverPayload, cliPayload, join(homeDir, 'tmp')].map(path => mkdir(path, { recursive: true })));

  const template = join(files, 'template');
  await stageServerSchemaTemplate(template);
  writeLocalServerPayload({ payloadRoot: serverPayload, templateDir: '/opt/journey/template', node: 'node' });
  await writePersonalHomeServerArtifactCapability(serverPayload);
  const publisher = await writeSignedServerRelease(release, join(scratch, 'server'));
  await writeFile(join(files, 'publisher.mjs'), `import { registerHooks } from 'node:module';
registerHooks({ load(url, context, nextLoad) {
  const loaded = nextLoad(url, context);
  if (!url.includes('/release-runtime/src/minisign.ts')) return loaded;
  const source = String(typeof loaded.source === 'string' ? loaded.source : Buffer.from(loaded.source));
  return { ...loaded, source: source.replace(/RW[A-Za-z0-9+\\/]{54}/u, ${JSON.stringify(publisher)}) };
} });
`);
  await writeFile(join(files, 'release-host.mjs'), `import { createReadStream } from 'node:fs';
import { createServer } from 'node:http';
import { basename } from 'node:path';
createServer((request, response) => {
  const name = request.url.endsWith('/releases/tags/server-dev') ? 'release.json' : basename(request.url);
  createReadStream('/opt/journey/release/' + name).on('error', () => response.writeHead(404).end()).pipe(response);
}).listen(${RELEASE_PORT}, '127.0.0.1');
`);

  const cliDir = resolve(repoRootDir(), 'apps', 'cli');
  writeLocalCliPayload({ payloadRoot: cliPayload, launch: {
    command: 'node',
    args: ['--conditions=happier-source', '--import', sourceRuntimeHook(), '--import', '/opt/journey/publisher.mjs', join(cliDir, 'src', 'index.ts')],
    env: {
      TSX_TSCONFIG_PATH: join(cliDir, 'tsconfig.json'),
      NODE_ENV: 'development',
      // The CLI starts itself again for some steps; from source it needs its loader there too.
      HAPPIER_CLI_SUBPROCESS_RUNTIME: 'node',
      HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1',
      HAPPIER_CLI_SUBPROCESS_ALLOW_TSX_FALLBACK: '1',
      HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL: `http://127.0.0.1:${RELEASE_PORT}`,
      HAPPIER_CLI_UPDATE_CHECK: '0',
      // The server starts from source, minutes on a busy test host.
      HAPPIER_RELAY_RUNTIME_INSTALL_HEALTHCHECK_TIMEOUT_MS: '600000',
    },
  } });
  await writeFile(join(cliPayload, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: readPackageVersion('apps/cli/package.json') }));

  const identityFile = join(homeDir, 'id_ed25519');
  await run('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'fixture', '-f', identityFile]);
  await copyFile(`${identityFile}.pub`, join(files, 'authorized_keys'));

  await run('chmod', ['-R', 'a+rX', files]);
  const network = await createServerContainerNetwork(join(scratch, 'image'), files);
  const host = `${network.subnet}.10`;
  const dispose = async () => {
    await docker('rm', '-f', network.container(1)).catch(() => {});
    await network.remove();
  };
  try {
    await network.start(1, host);
    // sshd stays off until the test turns it on.
    await network.script(1, `set -eu
until systemctl is-system-running 2>/dev/null | grep -Eq 'running|degraded'; do sleep 0.2; done
systemctl stop ssh
ssh-keygen -q -A
useradd -m -s /bin/bash ${USERNAME}
install -d -m 700 -o ${USERNAME} -g ${USERNAME} /home/${USERNAME}/.ssh
install -m 600 -o ${USERNAME} -g ${USERNAME} /opt/journey/authorized_keys /home/${USERNAME}/.ssh/authorized_keys
loginctl enable-linger ${USERNAME}
systemd-run --quiet --unit=release-host /usr/local/bin/node /opt/journey/release-host.mjs
`);
  } catch (error) {
    await dispose();
    throw error;
  }

  const hsetup: HsetupLaunch = resolveHsetupLaunch({
    // An allowlist: this host's own Happier home and SSH agent stay out of reach.
    HOME: homeDir, USER: 'happier-e2e', LOGNAME: 'happier-e2e', LANG: 'C.UTF-8', SHELL: '/bin/bash', TMPDIR: join(homeDir, 'tmp'),
    PATH: `${resolve(process.execPath, '..')}:/usr/local/bin:/usr/bin:/bin`,
    HAPPIER_CLI_UPDATE_CHECK: '0',
    // Nothing published is fetched: a package this computer has no copy of is a failure.
    HAPPIER_FIRST_PARTY_RELEASE_API_BASE_URL: 'http://127.0.0.1:9',
    HAPPIER_FIRST_PARTY_REMOTE_CLI_PAYLOAD_ROOT: cliPayload,
  }, homeDir);

  return {
    host, username: USERNAME, identityFile, hsetup,
    startSsh: () => docker('exec', network.container(1), 'systemctl', 'start', 'ssh'),
    /** Runs a command as root on that computer. */
    inside: (command: string) => docker('exec', network.container(1), 'sh', '-c', command),
    // The kernel lines in the journal are the test host's own.
    diagnose: () => docker('exec', network.container(1), 'sh', '-c',
      `systemctl --failed --no-pager; journalctl --no-pager -n 400 | grep -v ' kernel: ' | tail -n 150; tail -n 80 $(find /home/${USERNAME}/.happier* -name '*.log' 2>/dev/null)`).catch(error => String(error)),
    dispose,
  };
}
