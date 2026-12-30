import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { MACHINE_PLAIN_DATA_KEY_MARKER } from '@happier-dev/protocol/machines/machineStoredContent';
import { expect, it, vi } from 'vitest';

import { createDeferred } from '@/testkit/async/deferred';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';

it('distinguishes an unreachable Home from withdrawn Machine custody', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'happier-wait-custody-'));
  vi.stubEnv('HAPPIER_HOME_DIR', directory);
  vi.resetModules();
  const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
  const { readHostAccountExecutionIdentity } = await import('./agentIsolationAccountCustody');
  const accountId = 'installed-account';
  const machineId = 'own-machine';
  const { installationId } = await readOrCreateInstallationIdentity();
  const claims = { sub: accountId, provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } };
  const credentials = { token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`,
    encryption: null, credentialProvenance: 'stored_session' as const };
  let answer = 503;
  const home = createServer((_request, response) => {
    response.setHeader('content-type', 'application/json');
    response.writeHead(answer).end(JSON.stringify(answer === 200 ? { machine: { id: machineId, installationId,
      metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
      dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
      access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
    } } : { error: answer === 401 ? 'invalid_token' : 'unavailable' }));
  });
  try {
    home.listen(0, '127.0.0.1');
    await once(home, 'listening');
    const address = home.address();
    if (!address || typeof address === 'string') throw new Error('Missing fixture Home');
    const qualify = () => readHostAccountExecutionIdentity({ credentials, catalogCredentials: credentials,
      kind: 'agent', machineId, hostHomeServerIdentityId: 'srv_home',
      serverHttpBaseUrl: `http://127.0.0.1:${address.port}`, isCurrent: () => true });
    await expect(qualify()).rejects.toMatchObject({ code: 'project_requester_home_unavailable', retryable: true });
    answer = 200;
    await expect(qualify()).resolves.toMatchObject({ kind: 'isolated', separationRequired: false, requester: { accountId, machineId } });
    answer = 401;
    await expect(qualify()).resolves.toMatchObject({ kind: 'unknown' });
  } finally {
    home.closeAllConnections();
    if (home.listening) await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
    vi.unstubAllEnvs();
    await rm(directory, { recursive: true, force: true });
  }
});

it.each(['ordinary', 'stopped', 'withdrawn', 'foreign-machine', 'legacy'] as const)(
  'qualifies exact Machine and Session custody over HTTP (%s)', async scenario => {
    const directory = await mkdtemp(join(tmpdir(), 'happier-start-custody-'));
    vi.stubEnv('HAPPIER_HOME_DIR', directory);
    vi.resetModules();
    const { readOrCreateInstallationIdentity } = await import('@/daemon/identity/store');
    const { readHostAccountExecutionIdentity } = await import('./agentIsolationAccountCustody');
    const accountId = 'installed-account';
    const machineId = 'own-machine';
    const sessionId = 'starting-session';
    const installation = await readOrCreateInstallationIdentity();
    const claims = { sub: accountId, ...(scenario === 'legacy' ? {} : {
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' },
    }) };
    const credentials = { token: `e30.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.fixture`,
      encryption: null, credentialProvenance: 'stored_session' as const };
    const machineArrived = createDeferred();
    const sessionArrived = createDeferred();
    const releaseMachine = createDeferred();
    const releaseSession = createDeferred();
    const requests: string[] = [];
    let current = true;
    const home = createServer(async (request, response) => {
      response.setHeader('content-type', 'application/json');
      const path = new URL(request.url ?? '/', 'http://home.test').pathname;
      requests.push(path);
      if (request.headers.authorization !== `Bearer ${credentials.token}`) {
        response.writeHead(401).end(JSON.stringify({ error: 'invalid_token' }));
      } else if (path === `/v1/machines/${machineId}`) {
        machineArrived.resolve();
        await releaseMachine.promise;
        response.end(JSON.stringify({ machine: { id: machineId,
          installationId: scenario === 'foreign-machine' ? 'substituted-installation' : installation.installationId,
          metadata: null, metadataVersion: 1, daemonState: null, daemonStateVersion: 0,
          dataEncryptionKey: MACHINE_PLAIN_DATA_KEY_MARKER,
          access: { custodian: { accountId, displayName: 'Owner' }, role: 'manage', resourceMode: 'plain', accessState: 'ready' },
        } }));
      } else if (path === `/v2/sessions/${sessionId}`) {
        sessionArrived.resolve();
        await releaseSession.promise;
        if (scenario === 'withdrawn') response.writeHead(401).end(JSON.stringify({ error: 'invalid_token' }));
        else response.end(JSON.stringify({ session: createSessionRecordFixture({ id: sessionId, encryptionMode: 'plain',
          metadata: '{}', dataEncryptionKey: null, ownerAccountId: accountId, share: null }) }));
      } else {
        response.writeHead(404).end(JSON.stringify({ error: 'not_found' }));
      }
    });
    try {
      home.listen(0, '127.0.0.1');
      await once(home, 'listening');
      const address = home.address();
      if (!address || typeof address === 'string') throw new Error('Missing fixture Home');
      const qualification = readHostAccountExecutionIdentity({ credentials, catalogCredentials: credentials,
        kind: 'agent', machineId, hostHomeServerIdentityId: 'srv_home',
        serverHttpBaseUrl: `http://127.0.0.1:${address.port}`,
        exactSession: { sessionId, serverId: 'home', happyHomeDir: directory }, isCurrent: () => current });
      await machineArrived.promise;
      // The Home holds its Machine response until the independent Session question arrives.
      // The deadline lets the serial implementation finish and fail on the measured ordering.
      let timer: ReturnType<typeof setTimeout>;
      const overlapped = await Promise.race([
        sessionArrived.promise.then(() => true),
        new Promise<false>(resolve => { timer = setTimeout(() => resolve(false), 350); }),
      ]).finally(() => clearTimeout(timer));
      releaseMachine.resolve();
      if (scenario === 'stopped') current = false;
      releaseSession.resolve();
      const result = await qualification;
      expect(overlapped).toBe(scenario !== 'legacy');
      expect(requests.slice().sort()).toEqual([`/v1/machines/${machineId}`, `/v2/sessions/${sessionId}`]);
      if (scenario === 'ordinary' || scenario === 'legacy') {
        expect(result).toMatchObject({ kind: 'isolated', separationRequired: false, requester: { accountId, machineId } });
      } else {
        expect(result).toMatchObject({ kind: 'unknown' });
      }
    } finally {
      releaseMachine.resolve();
      releaseSession.resolve();
      home.closeAllConnections();
      if (home.listening) await new Promise<void>((resolve, reject) => home.close(error => error ? reject(error) : resolve()));
      vi.unstubAllEnvs();
      await rm(directory, { recursive: true, force: true });
    }
  },
);
