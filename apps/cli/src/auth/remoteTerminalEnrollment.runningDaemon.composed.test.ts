import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it, vi } from 'vitest';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';

import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { reloadConfiguration } from '@/configuration';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { runRemoteTerminalEnrollment } from './remoteTerminalEnrollment';

// Stopping and starting the daemon process is the OS boundary.
const daemon = vi.hoisted(() => ({ stop: vi.fn(), restart: vi.fn() }));
vi.mock('@/daemon/controlClient', async importOriginal => ({ ...await importOriginal<typeof import('@/daemon/controlClient')>(), stopDaemon: daemon.stop }));
vi.mock('@/daemon/restartDaemonAndWait', async importOriginal => ({
  ...await importOriginal<typeof import('@/daemon/restartDaemonAndWait')>(), restartDaemonAndWait: daemon.restart }));

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_API_TOKEN']);
afterEach(() => { env.restore(); reloadConfiguration(); });

it.each([true, false])('stops a running daemon before saving the new routes and always starts it again (routes saved: %s)', async routesSaved => {
  await withTempDir('happier-enrollment-running-daemon-', async homeDir => {
    const identity = 'srv_saved';
    // Both addresses are plain HTTP: a Home known by its HTTPS address keeps that one.
    const savedUrl = 'http://10.12.34.56:3005';
    const makeToken = () => `header.${Buffer.from(JSON.stringify({ sub: 'made-up', session: 'made-up' })).toString('base64url')}.${randomUUID()}`;
    const newToken = makeToken();
    let response = '';
    let registered: unknown;
    const server = createServer((request, reply) => {
      const path = request.url?.split('?')[0] ?? '';
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      let body = '';
      request.on('data', chunk => { body += String(chunk); }).on('end', () => {
      reply.setHeader('content-type', 'application/json');
      if (path === '/v1/account/encryption') return void reply.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
      if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return void reply.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({
        mode: 'plain', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } })));
      if (path === '/v1/machines') return void reply.end(JSON.stringify({ machine: registered = { ...JSON.parse(body), metadataVersion: 0,
        daemonState: null, daemonStateVersion: 0, storageMode: 'plain' } }));
      if (path.startsWith('/v1/machines/')) return void reply.writeHead(registered ? 200 : 404).end(JSON.stringify(registered ? { machine: registered } : {}));
      reply.end(JSON.stringify(path.startsWith('/v1/features') ? { features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity } },
        homeConnectionDescriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: origin, revision: 9,
          endpoints: [{ kind: 'https', url: origin }] } }
        : path.endsWith('/claim') ? { state: 'authorized', serverIdentityId: identity, token: newToken, response }
          : request.method === 'POST' ? { state: 'requested', expiresAt: Date.now() + 240_000 } : { status: 'authorized' }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_API_TOKEN: undefined });
      reloadConfiguration();
      const { profile: saved } = await adoptServerProfileHomeConnectionDescriptor({ suggestedName: 'saved', observation: 'exact',
        descriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: savedUrl, revision: 1,
          endpoints: [{ kind: 'https', url: savedUrl }] } });
      await writeStoredCredentialsForServerId(saved.id, { token: makeToken(), encryption: null });
      const observe = async () => ({ url: (await getServerProfile(saved.id)).homeConnectionDescriptor?.canonicalServerUrl,
        storesNewSignIn: (await readStoredCredentialsForServerId(saved.id))?.token === newToken });
      const events: unknown[] = [];
      daemon.stop.mockImplementation(async () => { events.push(['stop', await observe()]);
        // Another process selecting the same Home at a newer revision is what makes the real owner refuse the routes.
        if (!routesSaved) await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: saved.id, observation: 'exact',
          descriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: savedUrl, revision: 9, endpoints: [{ kind: 'https', url: savedUrl }] } });
        return { status: 'stopped', method: 'graceful' }; });
      daemon.restart.mockImplementation(async () => { events.push(['start', await observe()]); return { ok: true }; });
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      const enrollment = runRemoteTerminalEnrollment({ timeoutMs: 20_000, target: await resolveCliHomeTarget({ kind: 'https_url', url: origin }),
        onPairingRequest: request => {
          response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
            terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
            pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'), createdAtMs: request.pairing.createdAtMs,
            expiresAtMs: request.pairing.expiresAtMs, randomBytes: length => new Uint8Array(randomBytes(length)),
          })).toString('base64');
        } });
      if (routesSaved) await enrollment;
      else await expect(enrollment).rejects.toMatchObject({ code: 'home_descriptor_conflict' });
      expect(events).toEqual([['stop', { url: savedUrl, storesNewSignIn: true }], ['start', { url: routesSaved ? origin : savedUrl, storesNewSignIn: true }]]);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    }
  });
}, 60_000);
