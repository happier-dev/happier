import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { admitAccountWritePolicy } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { SessionMetadataOwnerPatchV1Schema } from '@happier-dev/protocol/sessions/metadata/sessionMetadataSchemasV1';
import { expect, it } from 'vitest';

import { runWithServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { reloadConfiguration } from '@/configuration';
import type { AdmittedSessionOwnerRead } from '@/daemon/agentIsolation/agentIsolationAccountCustody';
import { addServerProfile, adoptServerProfileHomeConnectionDescriptor } from '@/server/serverProfiles';
import { buildSessionMetadataEnvelopeFields } from '@/session/metadata/buildSessionMetadataEnvelopeCreateFields';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createTestMetadata } from '@/testkit/backends/sessionMetadata';
import { createEnvKeyScope } from '@/testkit/env/envScope';

import { createAcceptedSessionWorkspaceRegistration } from './registerAcceptedSessionWorkspace';

it.each(['same birth', 'wrong bearer', 'conflict', 'withdrawn'] as const)('uses the admitted Session birth as the first registration tuple (%s)', async scenario => {
  const requests: string[] = [];
  const written: number[] = [];
  const attempted: number[] = [];
  const credentials = { token: 'exact-installed-account', encryption: null };
  const metadata = createTestMetadata({ machineId: 'machine-for-registration', path: '/owned/scratch',
    sessionDirectoryV1: { v: 1, kind: 'managed' } });
  const envelopes = buildSessionMetadataEnvelopeFields({ writePolicy: admitAccountWritePolicy({ mode: 'plain', accountScopedWriteV2At: null }),
    credentials, accountEncryptionMode: 'plain', storedContentMode: 'plain', metadata, agentState: null });
  const row = (version: number) => createSessionRecordFixture({ id: 'started-session', encryptionMode: 'plain',
    metadataLayoutVersion: 1, metadata: envelopes.sharedMetadata.ciphertext, ownerMetadata: envelopes.ownerMetadata,
    metadataVersion: version, agentStateVersion: version, share: null });
  const server = createServer(async (req, res) => {
    const path = new URL(req.url ?? '/', 'http://home.test').pathname;
    requests.push(`${req.method} ${path}`);
    const send = (status: number, body: unknown) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    if (path === '/v1/features') {
      send(200, { features: {}, capabilities: { serverIdentity: { serverIdentityId: 'srv_rf10_home' } } });
      return;
    }
    if (req.headers.authorization !== `Bearer ${credentials.token}`) { send(401, {}); return; }
    if (path === '/v1/account/encryption/currentness') {
      if (scenario === 'withdrawn') { send(401, { error: 'unauthorized' }); return; }
      send(200, { mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1 });
    } else if (req.method === 'GET' && /\/sessions\/started-session$/.test(path)) {
      send(200, { session: row(scenario === 'conflict' ? 8 : 7) });
    } else if (req.method === 'PATCH' && /\/sessions\/started-session(?:\/metadata)?$/.test(path)) {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const patch = SessionMetadataOwnerPatchV1Schema.parse(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      const version = patch.sharedMetadata.expectedVersion;
      attempted.push(version);
      if (scenario === 'conflict' && version === 7) {
        send(409, { code: 'session_metadata_version_conflict', metadataLayoutVersion: 1,
          sharedMetadata: { version: 8 }, agentState: { version: 8 } });
      } else {
        expect(patch.projectKey).toBeNull();
        written.push(version);
        send(200, { success: true, metadataLayoutVersion: 1,
          sharedMetadata: { version: version + 1 }, agentState: { version: version + 1 } });
      }
    } else { send(404, { error: 'unknown_route' }); }
  });
  const scratch = await mkdtemp(join(tmpdir(), 'happier-birth-workspace-registration-'));
  const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_WEBAPP_URL']);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    env.patch({ HAPPIER_HOME_DIR: scratch, HAPPIER_ACTIVE_SERVER_ID: undefined, HAPPIER_SERVER_URL: undefined, HAPPIER_WEBAPP_URL: undefined });
    reloadConfiguration();
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing Home fixture address');
    const base = `http://127.0.0.1:${address.port}`;
    const profile = await addServerProfile({ name: 'local-registration', serverUrl: base, webappUrl: base, use: true });
    await adoptServerProfileHomeConnectionDescriptor({ expectedProfileId: profile.id, observation: 'exact',
      descriptor: { v: 1, homeServerIdentityId: 'srv_rf10_home', canonicalServerUrl: base, revision: 1, endpoints: [{ kind: 'https', url: base }] } });
    const register = createAcceptedSessionWorkspaceRegistration({ credentials, serverId: profile.id, machineId: 'machine-for-registration' });
    const admission: AdmittedSessionOwnerRead & { session: ReturnType<typeof row> } = { token: scenario === 'wrong bearer' ? 'other-account' : credentials.token,
      serverHttpBaseUrl: base, session: row(7) };
    const accepted = runWithServerHttpBaseUrl(base, () => register(metadata, 'started-session', admission));
    if (scenario === 'withdrawn') await expect(accepted).rejects.toMatchObject({ code: 'account_encryption_currentness_unavailable' });
    else await accepted;
    const exactReads = requests.filter(request => request.startsWith('GET ') && request.endsWith('/sessions/started-session'));
    expect(exactReads).toHaveLength(scenario === 'conflict' || scenario === 'wrong bearer' ? 1 : 0);
    expect(attempted).toEqual(scenario === 'conflict' ? [7, 8] : scenario === 'withdrawn' ? [] : [7]);
    expect(written).toEqual(scenario === 'conflict' ? [8] : scenario === 'withdrawn' ? [] : [7]);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    env.restore();
    reloadConfiguration();
    await rm(scratch, { recursive: true, force: true });
  }
});
