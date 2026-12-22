import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, expect, it } from 'vitest';
import { sealTerminalProvisioningV3TokenOnlyPayload } from '@happier-dev/protocol/crypto/terminalProvisioningV2';
import tweetnacl from 'tweetnacl';

import { reloadConfiguration } from '@/configuration';
import { readStoredCredentialsForServerId, writeStoredCredentialsForServerId } from '@/persistence';
import { resolveCliHomeTarget } from '@/server/homeTarget';
import { adoptServerProfileHomeConnectionDescriptor, getServerProfile } from '@/server/serverProfiles';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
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
        capabilities: { serverIdentity: { serverIdentityId: identity } },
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
