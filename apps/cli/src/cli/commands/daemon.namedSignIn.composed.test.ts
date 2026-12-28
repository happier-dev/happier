import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile, readdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';

import { describe, expect, it } from 'vitest';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import { resolveInvocationUrlServerId } from '@/configuration/serverSelection';
import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { withTempDir } from '@/testkit/fs/tempDir';

describe('named daemon startup after persisted terminal pairing', () => {
  it('uses the credential saved by auth request and auth wait when named by its exact address', async () => {
    await withTempDir('happier-named-daemon-', async homeDir => {
      const identity = 'srv_named_pairing';
      const canonical = 'http://home.localhost:19500';
      const token = 'header.' + Buffer.from(JSON.stringify({ sub: 'fixture-account', session: 'fixture-session' })).toString('base64url') + '.' + randomUUID();
      let response: string | undefined;
      let registered: unknown;
      let receivedDaemonCredential = false;
      let forward = '';
      const home = createServer((request, reply) => {
        const path = request.url?.split('?')[0] ?? '';
        let body = '';
        request.on('data', chunk => { body += String(chunk); }).on('end', () => {
          reply.setHeader('content-type', 'application/json');
          if (path === '/v1/features' || path === '/v1/features/authenticated') return void reply.end(JSON.stringify({
            features: {},
            capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity } },
            homeConnectionDescriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: canonical,
              revision: 1, endpoints: [{ kind: 'https', url: forward }] },
          }));
          if (path === '/v1/account/encryption') return void reply.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
          if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return void reply.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({
            mode: 'plain', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' },
          })));
          if (path === '/v1/account/profile') return void reply.end(JSON.stringify({ id: 'fixture-account' }));
          if (path === '/v1/auth/ping' && request.headers.authorization === 'Bearer ' + token) {
            receivedDaemonCredential = true;
            return void reply.end(JSON.stringify({ success: true }));
          }
          if (path === '/v1/machines') return void reply.end(JSON.stringify({ machine: registered = {
            ...JSON.parse(body), metadataVersion: 0, daemonState: null, daemonStateVersion: 0, storageMode: 'plain',
          } }));
          if (path.startsWith('/v1/machines/')) return void reply.writeHead(registered ? 200 : 404).end(JSON.stringify(registered ? { machine: registered } : {}));
          if (path.endsWith('/claim')) return void reply.end(JSON.stringify({ state: 'authorized', serverIdentityId: identity, token, response }));
          if (path === '/v1/auth/request' && request.method === 'POST') return void reply.end(JSON.stringify({ state: 'requested', expiresAt: Date.now() + 240_000 }));
          if (path.startsWith('/v1/auth/request')) return void reply.end(JSON.stringify({ status: response ? 'authorized' : 'pending' }));
          reply.writeHead(404).end('{}');
        });
      });
      await new Promise<void>(ready => home.listen(0, '127.0.0.1', ready));
      forward = 'http://127.0.0.1:' + (home.address() as AddressInfo).port;
      const cliRoot = resolve(import.meta.dirname, '../../..');
      const run = (args: string[]) => new Promise<{ code: string | number; stdout: string; stderr: string }>(complete => {
        execFile(process.execPath, ['--conditions=happier-source', '--import',
          resolve(cliRoot, '../../packages/cli-common/registerSourceRuntime.mjs'),
          join(cliRoot, 'src/index.ts'), ...args], {
          cwd: cliRoot, timeout: 125_000,
          env: {
            PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: homeDir, USERPROFILE: homeDir,
            HAPPIER_HOME_DIR: homeDir, HAPPIER_NO_BROWSER_OPEN: '1', HAPPIER_LOG_LEVEL: 'warn',
            NODE_COMPILE_CACHE: process.env.NODE_COMPILE_CACHE,
          },
        }, (error, stdout, stderr) => complete({ code: error?.code ?? (error ? 'interrupted' : 0), stdout, stderr }));
      });

      try {
        const persisted = ['--server-url', forward, '--persist'];
        const requested = await run(['auth', 'request', '--json', ...persisted]);
        expect(requested.code, 'pairing request').toBe(0);
        const { publicKey, pairing } = JSON.parse(requested.stdout);
        response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
          terminalEphemeralPublicKey: Buffer.from(publicKey, 'base64'),
          pairingSecret: Buffer.from(pairing.secretB64Url, 'base64url'),
          createdAtMs: pairing.createdAtMs, expiresAtMs: pairing.expiresAtMs, randomBytes,
        })).toString('base64');
        const claimed = await run(['auth', 'wait', '--json', '--public-key', publicKey, ...persisted]);
        expect(claimed.code, 'pairing claim').toBe(0);
        expect(JSON.parse(claimed.stdout).success, 'pairing persisted the sign-in').toBe(true);

        const settingsFile = join(homeDir, 'settings.json');
        const signedInProfile = resolveInvocationUrlServerId(settingsFile, forward);
        const foreignProfile = resolveInvocationUrlServerId(settingsFile, forward, 'http://127.0.0.1:1');
        expect(foreignProfile, 'a foreign override cannot borrow the saved sign-in').not.toBe(signedInProfile);

        const named = ['--server-url', forward];
        const started = await run([...named, 'daemon', 'start', '--json']);
        expect(/no valid sign-in|daemon_authentication_required/.test(started.stdout + started.stderr),
          'the spawned daemon must accept the persisted sign-in').toBe(false);
        expect(started.code, 'daemon start command').toBe(0);
        expect(receivedDaemonCredential, 'the spawned daemon used its sign-in through the forwarder').toBe(true);
        const status = await run([...named, 'auth', 'status', '--json']);
        expect(JSON.parse(status.stdout).data?.authenticated, 'named sign-in status').toBe(true);
      } finally {
        const paths = await readdir(homeDir, { recursive: true }).catch(() => []);
        for (const path of paths.filter(name => /(?:^|\/)daemon\.state\.json$/.test(name))) {
          const state = await readFile(join(homeDir, path), 'utf8').then(JSON.parse).catch(() => null);
          if (typeof state?.pid === 'number' && state.pid > 1) {
            try { process.kill(state.pid, 'SIGTERM'); } catch { /* The fixture daemon already exited. */ }
          }
        }
        await new Promise<void>(ready => {
          home.close(() => ready());
          home.closeAllConnections();
        });
      }
    });
  }, 240_000);
});
