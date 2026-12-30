import { X509Certificate } from 'node:crypto';
import { createServer } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import { getCACertificates, setDefaultCACertificates, type TLSSocket } from 'node:tls';
import type { SpawnOptions } from 'child_process';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ServerSetEnvelopeSchema } from '@happier-dev/protocol';

import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { signInWithCliHomeCertificate } from '@/auth/cliHomeCertificateSignIn';
import { prepareDaemonHomeIrohTransport, resolveCurrentDaemonHomeProfile } from '@/daemon/peer/iroh/daemonHomeIrohTransport';
import { applyEphemeralServerSelectionFromPrefixArgs } from '@/server/serverSelection';
import { resolveTerminalAuthHomeTarget } from '@/ui/authHomeTarget';
import { fetchWithConfiguredHomeTransport } from '@/utils/proxy/resolveHomeTransportForUrl';
import { configuration, reloadConfiguration } from '@/configuration';
import { updateSettings, writeCredentialsTokenOnlyForServerId } from '@/persistence';
import { parseOrganizationPolicyV1 } from '@happier-dev/protocol/organizationPolicy/organizationPolicyV1';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor, getServerProfile, setServerProfileClientCertificate, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { spawnDetachedDaemonStartSync } from '@/daemon/runtime/spawnDetachedDaemonStartSync';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { reserveEphemeralPort } from '@/testkit/http/portUtils';
import { captureConsoleLogAndMuteStdout } from '@/testkit/logger/captureOutput';
import { createFileHomeConnectionDescriptorContinuityStore, createHomeConnectionDescriptorContentKey } from '../../../../server/sources/app/features/homeConnectionDescriptorContinuity';
import { readHomeConnectionDescriptor, resetHomeConnectionDescriptorRevisionOwnerForTests } from '../../../../server/sources/app/features/homeConnectionDescriptorPublication';
import { createEphemeralTlsServerFixture } from '../../../../../packages/tests/src/testkit/tls/ephemeralTlsServerFixture.mjs';
import { handleServerCommand } from './server';

const launches = vi.hoisted(() => [] as Array<Readonly<{ args: readonly string[]; env: NodeJS.ProcessEnv | undefined }>>);

// Replace the Linux process observation and detached launch boundaries. Publication,
// disk continuity, HTTP, profile admission and launch resolution stay real.
vi.mock('@happier-dev/cli-common/process', async importOriginal => {
  const actual = await importOriginal<typeof import('@happier-dev/cli-common/process')>();
  const execFileWithDeadline: typeof actual.execFileWithDeadline = async (command, args, options) => {
    if (command === 'systemctl' && args[0] === '--user' && args[1] === 'show' && args.includes('--property=ControlGroup')) {
      return { stdout: 'ControlGroup=/user.slice/user-1000.slice/user@1000.service\nVersion=255\n', stderr: '' };
    }
    return actual.execFileWithDeadline(command, args, options);
  };
  return { ...actual, execFileWithDeadline };
});
vi.mock('child_process', async importOriginal => {
  const actual = await importOriginal<typeof import('child_process')>();
  return {
    ...actual,
    spawn: (command: string, args: string[] | SpawnOptions = [], options?: SpawnOptions) => {
      if (!Array.isArray(args)) return actual.spawn(command, args);
      if (!args.includes('start-sync')) return actual.spawn(command, args, options ?? {});
      launches.push({ args, env: options?.env });
      const child = new actual.ChildProcess();
      queueMicrotask(() => child.emit('spawn'));
      return child;
    },
  };
});

const certificateHomeIdentity = 'srv_certificate_home';

type SavedGatewayFailure = 'reset' | 'terminal refusal' | 401 | 403;

async function withCertificateHome(run: (home: Readonly<{
  saved: string;
  announced: string;
  profileId: string;
  output: ReturnType<typeof captureConsoleLogAndMuteStdout>;
  requests: ReadonlyArray<Readonly<{ route: string; path: string | undefined; certificate: string }>>;
  failSavedGateway(failure: SavedGatewayFailure | undefined): void;
  interruptSavedCertificate(failure: 'missing' | 'refused'): Promise<() => Promise<void>>;
  replaceCertificate(): Promise<void>;
  closeSavedGateway(): Promise<void>;
  removeCertificate(): Promise<void>;
  siblingCertificate: NonNullable<Awaited<ReturnType<typeof getServerProfile>>['clientCertificate']>;
}>) => Promise<void>, options: Readonly<{ requireBothCertificates?: boolean; localSignIn?: boolean; inferredSavedAddress?: boolean }> = {}): Promise<void> {
  const { requireBothCertificates, localSignIn, inferredSavedAddress } = options;
  await withTempDir('happier-two-address-certificate-home-', async homeDir => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
      'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
    const output = captureConsoleLogAndMuteStdout();
    const previousExitCode = process.exitCode;
    const trusted = getCACertificates('default');
    const [server, original, replacement] = await Promise.all([
      createEphemeralTlsServerFixture(),
      createEphemeralTlsServerFixture({ usage: 'client' }),
      createEphemeralTlsServerFixture({ usage: 'client' }),
    ]);
    const [key, cert, serverCA, originalCA, replacementCA, originalCert, replacementCert] = await Promise.all([
      readFile(server.privateKeyPath), readFile(server.leafCertificatePath), readFile(server.caCertificatePath, 'utf8'),
      readFile(original.caCertificatePath), readFile(replacement.caCertificatePath),
      readFile(original.leafCertificatePath), readFile(replacement.leafCertificatePath),
    ]);
    const originalFingerprint = new X509Certificate(originalCert).fingerprint256;
    const replacementFingerprint = new X509Certificate(replacementCert).fingerprint256;
    let announced: string;
    let refuseSavedCertificate = false;
    let savedGatewayFailure: SavedGatewayFailure | undefined;
    const requests: Array<{ route: string; path: string | undefined; certificate: string }> = [];
    const gateways = (['announced', 'saved'] as const).map(route => createHttpsServer({
      key, cert, ca: [originalCA, replacementCA], requestCert: true, rejectUnauthorized: false,
    }, (request, response) => {
      const socket = request.socket as TLSSocket;
      const fingerprint = socket.authorized ? socket.getPeerCertificate().fingerprint256 : undefined;
      const certificate = fingerprint === originalFingerprint ? 'original'
        : fingerprint === replacementFingerprint ? 'replacement' : 'none';
      requests.push({ route, path: request.url, certificate });
      response.setHeader('content-type', 'application/json');
      if (route === 'saved' && savedGatewayFailure === 'reset') {
        request.socket.destroy();
        return;
      }
      if (route === 'saved' && savedGatewayFailure === 'terminal refusal') {
        response.writeHead(403).end(JSON.stringify({ error: 'forbidden' }));
        return;
      }
      if (route === 'saved' && request.url === '/v1/auth/ping' && typeof savedGatewayFailure === 'number') {
        response.writeHead(savedGatewayFailure).end(JSON.stringify({
          error: savedGatewayFailure === 401 ? 'account_access_revoked' : 'forbidden',
        }));
        return;
      }
      if (route === 'saved' && refuseSavedCertificate) {
        response.writeHead(400).end();
        return;
      }
      // The inferred route may recover at the declared HTTPS gateway without a client certificate there.
      const requiresCertificate = requireBothCertificates && (route === 'saved' || !inferredSavedAddress);
      if (requiresCertificate && certificate !== (route === 'announced' ? 'original' : 'replacement')) {
        response.writeHead(400).end();
        return;
      }
      if (request.url === '/v1/auth/mtls') {
        if (route === 'saved' && certificate === 'original') {
          response.writeHead(409).end(JSON.stringify({ error: 'restore-required' }));
        } else {
          response.writeHead(401).end();
        }
      } else if (request.url?.startsWith('/v1/features')) {
        response.end(JSON.stringify({ features: {}, capabilities: {
          serverIdentity: { serverIdentityId: certificateHomeIdentity },
          server: { canonicalServerUrl: announced },
        } }));
      } else {
        response.end(JSON.stringify({ route, certificate }));
      }
    }));
    try {
      const [announcedOrigin, saved] = await Promise.all(gateways.map(async gateway => {
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const address = gateway.address();
        if (!address || typeof address === 'string') throw new Error('Gateway did not bind');
        return `https://127.0.0.1:${address.port}`;
      }));
      announced = announcedOrigin;
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        NO_PROXY: '127.0.0.1' });
      setDefaultCACertificates([...trusted, serverCA]);
      reloadConfiguration();
      if (requireBothCertificates && !inferredSavedAddress) {
        await handleServerCommand(['add', '--name', 'Announced Home', '--server-url', announced, '--no-use', '--yes', '--json',
          '--client-certificate', original.leafCertificatePath, '--client-key', original.privateKeyPath]);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_add' });
        output.logs.length = 0;
      }
      const savedFiles = requireBothCertificates ? replacement : original;
      if (inferredSavedAddress) {
        const profile = await addServerProfile({ name: 'Certificate Home', serverUrl: saved, webappUrl: announced, use: true,
          clientCertificate: { origin: saved, certificatePath: savedFiles.leafCertificatePath, keyPath: savedFiles.privateKeyPath } });
        await updateSettings(current => ({
          ...current,
          servers: {
            ...current.servers,
            [profile.id]: { ...current.servers?.[profile.id], publicServerUrl: announced, localServerUrl: announced },
          },
        }));
      } else {
        const addressArgs = localSignIn
          ? ['--server-url', announced, '--local-server-url', saved]
          : ['--server-url', saved];
        await handleServerCommand(['add', '--name', 'Certificate Home', ...addressArgs, '--use', '--yes', '--json',
          '--client-certificate', savedFiles.leafCertificatePath, '--client-key', savedFiles.privateKeyPath]);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_add' });
      }
      const { id: profileId } = await getServerProfile('Certificate Home');
      reloadConfiguration();
      await run({ saved, announced, profileId, output, requests,
        failSavedGateway(failure) { savedGatewayFailure = failure; },
        async interruptSavedCertificate(failure) {
        if (failure === 'refused') {
          refuseSavedCertificate = true;
          return async () => { refuseSavedCertificate = false; };
        }
        const missingPath = savedFiles.leafCertificatePath + '.missing';
        await rename(savedFiles.leafCertificatePath, missingPath);
        return async () => { await rename(missingPath, savedFiles.leafCertificatePath); };
      }, siblingCertificate: {
        origin: saved, certificatePath: replacement.leafCertificatePath, keyPath: replacement.privateKeyPath,
      }, async removeCertificate() {
        output.logs.length = 0;
        await handleServerCommand(['set', '--server-id', profileId, '--remove-client-certificate', '--json']);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set' });
      }, async closeSavedGateway() {
        gateways[1].closeAllConnections();
        await new Promise<void>(resolve => gateways[1].close(() => resolve()));
      }, async replaceCertificate() {
        output.logs.length = 0;
        await handleServerCommand(['set', '--server-id', profileId, '--client-certificate', replacement.leafCertificatePath,
          '--client-key', replacement.privateKeyPath, '--json']);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set' });
      } });
    } finally {
      setDefaultCACertificates(trusted);
      output.restore();
      process.exitCode = previousExitCode;
      env.restore();
      reloadConfiguration();
      await Promise.all(gateways.map(async gateway => {
        if (!gateway.listening) return;
        gateway.closeAllConnections();
        await new Promise(resolve => gateway.close(resolve));
      }));
      await Promise.all([server.cleanup(), original.cleanup(), replacement.cleanup()]);
    }
  });
}

describe('certificate Home saved at a second HTTPS address', () => {
  it('uses the saved certificate for prefixed sign-in before pairing', async () => {
    await withCertificateHome(async ({ saved, announced }) => {
      const signIn = async () => {
        const target = await resolveTerminalAuthHomeTarget();
        if (!target) throw new Error('Missing Home target');
        return await signInWithCliHomeCertificate({
          method: 'certificate', target, canonicalServerUrl: target.canonicalAuthUrl,
          runtime: { runtimeOrigin: target.applicationUrl, carrier: 'https', authenticatedCredentialDestination: null },
          serverId: configuration.activeServerId, serverIdentityId: certificateHomeIdentity, automatic: false, current: () => true,
        });
      };

      await expect(signIn()).resolves.toEqual({ kind: 'restore' });
      const { rest } = await applyEphemeralServerSelectionFromPrefixArgs(['--server-url', saved, 'auth', 'login']);
      expect(rest).toEqual(['auth', 'login']);
      await expect(signIn()).resolves.toEqual({ kind: 'restore' });
      const other = await fetchWithConfiguredHomeTransport(`${announced}/certificate`);
      await expect(other.json()).resolves.toEqual({ route: 'announced', certificate: 'none' });
    });
  });

  it('uses the replacement certificate at the pairing address after bare daemon startup', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, replaceCertificate }) => {
      const token = 'fixture-daemon-sign-in';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await replaceCertificate();
      await adoptServerProfileHomeConnectionDescriptor({
        expectedProfileId: profileId, observation: 'exact',
        descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
          endpoints: [{ kind: 'https', url: announced }] },
      });
      reloadConfiguration();

      const transport = await prepareDaemonHomeIrohTransport({ runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token });
      try {
        const response = await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/machines/test-machine`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        await expect(response.json()).resolves.toEqual({ route: 'saved', certificate: 'replacement' });
        expect(resolveServerHttpBaseUrl()).toBe(saved);
      } finally {
        await transport.release();
      }
    });
  });
  it('uses the certificate saved at the announced address when the sign-in address is down', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, closeSavedGateway }) => {
      const token = 'fixture-daemon-sign-in';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await adoptServerProfileHomeConnectionDescriptor({
        expectedProfileId: profileId, observation: 'exact',
        descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
          endpoints: [{ kind: 'https', url: announced }] },
      });
      const announcedProfile = await getServerProfile('Announced Home');
      expect(announcedProfile.clientCertificate?.origin).toBe(announced);
      expect((await getServerProfile(profileId)).clientCertificate?.origin).toBe(saved);
      reloadConfiguration();

      const current = await prepareDaemonHomeIrohTransport({ runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token });
      try {
        expect(resolveServerHttpBaseUrl()).toBe(saved);
      } finally {
        await current.release();
      }

      await closeSavedGateway();
      reloadConfiguration();
      const cancellation = new AbortController();
      const replacement = await prepareDaemonHomeIrohTransport({
        runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token, signal: cancellation.signal,
        observeUnavailable: () => cancellation.abort(),
      });
      try {
        expect(resolveServerHttpBaseUrl()).toBe(announced);
        const response = await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/v1/machines/test-machine`);
        await expect(response.json()).resolves.toEqual({ route: 'announced', certificate: 'original' });
      } finally {
        await replacement.release();
      }
    }, { requireBothCertificates: true });
  });

  it.each(['missing', 'refused'] as const)(
    'retries the saved daemon address when its client certificate is %s',
    async failure => {
      await withCertificateHome(async ({ saved, announced, profileId, requests, interruptSavedCertificate, closeSavedGateway }) => {
        const token = 'fixture-daemon-sign-in';
        await writeCredentialsTokenOnlyForServerId(profileId, { token });
        await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profileId, observation: 'exact',
          descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
            endpoints: [{ kind: 'https', url: announced }] },
        });
        reloadConfiguration();
        const start = async () => await prepareDaemonHomeIrohTransport({
          runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token,
        });
        const transport = await start();
        try {
          expect(resolveServerHttpBaseUrl()).toBe(saved);
          const repair = await interruptSavedCertificate(failure);
          try {
            const before = requests.length;
            const expectedFailure = failure === 'missing'
              ? { code: 'client_certificate_unavailable', reason: 'missing', retryable: true }
              : { code: 'home_readiness_refused', reason: 'gateway_refusal', status: 400, retryable: true };
            for (let attempt = 0; attempt < 2; attempt++) {
              await expect(transport.reacquire()).resolves.toMatchObject({
                status: 'server_unreachable', failure: expectedFailure,
              });
              expect(resolveServerHttpBaseUrl()).toBe(saved);
            }
            expect(requests.slice(before).map(request => request.route)).toEqual(failure === 'missing' ? [] : ['saved', 'saved']);
          } finally {
            await repair();
          }
          await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
          expect(resolveServerHttpBaseUrl()).toBe(saved);

          if (failure === 'refused') {
            await closeSavedGateway();
            await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
            expect(resolveServerHttpBaseUrl()).toBe(announced);
          }
        } finally {
          await transport.release();
        }

        if (failure === 'missing') {
          const repair = await interruptSavedCertificate(failure);
          try {
            reloadConfiguration();
            const cancellation = new AbortController();
            const observeUnavailable = vi.fn<NonNullable<Parameters<typeof prepareDaemonHomeIrohTransport>[0]['observeUnavailable']>>(
              readiness => { if (readiness.status === 'server_unreachable') cancellation.abort(); },
            );
            const before = requests.length;
            const restarted = prepareDaemonHomeIrohTransport({
              runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token,
              signal: cancellation.signal, observeUnavailable,
            });
            await expect(restarted.then(async running => {
              await running.release();
            })).rejects.toThrow('Home transport is released');
            expect(observeUnavailable).toHaveBeenCalledWith(expect.objectContaining({
              failure: { code: 'client_certificate_unavailable', reason: 'missing', retryable: true },
            }));
            expect(requests.length - before).toBe(0);
          } finally {
            await repair();
          }
        }
      }, { requireBothCertificates: true });
    },
  );

  it.each([['reset', 'inferred'], ['reset', 'named'], ['terminal refusal', 'named'], [401, 'named'], [403, 'named']] as const)(
    'handles saved gateway failure %s for a %s address',
    async (failure, address) => {
      await withCertificateHome(async ({ saved, announced, profileId, requests, failSavedGateway }) => {
        const token = 'fixture-daemon-sign-in';
        await writeCredentialsTokenOnlyForServerId(profileId, { token });
        await adoptServerProfileHomeConnectionDescriptor({
          expectedProfileId: profileId, observation: 'exact',
          descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
            endpoints: [{ kind: 'https', url: announced }, { kind: 'iroh', endpointId: 'a'.repeat(64) }] },
        });
        reloadConfiguration();
        const ensureHomeTunnel = vi.fn(async () => { throw new Error('Unexpected peer acquisition'); });
        const transport = await prepareDaemonHomeIrohTransport({
          runtime: { ensureHomeTunnel }, applicationCarrierEligibility: 'automatic',
          profile: await resolveCurrentDaemonHomeProfile(), token,
        });
        try {
          expect(resolveServerHttpBaseUrl()).toBe(saved);
          const before = requests.length;
          failSavedGateway(failure);
          if (failure === 'reset' && address === 'inferred') {
            await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
            expect(resolveServerHttpBaseUrl()).toBe(announced);
            expect(requests.slice(before).filter(request => request.path?.startsWith('/v1/features')).map(request => request.route))
              .toEqual(['saved', 'announced']);
          } else {
            const refusal = failure === 'reset'
              ? { status: 'server_unreachable', failure: { retryable: true } }
              : failure === 'terminal refusal'
              ? { status: 'server_unreachable', failure: { code: 'home_readiness_refused', status: 403, retryable: false } }
              : { status: 'auth_failed', statusCode: failure, ...(failure === 401 ? { reasonCode: 'account_access_revoked' } : {}) };
            for (let attempt = 0; attempt < 2; attempt++) {
              await expect(transport.reacquire()).resolves.toMatchObject(refusal);
              expect(resolveServerHttpBaseUrl()).toBe(saved);
            }
            const refusedRequests = failure === 'reset' || failure === 'terminal refusal' ? ['saved:/v1/features'] : ['saved:/v1/features', 'saved:/v1/auth/ping'];
            expect(requests.slice(before).map(request => `${request.route}:${request.path?.split('?')[0]}`))
              .toEqual([...refusedRequests, ...refusedRequests]);

            failSavedGateway(undefined);
            await expect(transport.reacquire()).resolves.toEqual({ status: 'ready' });
            expect(resolveServerHttpBaseUrl()).toBe(saved);
            expect(requests.slice(before + 2 * refusedRequests.length).map(request => request.route))
              .toEqual(['saved', 'saved']);
          }
          expect(ensureHomeTunnel.mock.calls.length).toBe(0);
        } finally {
          await transport.release();
        }
      }, { requireBothCertificates: true, inferredSavedAddress: address === 'inferred' });
    },
  );

  it('tests the saved sign-in address with its own certificate and reports the tested URL', async () => {
    await withCertificateHome(async ({ saved, announced, profileId, output, requests }) => {
      await adoptServerProfileHomeConnectionDescriptor({
        expectedProfileId: profileId, observation: 'exact',
        descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
          endpoints: [{ kind: 'https', url: announced }] },
      });
      reloadConfiguration();
      output.logs.length = 0;
      const before = requests.length;
      await handleServerCommand(['test', profileId, '--json']);
      expect(JSON.parse(output.logs.join('\n'))).toMatchObject({
        ok: true, kind: 'server_test', data: { ok: true, url: saved + '/health' },
      });
      expect(requests.slice(before)).toEqual([{ route: 'saved', path: '/health', certificate: 'replacement' }]);

      output.logs.length = 0;
      await handleServerCommand(['test', profileId]);
      expect(output.logs[0]).toContain(saved);
      expect(output.logs.join('\n')).not.toContain(announced);
    }, { requireBothCertificates: true });
  });

  it('uses the saved canonical certificate when the environment names that address', async () => {
    await withCertificateHome(async ({ saved, announced, profileId }) => {
      const token = 'fixture-daemon-sign-in';
      await writeCredentialsTokenOnlyForServerId(profileId, { token });
      await adoptServerProfileHomeConnectionDescriptor({
        expectedProfileId: profileId, observation: 'exact',
        descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: saved,
          endpoints: [{ kind: 'https', url: announced }] },
      });
      const env = createEnvKeyScope(['HAPPIER_SERVER_URL']);
      env.patch({ HAPPIER_SERVER_URL: saved });
      reloadConfiguration();
      try {
        const transport = await prepareDaemonHomeIrohTransport({ runtime: null, profile: await resolveCurrentDaemonHomeProfile(), token });
        try {
          expect(resolveServerHttpBaseUrl()).toBe(saved);
          const response = await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/certificate`);
          await expect(response.json()).resolves.toEqual({ route: 'saved', certificate: 'original' });
        } finally {
          await transport.release();
        }
      } finally {
        env.restore();
        reloadConfiguration();
      }
    });
  });

  it.each(['server', 'pairing', 'local'] as const)(
    'sends no other profile certificate to its own %s address after removal',
    async address => {
      await withCertificateHome(async ({ saved, announced, profileId, siblingCertificate, removeCertificate }) => {
        if (address === 'pairing') {
          await adoptServerProfileHomeConnectionDescriptor({
            expectedProfileId: profileId, observation: 'exact',
            descriptor: { v: 1, revision: 1, homeServerIdentityId: certificateHomeIdentity, canonicalServerUrl: announced,
              endpoints: [{ kind: 'https', url: announced }] },
          });
        }
        const sibling = await addServerProfile({
          name: 'Another Account', serverUrl: saved, webappUrl: saved, clientCertificate: siblingCertificate, use: false,
        });
        expect(sibling.id).not.toBe(profileId);
        reloadConfiguration();
        const before = await fetchWithConfiguredHomeTransport(`${saved}/certificate`);
        await expect(before.json()).resolves.toEqual({ route: 'saved', certificate: 'original' });

        await removeCertificate();

        const after = await fetchWithConfiguredHomeTransport(`${saved}/certificate`);
        await expect(after.json()).resolves.toEqual({ route: 'saved', certificate: 'none' });
      }, { localSignIn: address === 'local' });
    },
  );
});

describe('Home endpoint publication → server set → daemon launch', () => {
  afterEach(() => {
    launches.length = 0;
    resetHomeConnectionDescriptorRevisionOwnerForTests();
  });

  it.each(['https', 'http'] as const)('tests announced HTTPS when the fixed %s address is closed and Reach moved', async scheme => {
    await withTempDir('happier-cli-home-reach-move-', async homeDir => {
      const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
      const output = captureConsoleLogAndMuteStdout();
      const previousExitCode = process.exitCode;
      const trustedCas = getCACertificates('default');
      const fixture = await createEphemeralTlsServerFixture();
      const endpoint = createHttpsServer({
        key: await readFile(fixture.privateKeyPath),
        cert: await readFile(fixture.leafCertificatePath),
      }, (request, response) => {
        if (request.url !== '/health') {
          response.writeHead(404).end();
          return;
        }
        response.setHeader('content-type', 'application/json');
        response.end(JSON.stringify({ version: '1.2.3' }));
      });
      try {
        await new Promise<void>(resolve => endpoint.listen(0, '127.0.0.1', resolve));
        const address = endpoint.address();
        if (!address || typeof address === 'string') throw new Error('HTTPS Reach fixture did not bind');
        const reachUrl = `https://127.0.0.1:${address.port}`;
        const fixedUrl = `${scheme}://127.0.0.1:${await reserveEphemeralPort()}`;
        env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
          NO_PROXY: '127.0.0.1' });
        setDefaultCACertificates([...trustedCas, await readFile(fixture.caCertificatePath, 'utf8')]);
        reloadConfiguration();
        await expect(fetchWithConfiguredHomeTransport(`${fixedUrl}/health`)).rejects.toMatchObject({
          cause: { code: 'ECONNREFUSED' },
        });

        const continuityStore = createFileHomeConnectionDescriptorContinuityStore(join(homeDir, 'server', 'home.descriptor.json'));
        const publish = (publicUrl: string) => readHomeConnectionDescriptor({
          env: { HAPPIER_SERVER_IDENTITY_ID: 'srv_home_reach_move',
            HAPPIER_CANONICAL_SERVER_URL: fixedUrl, HAPPIER_PUBLIC_SERVER_URL: publicUrl },
          continuityStore, visibility: 'authenticated',
          resolveIrohEndpointState: () => ({ status: 'not-composed', snapshot: null, failureReason: null }),
        });
        expect(await publish(fixedUrl)).toMatchObject({
          canonicalServerUrl: fixedUrl, endpoints: [{ kind: 'https', url: fixedUrl }],
        });
        const descriptor = await publish(reachUrl);
        expect(descriptor).toMatchObject({
          canonicalServerUrl: fixedUrl, endpoints: [{ kind: 'https', url: reachUrl }],
        });
        if (!descriptor) throw new Error('Missing published Home descriptor');
        await adoptServerProfileHomeConnectionDescriptor({ descriptor, observation: 'exact', use: true });

        // A later CLI process reads the saved profile without any one-command overrides.
        reloadConfiguration();
        expect(configuration.serverUrl).toBe(fixedUrl);
        const args = scheme === 'http' ? ['test', configuration.activeServerId, '--json'] : ['test', '--json'];
        await handleServerCommand(args);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({
          ok: true, kind: 'server_test', data: { ok: true, url: `${reachUrl}/health`, version: '1.2.3' },
        });
        const response = await fetchWithConfiguredHomeTransport(`${resolveServerHttpBaseUrl()}/health`);
        await expect(response.json()).resolves.toEqual({ version: '1.2.3' });
      } finally {
        setDefaultCACertificates(trustedCas);
        output.restore();
        process.exitCode = previousExitCode;
        env.restore();
        reloadConfiguration();
        endpoint.closeAllConnections();
        await new Promise(resolve => endpoint.close(resolve));
        await fixture.cleanup();
      }
    });
  });

  it('names the certificate options when an HTTPS gateway refuses a computer that brings none', async () => {
    await withTempDir('happier-home-certificate-option-', async homeDir => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
      const previousExitCode = process.exitCode;
      const output = captureConsoleLogAndMuteStdout();
      const fixture = await createEphemeralTlsServerFixture();
      const [key, cert, ca] = await Promise.all([readFile(fixture.privateKeyPath), readFile(fixture.leafCertificatePath),
        readFile(fixture.caCertificatePath, 'utf8')]);
      const trusted = getCACertificates('default');
      const gateway = createHttpsServer({ key, cert }, (_request, response) => { response.writeHead(400).end(); });
      try {
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const address = gateway.address();
        if (!address || typeof address === 'string') throw new Error('Gateway did not bind');
        setDefaultCACertificates([...trusted, ca]);
        scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: '127.0.0.1' });
        reloadConfiguration();
        await handleServerCommand(['add', '--name', 'GatewayHome', '--server-url', `https://127.0.0.1:${address.port}`, '--no-use', '--json']);
        const envelope = JSON.parse(output.logs.join('\n'));
        expect(envelope).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
        expect(envelope.error.message).toMatch(/--client-certificate .*--client-key/u);
      } finally {
        setDefaultCACertificates(trusted);
        output.restore();
        process.exitCode = previousExitCode;
        scope.restore();
        reloadConfiguration();
        gateway.closeAllConnections();
        await new Promise(resolve => gateway.close(resolve));
        await fixture.cleanup();
      }
    });
  });

  it('reports a missing client certificate before discovery can save a protected Home', async () => {
    await withTempDir('happier-home-client-certificate-', async homeDir => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
      const previousExitCode = process.exitCode;
      const output = captureConsoleLogAndMuteStdout();
      const certificatePath = join(homeDir, 'machine.crt');
      const keyPath = join(homeDir, 'machine.key');
      try {
        scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();

        await handleServerCommand(['add', '--name', 'CertificateHome', '--server-url', 'https://127.0.0.1:1',
          '--client-certificate', certificatePath, '--client-key', keyPath, '--no-use', '--json']);
        const envelope = JSON.parse(output.logs.join('\n'));
        expect(envelope).toMatchObject({
          ok: false, kind: 'server_add', error: { code: 'client_certificate_unavailable' },
        });
        expect(envelope.error.message).not.toContain(certificatePath);
        expect(envelope.error.message).not.toContain(keyPath);
        await expect(getServerProfile('CertificateHome')).rejects.toThrow();
      } finally {
        output.restore();
        process.exitCode = previousExitCode;
        scope.restore();
        reloadConfiguration();
      }
    });
  });

  // The files are the person's own choice, so a Home that is off only postpones the check. A gateway that answers and
  // refuses the certificate still keeps the profile as it was.
  it('saves certificate files while the Home is off, and keeps the current ones when its gateway refuses the new ones', async () => {
    await withTempDir('happier-home-certificate-offline-', async homeDir => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
      const previousExitCode = process.exitCode;
      const output = captureConsoleLogAndMuteStdout();
      const notices = vi.spyOn(console, 'error').mockImplementation(() => {});
      const [fixture, replacement] = await Promise.all([createEphemeralTlsServerFixture(), createEphemeralTlsServerFixture()]);
      const trusted = getCACertificates('default');
      let status = 400;
      const gateway = createHttpsServer({ key: await readFile(fixture.privateKeyPath), cert: await readFile(fixture.leafCertificatePath) },
        (_request, response) => { response.writeHead(status).end(); });
      const run = async (args: string[]) => {
        output.logs.length = 0;
        notices.mockClear();
        await handleServerCommand([...args, '--json']);
        return JSON.parse(output.logs.join('\n'));
      };
      const add = (name: string, url: string) => ['add', '--name', name, '--server-url', url, '--no-use',
        '--client-certificate', fixture.leafCertificatePath, '--client-key', fixture.privateKeyPath];
      const replace = (serverId: string) => ['set', '--server-id', serverId,
        '--client-certificate', replacement.leafCertificatePath, '--client-key', replacement.privateKeyPath];
      try {
        scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
          HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined, NO_PROXY: 'localhost' });
        reloadConfiguration();
        setDefaultCACertificates([...trusted, await readFile(fixture.caCertificatePath, 'utf8')]);

        // A port that was free a moment ago; fetch never even dials port 1.
        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const free = gateway.address();
        if (!free || typeof free === 'string') throw new Error('Gateway did not bind');
        const offOrigin = `https://localhost:${free.port}`;
        await new Promise(resolve => gateway.close(resolve));
        // As without a certificate: refused unless the person passes --yes.
        expect(await run(add('Off', offOrigin))).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
        const added = await run([...add('Off', offOrigin + '/home'), '--yes']);
        expect(added).toMatchObject({ ok: true, kind: 'server_add' });
        expect(notices).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`saved for ${offOrigin} without a check`));
        const offId: string = added.data.created.id;
        expect(await run(replace(offId))).toMatchObject({ ok: true, kind: 'server_set', data: { profile: { id: offId } } });
        expect(notices).toHaveBeenCalledExactlyOnceWith(expect.stringContaining(`saved for ${offOrigin} without a check`));
        expect((await getServerProfile(offId)).clientCertificate).toMatchObject({ certificatePath: replacement.leafCertificatePath });

        await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
        const address = gateway.address();
        if (!address || typeof address === 'string') throw new Error('Gateway did not bind');
        const origin = `https://localhost:${address.port}`;
        expect(await run([...add('Refused', origin), '--yes'])).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
        await expect(getServerProfile('Refused')).rejects.toThrow();
        // The gateway let the certificate through and only the Home behind it is off.
        status = 502;
        const behind = await run([...add('Behind', origin), '--yes']);
        expect(behind).toMatchObject({ ok: true, kind: 'server_add' });
        status = 400;
        expect(await run(replace(behind.data.created.id))).toMatchObject({ ok: false, error: { code: 'server_unreachable' } });
        expect((await getServerProfile(behind.data.created.id)).clientCertificate).toMatchObject({ certificatePath: fixture.leafCertificatePath });
      } finally {
        setDefaultCACertificates(trusted);
        notices.mockRestore();
        output.restore();
        process.exitCode = previousExitCode;
        scope.restore();
        reloadConfiguration();
        if (gateway.listening) {
          gateway.closeAllConnections();
          await new Promise(resolve => gateway.close(resolve));
        }
        await Promise.all([fixture.cleanup(), replacement.cleanup()]);
      }
    });
  });

  it.each(['saved address', 'explicit local address', 'announced address', 'announced address with a local override', 'locked Home policy'] as const)(
    'configures a certificate by profile ID with the %s', async route => {
      await withTempDir('happier-home-replace-route-', async homeDir => {
        const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
          'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
        const previousExitCode = process.exitCode;
        const output = captureConsoleLogAndMuteStdout();
        const fixture = await createEphemeralTlsServerFixture();
        const previousPolicy = configuration.organizationPolicy;
        const trusted = getCACertificates('default');
        const requests: string[] = [];
        const gateway = createHttpsServer({
          key: await readFile(fixture.privateKeyPath), cert: await readFile(fixture.leafCertificatePath),
        }, (request, response) => {
          requests.push(request.headers.host ?? '');
          response.end(JSON.stringify({ version: '1.0.0' }));
        });
        try {
          await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
          const address = gateway.address();
          if (!address || typeof address === 'string') throw new Error('Gateway did not bind');
          const saved = `https://127.0.0.1:${address.port}`;
          const announced = route === 'locked Home policy' ? 'https://company.example' : `https://localhost:${address.port}`;
          scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
            HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
            NO_PROXY: '127.0.0.1,localhost' });
          reloadConfiguration();
          setDefaultCACertificates([...trusted, await readFile(fixture.caCertificatePath, 'utf8')]);

          const id = 'certificate-home';
          const replacesAnnounced = route === 'announced address' || route === 'announced address with a local override';
          const hasLocalOverride = route === 'explicit local address' || route === 'announced address with a local override'
            || route === 'locked Home policy';
          const certificate = { certificatePath: fixture.leafCertificatePath, keyPath: fixture.privateKeyPath };
          await setServerProfileEndpointsById({
            id, name: 'Certificate Home', serverUrl: replacesAnnounced || hasLocalOverride ? announced : saved,
            ...(hasLocalOverride && !replacesAnnounced ? { localServerUrl: saved } : {}),
            webappUrl: announced, use: false,
          });
          const previousCertificate = replacesAnnounced
            ? await createEphemeralTlsServerFixture({ usage: 'client' })
            : undefined;
          try {
            if (previousCertificate) {
              await setServerProfileClientCertificate({ serverId: id, credential: {
                certificatePath: previousCertificate.leafCertificatePath, keyPath: previousCertificate.privateKeyPath,
              } });
              expect(requests.splice(0)).toEqual([new URL(announced).host]);
              // Model a persisted pairing address from before the announced route was adopted.
              await updateSettings(current => ({
                ...current,
                servers: { ...current.servers, [id]: {
                  ...current.servers![id], serverUrl: saved, ...(hasLocalOverride ? { localServerUrl: saved } : {}),
                } },
              }));
            }
            await adoptServerProfileHomeConnectionDescriptor({
              expectedProfileId: id, observation: 'exact',
              descriptor: { v: 1, revision: 1, homeServerIdentityId: 'srv_certificate_home',
                canonicalServerUrl: announced, endpoints: [{ kind: 'https', url: announced }] },
            });
            expect((await getServerProfile(id)).serverUrl).toBe(announced);

            if (route === 'locked Home policy') {
              Object.defineProperty(configuration, 'organizationPolicy', { value: parseOrganizationPolicyV1(JSON.stringify({
                schemaVersion: 1, organization: 'Example', home: { url: announced, locked: true },
              })) });
              await expect(setServerProfileClientCertificate({ serverId: id, credential: certificate })).rejects.toMatchObject({
                code: 'organization_policy_locked',
              });
              expect(requests).toEqual([]);
              expect((await getServerProfile(id)).clientCertificate).toBeUndefined();
              return;
            }

            await handleServerCommand(['set', '--server-id', id, '--client-certificate', certificate.certificatePath,
              '--client-key', certificate.keyPath, '--json']);
            expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set', data: { used: false } });
            const chosen = replacesAnnounced ? announced : saved;
            expect(requests).toEqual([new URL(chosen).host]);
            reloadConfiguration();
            expect(await getServerProfile(id)).toMatchObject({
              serverUrl: announced, clientCertificate: { origin: chosen, ...certificate },
              ...(hasLocalOverride ? { localServerUrl: saved } : {}),
            });
          } finally {
            await previousCertificate?.cleanup();
          }
        } finally {
          setDefaultCACertificates(trusted);
          Object.defineProperty(configuration, 'organizationPolicy', { value: previousPolicy });
          output.restore();
          process.exitCode = previousExitCode;
          scope.restore();
          reloadConfiguration();
          gateway.closeAllConnections();
          await new Promise(resolve => gateway.close(resolve));
          await fixture.cleanup();
        }
      });
    },
  );

  it.each(['ready', 'missing', 'invalid'] as const)(
    'counts certificate trial requests when Home features are %s', async features => {
      await withTempDir('happier-home-certificate-trial-', async homeDir => {
        const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
          'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'NO_PROXY']);
        const previousExitCode = process.exitCode;
        const output = captureConsoleLogAndMuteStdout();
        const fixture = await createEphemeralTlsServerFixture();
        const defaultCAs = getCACertificates('default');
        const requests: string[] = [];
        const server = createHttpsServer({ key: await readFile(fixture.privateKeyPath),
          cert: await readFile(fixture.leafCertificatePath) }, (request, response) => {
          requests.push(request.url ?? '');
          if (request.url === '/v1/features' && features === 'missing') {
            response.writeHead(404).end();
            return;
          }
          if (request.url === '/v1/features') {
            response.writeHead(200, { 'Content-Type': 'application/json' }).end(
              JSON.stringify(features === 'ready' ? { features: {}, capabilities: {} } : { features: 0 }),
            );
            return;
          }
          response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ version: '0.3.0' }));
        });
        try {
          scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
            HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
            NO_PROXY: 'localhost' });
          reloadConfiguration();
          setDefaultCACertificates([...defaultCAs, await readFile(fixture.caCertificatePath, 'utf8')]);
          await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
          const address = server.address();
          if (!address || typeof address === 'string') throw new Error('Missing HTTPS test address');
          const origin = `https://localhost:${address.port}`;
          await handleServerCommand(['add', '--name', 'Certificate Trial', '--server-url', origin,
            '--client-certificate', fixture.leafCertificatePath, '--client-key', fixture.privateKeyPath,
            '--no-use', '--yes', '--json']);
          expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_add' });
          expect(requests).toEqual(features === 'ready' ? ['/v1/features'] : ['/v1/features', '/health']);
        } finally {
          if (server.listening) {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          }
          setDefaultCACertificates(defaultCAs);
          output.restore();
          process.exitCode = previousExitCode;
          scope.restore();
          reloadConfiguration();
          await fixture.cleanup();
        }
      });
    },
  );

  it('saves the first desktop setup Home without requiring or selecting a terminal profile', async () => {
    await withTempDir('happier-first-desktop-home-', async homeDir => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_WEBAPP_URL']);
      const previousExitCode = process.exitCode;
      const output = captureConsoleLogAndMuteStdout();
      const server = createServer((_request, response) => { response.writeHead(404).end(); });
      try {
        scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
          HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
        reloadConfiguration();
        await new Promise<void>(resolve => { server.listen(0, '127.0.0.1', resolve); });
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
        const origin = `http://127.0.0.1:${address.port}`;

        await handleServerCommand(['set', '--server-url', origin, '--webapp-url', origin, '--no-use', '--json']);
        const result: unknown = JSON.parse(output.logs.join('\n'));
        expect(result).toMatchObject({ ok: true, kind: 'server_set', data: {
          active: null, used: false, profile: { serverUrl: origin },
        } });
        const saved = ServerSetEnvelopeSchema.parse(result).data;
        if (saved.active !== null) throw new Error('The command selected a terminal profile');
        expect(await getServerProfile(saved.profile.id)).toMatchObject({ serverUrl: origin });
        output.logs.length = 0;
        await handleServerCommand(['current', '--json']);
        expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, data: { active: null } });
        expect(launches).toEqual([]);
      } finally {
        if (server.listening) {
          server.closeAllConnections();
          await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        output.restore();
        process.exitCode = previousExitCode;
        scope.restore();
        reloadConfiguration();
      }
    });
  });

  it.each(['port-move', 'lost-continuity', 'other-home', 'conflicting-revision'] as const)(
    'preserves Home authority through %s', async scenario => {
      await withTempDir('happier-home-endpoint-', async homeDir => {
        const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
          'HAPPIER_WEBAPP_URL', 'HAPPIER_CLI_SUBPROCESS_PREFER_TSX', 'DBUS_SESSION_BUS_ADDRESS']);
        const previousExitCode = process.exitCode;
        const output = captureConsoleLogAndMuteStdout();
        const server = createServer();
        try {
          scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
            HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
            HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1', DBUS_SESSION_BUS_ADDRESS: undefined });
          reloadConfiguration();
          resetHomeConnectionDescriptorRevisionOwnerForTests();
          const id = 'moved-home';
          const oldOrigin = 'http://localhost:3023';
          const oldDescriptor = { v: 1 as const, homeServerIdentityId: 'srv_port_move', canonicalServerUrl: oldOrigin,
            revision: 64, endpoints: [{ kind: 'https' as const, url: oldOrigin }] };
          await setServerProfileEndpointsById({ id, serverUrl: oldOrigin, webappUrl: oldOrigin, use: true });
          await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: id, descriptor: oldDescriptor, observation: 'exact' });
          await writeCredentialsTokenOnlyForServerId(id, { token: 'fixture-endpoint-token' });
          reloadConfiguration();
          const continuityStore = createFileHomeConnectionDescriptorContinuityStore(join(homeDir, 'runtime', 'home.descriptor.json'));
          // The live failure retained revision 64 in the client but started a
          // private publisher history at 1. A normal move retains the frontier.
          await continuityStore.write({ revision: scenario === 'lost-continuity' ? 1
            : scenario === 'conflicting-revision' ? 63 : 64,
          contentKey: createHomeConnectionDescriptorContentKey(oldDescriptor) });
          await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
          const address = server.address();
          if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
          const newOrigin = `http://127.0.0.1:${address.port}`;
          const publish = () => readHomeConnectionDescriptor({
            env: { HAPPIER_SERVER_IDENTITY_ID: scenario === 'other-home' ? 'srv_other_home' : oldDescriptor.homeServerIdentityId,
              HAPPIER_CANONICAL_SERVER_URL: newOrigin, HAPPIER_PUBLIC_SERVER_URL: newOrigin },
            continuityStore, visibility: 'authenticated',
            resolveIrohEndpointState: () => ({ status: 'not-composed', snapshot: null, failureReason: null }),
          });
          let published = await publish();
          expect(published).toBeDefined();
          expect((await continuityStore.read())?.revision).toBe(published?.revision);
          server.on('request', (request, response) => {
            if (request.url !== '/v1/features/authenticated' || request.headers.authorization !== 'Bearer fixture-endpoint-token') {
              response.writeHead(401).end();
              return;
            }
            response.setHeader('content-type', 'application/json');
            response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: {
              serverIdentityId: published?.homeServerIdentityId } }, homeConnectionDescriptor: published }));
          });
          await handleServerCommand(['set', '--server-id', id, '--server-url', newOrigin,
            '--local-server-url', newOrigin, '--webapp-url', newOrigin, '--json']);
          const result = JSON.parse(output.logs.join('\n'));
          if (scenario === 'port-move') {
            expect(result).toMatchObject({ ok: true, kind: 'server_set' });
            expect(published?.revision).toBe(65);
            expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(published);
            expect(configuration.serverUrl).toBe(newOrigin);
            await spawnDetachedDaemonStartSync();
            expect(launches).toMatchObject([{ args: expect.arrayContaining(['daemon', 'start-sync']),
              env: { HAPPIER_HOME_DIR: homeDir } }]);
          } else {
            expect(result).toMatchObject({ ok: false, kind: 'server_set', error: {
              code: scenario === 'lost-continuity' ? 'stale_home_descriptor'
                : scenario === 'other-home' ? 'identity_mismatch' : 'home_descriptor_conflict',
            } });
            expect(process.exitCode).toBe(1);
            expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(oldDescriptor);
            expect(configuration.serverUrl).toBe(oldOrigin);
            expect(launches).toEqual([]);
            if (scenario === 'lost-continuity') {
              // Simulate the orchestrator's stopped-server recovery from the
              // verified retained record, without lowering the client's frontier.
              await continuityStore.write({ revision: oldDescriptor.revision,
                contentKey: createHomeConnectionDescriptorContentKey(oldDescriptor) });
              resetHomeConnectionDescriptorRevisionOwnerForTests();
              published = await publish();
              expect(published?.revision).toBe(65);
              output.logs.length = 0;
              await handleServerCommand(['set', '--server-id', id, '--server-url', newOrigin,
                '--local-server-url', newOrigin, '--webapp-url', newOrigin, '--json']);
              expect(JSON.parse(output.logs.join('\n'))).toMatchObject({ ok: true, kind: 'server_set' });
              expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(published);
              expect(configuration.serverUrl).toBe(newOrigin);
              await spawnDetachedDaemonStartSync();
              expect(launches).toMatchObject([{ args: expect.arrayContaining(['daemon', 'start-sync']),
                env: { HAPPIER_HOME_DIR: homeDir } }]);
            }
          }
        } finally {
          if (server.listening) {
            server.closeAllConnections();
            await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
          }
          output.restore();
          process.exitCode = previousExitCode;
          scope.restore();
          reloadConfiguration();
        }
      });
    },
  );

  // A shared-database Stack server mints its own Home identity record while the Stack's profile
  // still names the shared identity it established earlier. The Stack's profile reconciliation
  // re-establishes only onto the identity its own server recorded; a record naming any other
  // Home leaves the established descriptor in place.
  it.each(['own-record', 'expiring-sign-in', 'foreign-record', 'malformed-record'] as const)('re-establishes a Stack profile only on its own server identity record (%s)', async scenario => {
    await withTempDir('happier-home-identity-record-', async homeDir => {
      const scope = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
        'HAPPIER_WEBAPP_URL', 'HAPPIER_CLI_SUBPROCESS_PREFER_TSX', 'DBUS_SESSION_BUS_ADDRESS']);
      const previousExitCode = process.exitCode;
      const output = captureConsoleLogAndMuteStdout();
      const server = createServer();
      try {
        scope.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined,
          HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
          HAPPIER_CLI_SUBPROCESS_PREFER_TSX: '1', DBUS_SESSION_BUS_ADDRESS: undefined });
        reloadConfiguration();
        await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
        const address = server.address();
        if (!address || typeof address === 'string') throw new Error('Missing HTTP test address');
        const origin = `http://127.0.0.1:${address.port}`;
        const id = 'stack_qa__id_default';
        const sharedDescriptor = { v: 1 as const, homeServerIdentityId: 'srv_shared_source', canonicalServerUrl: origin,
          revision: 66, endpoints: [{ kind: 'https' as const, url: origin }] };
        await setServerProfileEndpointsById({ id, serverUrl: origin, webappUrl: origin, use: true });
        await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: id, descriptor: sharedDescriptor, observation: 'exact' });
        const signIn = scenario === 'expiring-sign-in' ? { refreshCredential: 'hpr1.signin.fixture',
          token: `e30.${Buffer.from(JSON.stringify({ sub: 'account', sid: 'sign-in', exp: Math.floor(Date.now() / 1000) + 30,
            provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.fixture` }
          : { token: 'fixture-endpoint-token' };
        await writeCredentialsTokenOnlyForServerId(id, signIn);
        reloadConfiguration();
        const minted = 'srv_stack_own_minted';
        const published = await readHomeConnectionDescriptor({
          env: { HAPPIER_SERVER_IDENTITY_ID: minted, HAPPIER_CANONICAL_SERVER_URL: origin, HAPPIER_PUBLIC_SERVER_URL: origin },
          continuityStore: createFileHomeConnectionDescriptorContinuityStore(join(homeDir, 'server-light', 'runtime', 'home.descriptor.json')),
          visibility: 'authenticated',
          resolveIrohEndpointState: () => ({ status: 'not-composed', snapshot: null, failureReason: null }),
        });
        expect(published?.homeServerIdentityId).toBe(minted);
        let requests = 0;
        server.on('request', (request, response) => {
          response.setHeader('content-type', 'application/json');
          if (request.url === '/v1/features') {
            response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: minted } } }));
            return;
          }
          requests += 1;
          if (scenario === 'expiring-sign-in' && request.url === '/v1/auth/refresh-credential') {
            response.end(JSON.stringify({ token: 'fixture-endpoint-token', refreshCredential: 'hpr1.signin.rotated' }));
            return;
          }
          if (request.url !== '/v1/features/authenticated' || request.headers.authorization !== 'Bearer fixture-endpoint-token') {
            response.writeHead(401).end();
            return;
          }
          response.setHeader('content-type', 'application/json');
          response.end(JSON.stringify({ features: {}, capabilities: { serverIdentity: { serverIdentityId: minted } },
            homeConnectionDescriptor: published }));
        });
        const recordPath = join(homeDir, 'server-light', 'runtime', 'server.identity');
        await mkdir(dirname(recordPath), { recursive: true });
        await writeFile(recordPath, `${{ 'own-record': minted, 'expiring-sign-in': minted, 'foreign-record': 'srv_some_other_home',
          'malformed-record': 'not-a-home-identity' }[scenario]}\n`);

        await handleServerCommand(['set', '--server-id', id, '--server-url', origin, '--local-server-url', origin,
          '--webapp-url', origin, '--home-identity-record', recordPath, '--json']);
        const result = JSON.parse(output.logs.join('\n'));
        if (scenario === 'own-record' || scenario === 'expiring-sign-in') {
          expect(result).toMatchObject({ ok: true, kind: 'server_set' });
          expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(published);
          if (scenario === 'own-record') {
            await spawnDetachedDaemonStartSync();
            expect(launches).toMatchObject([{ args: expect.arrayContaining(['daemon', 'start-sync']) }]);
          }
        } else {
          expect(result).toMatchObject({ ok: false, kind: 'server_set' });
          expect(process.exitCode).toBe(1);
          expect((await getServerProfile(id)).homeConnectionDescriptor).toEqual(sharedDescriptor);
          expect(launches).toEqual([]);
          // A record the server could never have written is refused before any Home is asked.
          if (scenario === 'malformed-record') {
            expect(result.error.code).toBe('server_identity_unavailable');
            expect(requests).toBe(0);
          }
        }
      } finally {
        if (server.listening) {
          server.closeAllConnections();
          await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        }
        output.restore();
        process.exitCode = previousExitCode;
        scope.restore();
        reloadConfiguration();
      }
    });
  });
});
