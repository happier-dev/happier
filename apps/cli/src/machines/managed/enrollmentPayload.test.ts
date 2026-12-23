import { execFile } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { getCACertificates, setDefaultCACertificates, TLSSocket } from 'node:tls';
import { promisify } from 'node:util';
import fastify from 'fastify';
import { expect, it, onTestFinished, vi } from 'vitest';
import { GuestCliIdentityV1Schema } from '@happier-dev/protocol/features';
import type { ManagedNativePayloadInstallation } from '@happier-dev/cli-common/systemTasks/nativeRemoteSshBootstrap';
import { createCliPayloadFixture } from '../../../../../packages/cli-common/src/systemTasks/testkit/createCliPayloadFixture';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { installManagedNativePayload } from './enrollmentPayload';

const execFileAsync = promisify(execFile);

it.skipIf(process.platform === 'win32').each([false, true])('delivers the protected Home archive through the controller (admitted pin=%s)', async (pinned) => {
  const root = await mkdtemp(join(tmpdir(), 'happier-protected-enrollment-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const payload = await createCliPayloadFixture();
  onTestFinished(() => payload.cleanup());
  const archivePath = join(root, 'archive.tar.gz');
  await writeFile(join(payload.payloadRoot, 'package.json'), JSON.stringify({ name: '@happier-dev/cli', version: '0.3.0' }), { mode: 0o444 });
  await chmod(payload.payloadRoot, 0o555);
  try {
    await execFileAsync('tar', ['-czf', archivePath, '-C', dirname(payload.payloadRoot), basename(payload.payloadRoot)]);
  } finally {
    await chmod(payload.payloadRoot, 0o755);
  }
  const archive = await readFile(archivePath);
  const sha256 = createHash('sha256').update(archive).digest('hex');
  const mount = '/protected-home';
  const archiveRoute = '/v1/runtime/guest-cli/payloads/linux/x64';
  const guestCli = GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [
    { target: { os: 'linux', arch: 'x64' }, sha256, url: archiveRoute },
  ] });

  const serverIdentity = await createEphemeralTlsServerFixture();
  onTestFinished(() => serverIdentity.cleanup());
  const clientIdentity = await createEphemeralTlsServerFixture({ usage: 'client' });
  onTestFinished(() => clientIdentity.cleanup());
  const [key, cert, ca, serverCa, leaf] = await Promise.all([
    readFile(serverIdentity.privateKeyPath), readFile(serverIdentity.leafCertificatePath),
    readFile(clientIdentity.caCertificatePath), readFile(serverIdentity.caCertificatePath, 'utf8'),
    readFile(clientIdentity.leafCertificatePath),
  ]);
  const peer = new X509Certificate(leaf).fingerprint256;
  const home = fastify({ https: { key, cert, ca, requestCert: true, rejectUnauthorized: true }, forceCloseConnections: true });
  onTestFinished(() => home.close());
  const observed: Array<{ url: string; peer: string }> = [];
  home.addHook('onRequest', async request => {
    const socket = request.raw.socket;
    if (socket instanceof TLSSocket && socket.authorized) {
      observed.push({ url: request.url, peer: socket.getPeerCertificate().fingerprint256 });
    }
  });
  const featuresPath = `${mount}/v1/features`;
  const archiveRequestPath = `${mount}${archiveRoute}`;
  home.get(featuresPath, async () => ({ capabilities: { guestCli } }));
  home.get(archiveRequestPath, async (_request, reply) => reply.send(archive));
  const origin = await home.listen({ host: '127.0.0.1', port: 0 });
  const homeUrl = `${origin}${mount}`;
  const trustedCAs = getCACertificates('default');
  setDefaultCACertificates([...trustedCAs, serverCa]);
  onTestFinished(() => {
    setDefaultCACertificates(trustedCAs);
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  vi.stubEnv('HAPPIER_HOME_DIR', join(root, 'controller'));
  vi.stubEnv('HAPPIER_SERVER_URL', undefined);
  vi.stubEnv('NO_PROXY', '127.0.0.1');
  vi.resetModules();
  const { reloadConfiguration } = await import('@/configuration');
  const { addServerProfile } = await import('@/server/serverProfiles');
  await addServerProfile({ name: 'Protected Home', serverUrl: homeUrl, webappUrl: origin, use: true,
    clientCertificate: { origin, certificatePath: clientIdentity.leafCertificatePath, keyPath: clientIdentity.privateKeyPath } });
  reloadConfiguration();

  const guestHome = join(root, 'guest');
  await mkdir(guestHome);
  const nativeExec: ManagedNativePayloadInstallation['exec'] = async ({ command, signal }) => {
    expect(command).not.toContain(homeUrl);
    const result = await execFileAsync('/bin/sh', ['-c', command], {
      env: { ...process.env, HOME: guestHome, PATH: '/usr/bin:/bin' }, signal,
    });
    return { status: 0, ...result };
  };
  const { installManagedNativePayload: install } = await import('./enrollmentPayload');
  await install({ channel: 'stable', homeUrl, os: 'linux', arch: 'x64', home: guestHome, dedicatedIdentity: false, resource: {},
    exec: nativeExec, bootstrapExec: nativeExec, cleanupExec: nativeExec,
    putFile: async ({ path, bytes }) => { await writeFile(path, bytes); },
    ...(pinned ? { guestCli } : {}),
  });
  expect(observed).toEqual(pinned ? [{ url: archiveRequestPath, peer }] : [{ url: featuresPath, peer }, { url: archiveRequestPath, peer }]);
  expect(await readFile(join(guestHome, '.happier/cli/current.version'), 'utf8')).toBe(`local-${sha256}\n`);
}, 120_000);

it.skipIf(process.platform === 'win32')('retires guest download staging after an enrollment exec loses its reply to cancellation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-enrollment-cleanup-'));
  onTestFinished(() => rm(root, { recursive: true, force: true }));
  const tools = join(root, 'tools');
  await mkdir(tools);
  await writeFile(join(tools, 'curl'), '#!/bin/sh\nprintf archive\n', { mode: 0o755 });
  const cancellation = new AbortController();
  const installHome = join(root, '.happier');
  const uploads = async () => (await readdir(installHome)).filter(name => name.startsWith('bootstrap-upload.'));
  const nativeExec: ManagedNativePayloadInstallation['exec'] = async ({ command, signal }) => {
    // Managed native invocation inherits the operation signal absent an explicit override.
    (signal ?? cancellation.signal).throwIfAborted();
    const result = await execFileAsync('/bin/sh', ['-c', command], {
      env: { ...process.env, HOME: root, PATH: `${tools}:${process.env.PATH}` },
    });
    if (command.includes('curl -q')) {
      expect(await uploads()).toHaveLength(1);
      cancellation.abort();
      cancellation.signal.throwIfAborted();
    }
    return { status: 0, ...result };
  };
  const install = installManagedNativePayload({
    channel: 'stable', signal: cancellation.signal, homeUrl: 'https://home.example.test',
    os: 'linux', arch: 'x64', home: root, dedicatedIdentity: false, resource: {},
    exec: nativeExec, bootstrapExec: nativeExec, cleanupExec: nativeExec,
    putFile: async () => { throw new Error('Cancellation must never lead to a file upload'); },
    guestCli: GuestCliIdentityV1Schema.parse({ source: 'home-payload', line: '0.3', channel: 'stable', payloads: [
      { target: { os: 'linux', arch: 'x64' }, sha256: 'a'.repeat(64), url: '/payload.tar.gz' },
    ] }),
  });
  await expect(install).rejects.toMatchObject({ name: 'AbortError' });
  expect(await uploads()).toEqual([]);
});
