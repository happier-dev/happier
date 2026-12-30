import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:https';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { TLSSocket } from 'node:tls';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { SUPPORTED_IROH_NODE_TARGETS } from '@happier-dev/iroh-native/node';
import { expect, it, vi } from 'vitest';

import { reloadConfiguration } from '@/configuration';
import { toPowerShellStringLiteral } from '@/daemon/platform/windows/visibleConsoleSpawn';
import { readDaemonState, writeStoredCredentialsForServerId } from '@/persistence';
import { adoptServerProfileHomeConnectionDescriptor, addServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';

const repo = resolve(import.meta.dirname, '../../../../..');
const entry = join(repo, 'apps/cli/src/index.ts');

function runDaemon(env: NodeJS.ProcessEnv, ...args: string[]) {
  const execution = promisify(execFile)(process.execPath, [
    '--conditions=happier-source', '--import', join(repo, 'packages/cli-common/registerSourceRuntime.mjs'),
    entry, 'daemon', ...args,
  ], { cwd: repo, env, timeout: 75_000 });
  const result = execution.then(
    result => ({ ...result, code: 0 }),
    (error: unknown) => {
      if (error instanceof Error && 'code' in error && 'stderr' in error && typeof error.stderr === 'string'
        && 'stdout' in error && typeof error.stdout === 'string') {
        return { code: error.code, stderr: error.stderr, stdout: error.stdout };
      }
      throw error;
    },
  );
  return { child: execution.child, result };
}

it.each([
  { name: 'gateway rejection (403)', state: { readinessRefusal: { status: 403, retryable: true } }, reason: 'The Home gateway refused the connection (HTTP 403). The reason is unknown.', remedy: 'Check this computer’s client certificate' },
  { name: 'TLS close with a certificate', state: { certificateReason: 'handshake_closed' }, reason: 'The Home gateway closed the connection before the Home answered.', remedy: 'ask whoever runs the gateway.' },
  { name: 'TLS close without a certificate', state: { waitingReason: 'home_unreachable' }, reason: 'Can’t reach this Home at its saved address.', remedy: 'This computer keeps trying and connects when the Home is back.' },
  { name: 'gateway rejection despite a configured certificate', state: { readinessRefusal: { status: 400, retryable: true } }, reason: 'The Home gateway refused the connection (HTTP 400)', remedy: 'Check this computer’s client certificate' },
  { name: 'missing gateway certificate', state: { certificateReason: 'missing' }, reason: 'This Home needs a certificate, and this computer has none it can use: none is set up, or its file is missing.', remedy: 'happier server set --server-id' },
  { name: 'missing file', state: { certificateReason: 'missing' }, reason: 'This Home needs a certificate, and this computer has none it can use: none is set up, or its file is missing.', remedy: 'happier server set --server-id' },
  { name: 'expired certificate', state: { certificateReason: 'expired' }, reason: 'The configured Home certificate chain is outside its validity period.', remedy: 'happier server set --server-id' },
])('reports a saved Home $name while the daemon keeps retrying', async ({ name, state, reason, remedy }) => {
  const server = await createEphemeralTlsServerFixture();
  const clock = name === 'expired certificate' ? vi.spyOn(Date, 'now').mockReturnValue(Date.UTC(2020, 0, 1)) : undefined;
  const client = await createEphemeralTlsServerFixture({ usage: 'client' }).finally(() => clock?.mockRestore());
  const closesTls = name.startsWith('TLS close');
  const gatewayRequiresCertificate = name === 'missing gateway certificate';
  const withoutCertificate = name === 'TLS close without a certificate' || gatewayRequiresCertificate;
  const gatewayRejection = name.startsWith('gateway rejection');
  const [key, cert] = await Promise.all([readFile(server.privateKeyPath), readFile(server.leafCertificatePath)]);
  const clientFingerprint = new X509Certificate(await readFile(client.leafCertificatePath)).fingerprint256;
  const requests: string[] = [];
  let sawRejectedClientCertificate = false;
  const gateway = createServer({ key, cert, requestCert: true, rejectUnauthorized: false }, (request, reply) => {
    requests.push(request.url ?? '');
    const socket = request.socket;
    if (socket instanceof TLSSocket && !socket.authorized && socket.getPeerCertificate().fingerprint256 === clientFingerprint) {
      sawRejectedClientCertificate = true;
    }
    reply.writeHead(name === 'gateway rejection (403)' ? 403 : 400, { 'content-type': 'text/html' })
      .end(gatewayRequiresCertificate || name === 'gateway rejection despite a configured certificate'
        ? '<html><head><title>400 No required SSL certificate was sent</title></head><body><h1>400 Bad Request</h1><center>No required SSL certificate was sent</center></body></html>'
        : '<html><head><title>400 The SSL certificate error</title></head><body><h1>400 Bad Request</h1><center>The SSL certificate error</center></body></html>');
  });
  let connections = 0;
  gateway.prependListener('connection', socket => {
    connections++;
    if (closesTls) socket.destroy();
  });
  const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
    'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID']);
  try {
    await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
    const origin = `https://127.0.0.1:${(gateway.address() as AddressInfo).port}`;
    await withTempDir('happier-daemon-start-home-', async homeDir => {
      scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, HAPPIER_DAEMON_LIFECYCLE_SCOPE_ID: undefined });
      reloadConfiguration();
      const profile = await addServerProfile({ name: 'Certificate Home', serverUrl: origin, webappUrl: origin, use: true,
        ...(!withoutCertificate ? { clientCertificate: { origin,
          certificatePath: name === 'missing file' ? join(homeDir, 'missing.pem') : client.leafCertificatePath,
          keyPath: client.privateKeyPath } } : {}) });
      if (withoutCertificate) {
        await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profile.id, observation: 'exact',
          descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_unreachable', canonicalServerUrl: origin,
            endpoints: [{ kind: 'https', url: origin }] },
        });
      }
      await writeStoredCredentialsForServerId(profile.id, { token: 'fixture-stored-token', encryption: null });
      reloadConfiguration();
      const baseEnv = Object.fromEntries(Object.entries(process.env)
        .filter(([key]) => !key.startsWith('HAPPIER_') && key !== 'NODE_OPTIONS' && key !== 'DEBUG'));
      const injectAddonFailure = gatewayRejection
        && SUPPORTED_IROH_NODE_TARGETS.some(target => target === `${process.platform}-${process.arch}`);
      // Model a launch outside the worker's jobs cgroup, which has no systemd user bus.
      // In the gateway case, simulate an I/O failure resolving the optional native artifact.
      const preload = join(homeDir, 'daemon-start-boundaries.mjs');
      const checkpointFile = join(homeDir, 'report-startup');
      const detachedPidFile = join(homeDir, 'detached-daemon.pid');
      const recordWindowsPid = `[System.IO.File]::WriteAllText(${toPowerShellStringLiteral(detachedPidFile)}, [string]$p.Id);`;
      const readDetachedPid = async () => {
        const value = await readFile(detachedPidFile, 'utf8').catch(error => {
          if (error.code === 'ENOENT') return undefined;
          throw error;
        });
        if (value === undefined) return undefined;
        const pid = Number(value);
        if (!Number.isSafeInteger(pid) || pid <= 0) throw new Error('Invalid detached daemon PID');
        return pid;
      };
      await writeFile(preload, String.raw`
        import childProcess from 'node:child_process';
        import fs from 'node:fs/promises';
        import fsSync from 'node:fs';
        import { syncBuiltinESMExports } from 'node:module';
        const readFile = fs.readFile;
        fs.readFile = (file, ...args) => file === '/proc/self/cgroup'
          ? Promise.resolve('0::/user.slice/test.scope\n')
          : readFile(file, ...args);
        if (${injectAddonFailure}) {
          const existsSync = fsSync.existsSync;
          fsSync.existsSync = (file) => {
            if (typeof file === 'string' && /happier-iroh-native-lifecycle\.[^/\\]+\.node$/.test(file)) {
              throw Object.assign(new Error('Fixture optional Iroh addon I/O failure'), { code: 'EIO' });
            }
            return existsSync(file);
          };
        }
        // Record the actual daemon at the OS launch boundary, before it can publish state.
        if (process.argv.at(-2) === 'daemon' && process.argv.at(-1) === 'start') {
          // Let the test release the existing reporting checkpoint after it has seen the pending state.
          if (${closesTls}) {
            const now = performance.now.bind(performance);
            performance.now = () => now() + (fsSync.existsSync(${JSON.stringify(checkpointFile)}) ? 120001 : 0);
          }
          const spawn = childProcess.spawn;
          childProcess.spawn = (file, args, options) => {
            const script = args?.at(-1);
            if (file === 'powershell.exe' && script?.includes('Write-Output $p.Id;')) {
              const recorded = script.replace('Write-Output $p.Id;', ${JSON.stringify(recordWindowsPid)} + ' Write-Output $p.Id;');
              return spawn(file, [...args.slice(0, -1), recorded], options);
            }
            const child = spawn(file, args, options);
            if (options?.detached && args?.at(-2) === 'daemon' && args?.at(-1) === 'start-sync' && child.pid) {
              fsSync.writeFileSync(${JSON.stringify(detachedPidFile)}, String(child.pid), { flag: 'wx' });
            }
            return child;
          };
        }
        // A renamed launcher can publish a daemon whose OS name is outside the CLI's known names.
        if (${gatewayRequiresCertificate} && process.platform === 'linux'
          && process.argv.at(-2) === 'daemon' && process.argv.at(-1) === 'start-sync') {
          process.title = 'lab-cli';
        }
        syncBuiltinESMExports();
      `);
      const env = {
        ...baseEnv, HAPPIER_HOME_DIR: homeDir, HAPPIER_DAEMON_SERVICE_USER_HOME_DIR: homeDir,
        HAPPIER_CLI_RUNTIME_DISABLE: '1', HAPPIER_CLI_UPDATE_CHECK: '0',
        HAPPIER_DAEMON_START_WAIT_TIMEOUT_MS: '120000',
        HAPPIER_HOME_CARRIER_POLICY: gatewayRejection ? 'automatic' : 'standard_only',
        NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, TSX_TSCONFIG_PATH: join(repo, 'apps/cli/tsconfig.json'),
        NODE_EXTRA_CA_CERTS: server.caCertificatePath, NO_PROXY: '127.0.0.1',
        XDG_RUNTIME_DIR: homeDir, DBUS_SESSION_BUS_ADDRESS: `unix:path=${join(homeDir, 'unavailable-systemd-bus')}`,
      };
      const expectRemedy = (output: string) => {
        expect.soft(output).toContain(reason);
        expect.soft(output).toContain(remedy);
        expect.soft(output).not.toMatch(/-----BEGIN (?:CERTIFICATE|(?:[A-Z]+ )?PRIVATE KEY)-----/);
        expect.soft(output).not.toContain('fixture-stored-token');
      };
      const startupWaitMs = 60_000;
      const expectPublishedRoute = async (command: string) => await vi.waitFor(async () => {
        const published = await readDaemonState();
        if (!published?.homeRoute) throw new Error(`${command} has not published its Home route`);
        if (gatewayRequiresCertificate) return published;
        expect(published).toMatchObject({ httpPort: 0, homeRoute: { carrier: null, ...state } });
        return published;
      }, { timeout: startupWaitMs });

      if (!closesTls && !gatewayRequiresCertificate) {
        const foreground = runDaemon(env, 'start-sync');
        let foregroundOutput = '';
        for (const stream of [foreground.child.stdout, foreground.child.stderr]) {
          stream?.on('data', data => { foregroundOutput += data.toString(); });
        }
        try {
          expect((await expectPublishedRoute('start-sync')).pid).toBe(foreground.child.pid);
          await vi.waitFor(() => expect(foregroundOutput).toContain(reason), { timeout: startupWaitMs });
          expect(foreground.child.exitCode).toBeNull();
          expectRemedy(foregroundOutput);
          if (injectAddonFailure) {
            expect(foregroundOutput).toContain('Fixture optional Iroh addon I/O failure');
            expect.soft(foregroundOutput.indexOf('Fixture optional Iroh addon I/O failure'))
              .toBeLessThan(foregroundOutput.indexOf(reason));
          }
        } finally {
          foreground.child.kill();
          await foreground.result;
        }
      }

      requests.length = 0;
      sawRejectedClientCertificate = false;
      const background = runDaemon(env, 'start');
      let startingOutput = '';
      for (const stream of [background.child.stdout, background.child.stderr]) {
        stream?.on('data', data => { startingOutput += data.toString(); });
      }
      try {
        const published = await expectPublishedRoute('start');
        if (gatewayRequiresCertificate) {
          expect.soft(published).toMatchObject({ httpPort: 0, homeRoute: { carrier: null, ...state } });
        }
        if (closesTls || gatewayRequiresCertificate || name === 'gateway rejection (403)') {
          const status = await runDaemon(env, 'status').result;
          expect(status.code).toBe(0);
          expectRemedy(status.stdout);
          expect.soft(status.stdout).toContain(`Home connection: ${reason}`);
          if (gatewayRequiresCertificate) {
            expect.soft(status.stdout).toContain('The daemon is running and waits for its Home');
            const jsonStatus = await runDaemon(env, 'status', '--json').result;
            expect(jsonStatus.code).toBe(0);
            expect.soft(JSON.parse(jsonStatus.stdout)).toMatchObject({
              daemon: { pid: published.pid, running: true, healthy: false, homeRoute: { carrier: null, ...state } },
            });
          }
        }
        if (closesTls) {
          const connectionCount = connections;
          // More network traffic while the command is still waiting proves it did not stop the daemon.
          await vi.waitFor(() => expect(connections).toBeGreaterThan(connectionCount), { timeout: 15_000 });
          expect(background.child.exitCode).toBeNull();
          expect(startingOutput).toContain('Starting daemon');
          if (withoutCertificate) {
            expect(startingOutput).not.toContain(reason);
            expect(startingOutput).not.toMatch(/certificate/iu);
          } else {
            expect.soft(startingOutput).toContain(reason);
          }
          await writeFile(checkpointFile, '');
        }
        if (gatewayRequiresCertificate) {
          await vi.waitFor(() => expect(background.child.exitCode).toBe(0), { timeout: 10_000 });
        }
        const result = await background.result;
        // The parent reports pending startup before its configured reporting checkpoint.
        expect.soft(result.code).toBe(0);
        const output = result.stdout + result.stderr;
        expectRemedy(output);
        if (closesTls || gatewayRequiresCertificate) {
          expect(output).toContain('The daemon is running and waits for its Home');
          if (withoutCertificate && !gatewayRequiresCertificate) expect(output).not.toMatch(/certificate/iu);
          else expect(output.split(reason)).toHaveLength(2);
        }
        if (gatewayRejection) {
          expect.soft(output).toContain('This computer keeps trying this address.');
          expect(sawRejectedClientCertificate).toBe(true);
          const requestCount = requests.length;
          await vi.waitFor(() => {
            expect(requests.slice(requestCount)).toContain('/v1/features/authenticated');
          }, { timeout: 15_000 });
        } else if (gatewayRequiresCertificate) {
          expect(requests).toContain('/v1/features');
          expect(requests).not.toContain('/v1/features/authenticated');
        } else {
          expect(requests).toEqual([]);
        }
        expect(await readDetachedPid()).toBe(published.pid);
        expect(await readDaemonState()).toMatchObject({ pid: published.pid, homeRoute: { carrier: null, ...state } });
        expect(() => process.kill(published.pid, 0)).not.toThrow();
      } finally {
        try {
          if (closesTls) await writeFile(checkpointFile, '');
          if (gatewayRequiresCertificate) background.child.kill();
          await background.result;
        } finally {
          const pid = await readDetachedPid();
          if (pid !== undefined) {
            try {
              process.kill(pid, 'SIGKILL');
            } catch (error) {
              if (!(error instanceof Error && 'code' in error && error.code === 'ESRCH')) throw error;
            }
          }
        }
      }
    });
  } finally {
    scope.restore();
    reloadConfiguration();
    await new Promise<void>(resolve => {
      gateway.close(() => resolve());
      gateway.closeAllConnections();
    });
    await Promise.all([server.cleanup(), client.cleanup()]);
  }
}, 205_000);
