import { CURRENT_HOME_CAPABILITIES } from '@/testkit/backends/currentHomeCapabilities';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import tweetnacl from 'tweetnacl';

import { forgetSavedHttpHomeAnswer } from '@/api/client/savedHttpHomeAnswer';
import { validateStoredAuthTokenAgainstActiveServer } from '@/auth/validateStoredAuthTokenAgainstActiveServer';
import { handleAuthCommand } from '@/cli/commands/auth';
import { reloadConfiguration } from '@/configuration';
import { readSavedHttpHomeIdentityId, readStoredCredentialsForServerId, saveHttpHomeIdentityId, writeStoredCredentialsForServerId } from '@/persistence';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile, setServerProfileEndpointsById } from '@/server/serverProfiles';
import { createAccountEncryptionCurrentnessFixture } from '@/testkit/backends/sessionFixtures';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { captureConsoleText } from '@/testkit/logger/captureOutput';
import { runRemoteTerminalEnrollment } from './remoteTerminalEnrollment';

const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL',
  'HAPPIER_LOCAL_SERVER_URL', 'HAPPIER_PUBLIC_SERVER_URL', 'HAPPIER_WEBAPP_URL', 'HAPPIER_API_TOKEN']);
afterEach(() => { env.restore(); reloadConfiguration(); });

it('keeps a saved Home on its own routes when enrollment at another address does not store a new sign-in', async () => {
  await withTempDir('happier-enrollment-saved-home-', async homeDir => {
    const identity = 'srv_saved';
    const savedUrl = 'https://saved-home.example.test';
    const madeUpToken = `header.${Buffer.from(JSON.stringify({ sub: 'made-up' })).toString('base64url')}.${randomUUID()}`;
    let response = '';
    let claims = 0;
    const server = createServer((request, reply) => {
      const path = request.url?.split('?')[0] ?? '';
      const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      request.resume();
      if (path.endsWith('/claim')) claims += 1;
      reply.setHeader('content-type', 'application/json');
      reply.end(JSON.stringify(path.startsWith('/v1/features') ? { features: {},
        capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: identity } },
        homeConnectionDescriptor: { v: 1, homeServerIdentityId: identity, canonicalServerUrl: origin, revision: 9,
          endpoints: [{ kind: 'https', url: origin }] } }
        : path.endsWith('/claim') ? { state: 'authorized', serverIdentityId: identity, token: madeUpToken, response }
          : request.method === 'POST' ? { state: 'requested', expiresAt: Date.now() + 240_000 } : { status: 'authorized' }));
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
      // A retained key whose Account is unknown makes the real credential owner refuse the token-only replacement.
      const machineKey = new Uint8Array(randomBytes(32));
      const savedToken = randomUUID();
      await writeStoredCredentialsForServerId(saved.id, { token: savedToken, encryption: { type: 'dataKey', machineKey,
        publicKey: tweetnacl.box.keyPair.fromSecretKey(machineKey).publicKey } });
      const before = await getServerProfile(saved.id);

      await expect(runRemoteTerminalEnrollment({ timeoutMs: 20_000,
        target: await resolveCliHomeTarget({ kind: 'https_url', url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` }),
        onPairingRequest: request => {
          response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
            terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
            pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'), createdAtMs: request.pairing.createdAtMs,
            expiresAtMs: request.pairing.expiresAtMs, randomBytes: length => new Uint8Array(randomBytes(length)),
          })).toString('base64');
        },
      })).rejects.toMatchObject({ code: 'HISTORICAL_ENCRYPTION_IDENTITY_UNAVAILABLE' });
      expect(claims).toBe(1);

      const after = await getServerProfile(saved.id);
      expect(after.homeConnectionDescriptor).toEqual(before.homeConnectionDescriptor);
      expect(after.localServerUrl).toBe(before.localServerUrl);
      expect((await readStoredCredentialsForServerId(saved.id))?.token === savedToken).toBe(true);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    }
  });
}, 60_000);

it.each(['auth wait', 'remote enrollment'] as const)('%s signs in to a plain http Home whose address an older entry saved for the previous Home', async flow => {
  await withTempDir('happier-enrollment-older-entry-', async homeDir => {
    const token = `header.${Buffer.from(JSON.stringify({ sub: 'made-up', session: 'made-up' })).toString('base64url')}.${randomUUID()}`;
    const signed = new Set<string>();
    let response = '';
    let registered: unknown;
    const server = createServer((request, reply) => {
      const path = request.url?.split('?')[0] ?? '';
      if (request.headers.authorization === `Bearer ${token}`) signed.add(path);
      let body = '';
      request.on('data', chunk => { body += String(chunk); }).on('end', () => {
        reply.setHeader('content-type', 'application/json');
        if (path === '/v1/account/encryption') return void reply.end(JSON.stringify({ mode: 'plain', updatedAt: 1 }));
        if (path === ACCOUNT_ENCRYPTION_SEAL_CURRENTNESS_PATH_V1) return void reply.end(JSON.stringify(createAccountEncryptionCurrentnessFixture({
          mode: 'plain', recipientEnvelopeReadiness: { status: 'unavailable', reason: 'encryption_setup_required' } })));
        if (path === '/v1/machines') return void reply.end(JSON.stringify({ machine: registered = { ...JSON.parse(body), metadataVersion: 0,
          daemonState: null, daemonStateVersion: 0, storageMode: 'plain' } }));
        if (path.startsWith('/v1/machines/')) return void reply.writeHead(registered ? 200 : 404).end(JSON.stringify(registered ? { machine: registered } : {}));
        reply.end(JSON.stringify(path.startsWith('/v1/features') ? { features: {}, capabilities: { ...CURRENT_HOME_CAPABILITIES, serverIdentity: { serverIdentityId: 'srv_current' } } }
          : path.endsWith('/claim') ? { state: 'authorized', serverIdentityId: 'srv_current', token, response }
            : request.method === 'POST' ? { state: 'requested', expiresAt: Date.now() + 240_000 } : { status: 'authorized' }));
      });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const serverUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      env.patch({ HAPPIER_HOME_DIR: homeDir, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined,
        HAPPIER_LOCAL_SERVER_URL: undefined, HAPPIER_PUBLIC_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined,
        HAPPIER_API_TOKEN: undefined });
      reloadConfiguration();
      await setServerProfileEndpointsById({ id: 'older-entry', serverUrl: 'http://127.0.0.1:9', localServerUrl: serverUrl, webappUrl: serverUrl });
      await saveHttpHomeIdentityId({ serverId: 'older-entry', serverUrl, homeServerIdentityId: 'srv_previous' });
      await setServerProfileEndpointsById({ id: 'new-entry', serverUrl, webappUrl: serverUrl, use: true });
      reloadConfiguration();
      const approve = (request: Readonly<{ publicKey: string; pairing: Readonly<{ secretB64Url: string; createdAtMs: number; expiresAtMs: number }> }>) => {
        response = Buffer.from(sealTerminalProvisioningV3TokenOnlyPayload({
          terminalEphemeralPublicKey: Buffer.from(request.publicKey, 'base64'),
          pairingSecret: Buffer.from(request.pairing.secretB64Url, 'base64url'), createdAtMs: request.pairing.createdAtMs,
          expiresAtMs: request.pairing.expiresAtMs, randomBytes: length => new Uint8Array(randomBytes(length)),
        })).toString('base64');
      };
      let entry = 'new-entry';
      if (flow === 'auth wait') {
        const output = captureConsoleText();
        try {
          await handleAuthCommand(['request', '--json']);
          const request = JSON.parse(output.lines.find(line => line.startsWith('{')) ?? '');
          approve(request);
          await handleAuthCommand(['wait', '--public-key', request.publicKey, '--json']);
        } finally { output.restore(); }
      } else {
        // Enrollment signs in under an entry it finds for the address, here the older one.
        ({ remoteProfileId: entry } = await runRemoteTerminalEnrollment({ timeoutMs: 20_000,
          target: await resolveCliHomeTarget({ kind: 'https_url', url: serverUrl }), onPairingRequest: approve }));
      }
      expect(signed).toContain('/v1/machines');
      expect((await readStoredCredentialsForServerId(entry))?.token === token).toBe(true);
      expect(readSavedHttpHomeIdentityId(entry, serverUrl)).toBe('srv_current');

      // The next connection compares again and still reaches the Home this sign-in belongs to.
      signed.clear();
      forgetSavedHttpHomeAnswer(serverUrl);
      await validateStoredAuthTokenAgainstActiveServer(token);
      expect(signed.size).toBeGreaterThan(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>(resolve => { server.close(() => resolve()); });
    }
  });
}, 60_000);
