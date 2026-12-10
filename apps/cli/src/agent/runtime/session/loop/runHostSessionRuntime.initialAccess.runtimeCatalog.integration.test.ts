import { mkdir, writeFile, rm, stat } from 'node:fs/promises';
import { dirname } from 'node:path';
import axios from 'axios';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION } from '@happier-dev/protocol';

const home = await vi.hoisted(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const home = await mkdtemp(join(tmpdir(), 'host-initial-access-'));
  vi.stubEnv('HAPPIER_HOME_DIR', home);
  return home;
});

import { ApiClient } from '@/api/api';
import { commitDaemonLaunchSession } from '@/daemon/spawn/commitDaemonLaunchSession';
import { configuration } from '@/configuration';
import { createSessionInitialAccessFile, consumeSessionInitialAccessFile } from '@/daemon/spawn/sessionInitialAccessFile';
import { buildHappySessionControlArgs } from '@/daemon/sessionSpawnArgs';
import { partitionProviderSessionArgs } from '@/cli/providerSessionArgPartition';

beforeAll(async () => {
  // Persistent OS-boundary fixtures; bootstrap, catalog, metadata and API logic stay real.
  await writeFile(configuration.settingsFile, JSON.stringify({
    schemaVersion: 6,
    machineIdByServerId: { [configuration.activeServerId]: 'machine-1' },
  }));
  await mkdir(dirname(configuration.daemonStateFile), { recursive: true });
  await writeFile(configuration.daemonStateFile, JSON.stringify({
    pid: process.pid, httpPort: 1, startedAt: 1, startedWithCliVersion: 'test',
  }));
});

afterAll(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  if (home) await rm(home, { recursive: true, force: true });
});

it.each([
  { primaryTeamId: 'team-1', placementOrigin: { kind: 'machine_pool' as const, poolId: '0191f11b-4ab2-7ef2-8dd2-268abc9c191f' } },
  { primaryTeamId: null, placementOrigin: undefined },
])('carries daemon launch access, Team context $primaryTeamId and optional Pool origin to HTTP before any Agent runtime opens', async ({ primaryTeamId, placementOrigin }) => {
  vi.restoreAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({
    features: { sessions: { enabled: true }, sharing: { session: { enabled: true } } },
    capabilities: {
      accountStoredContentCompatibility: {
        v: 1, minimumProtocolVersion: 2, currentProtocolVersion: CURRENT_ACCOUNT_STORED_CONTENT_PROTOCOL_VERSION,
        declarationTransport: 'http-header-and-socket-auth-v1',
      },
      encryption: { storagePolicy: 'plaintext_only', allowAccountOptOut: false, defaultAccountMode: 'plain' },
    },
  }))));
  vi.spyOn(axios, 'get').mockResolvedValue({ status: 200, data: {
    mode: 'plain', version: 1, signingKeyFingerprint: null, contentKeyFingerprint: null, updatedAt: 1,
    recipientEnvelopeReadiness: { status: 'unavailable', reason: 'plain_account' },
  } });
  const refusal = { kind: 'session_creation_access_refused', code: 'session_access_sharing_unavailable' };
  vi.spyOn(axios, 'post').mockRejectedValue({ isAxiosError: true, response: { status: 409, data: { error: 'session_access_sharing_unavailable' } } });
  const initialAccess = { grants: [{ subject: { kind: 'team' as const, teamId: 'team-1' }, accessLevel: 'view' as const, canApprovePermissions: false }] };
  const file = await createSessionInitialAccessFile(home, initialAccess);
  const partition = partitionProviderSessionArgs({
    args: ['codex', '--started-by', 'daemon', ...buildHappySessionControlArgs({ initialAccessFilePath: file.path, primaryTeamId, placementOrigin, resume: 'provider-session' })],
    providerSubcommand: 'codex',
  });
  const credentials = { token: 'token', encryption: null };
  const draft = await consumeSessionInitialAccessFile(partition.initialAccessFilePath!);
  expect(partition.providerArgs).toEqual([]);
  await expect(stat(file.path)).rejects.toMatchObject({ code: 'ENOENT' });
  await expect(commitDaemonLaunchSession({
    api: await ApiClient.create(credentials), credentials, directory: home, accountSettings: {},
    options: {
      directory: home, resume: partition.resume, initialAccess: draft,
      primaryTeamId: partition.primaryTeamId, placementOrigin: partition.placementOrigin,
    },
  })).resolves.toMatchObject({ ok: false, result: { errorDetail: refusal } });
  expect(vi.mocked(axios.post).mock.calls[0]?.[1]).toMatchObject({ initialAccess, primaryTeamId });
  const body = vi.mocked(axios.post).mock.calls[0]?.[1];
  if (placementOrigin) {
    expect(body).toMatchObject({
      ownerMetadata: { t: 'plain', v: { system: { placementOrigin } } },
    });
  } else {
    expect(body).not.toHaveProperty('ownerMetadata.v.system.placementOrigin');
  }
});
