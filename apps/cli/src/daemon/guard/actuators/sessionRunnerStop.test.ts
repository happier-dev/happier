import axios from 'axios';
import { afterEach, expect, it, vi } from 'vitest';
import { accountSettingsParse } from '@happier-dev/protocol';
import { resolveAccountSettingsScopeKey } from '@/settings/accountSettings/accountSettingsScopeKey';
import { resetActiveAccountSettingsSnapshotForTests, setActiveAccountSettingsSnapshot } from '@/settings/accountSettings/activeAccountSettingsSnapshot';
import { legacyPidSessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';
import type { TrackedSession } from '../../types';
import { createSessionRecordFixture } from '@/testkit/backends/sessionFixtures';
import { createGuardSessionAccess } from '../sessionAccess';
import { createGuardSessionRunnerStop } from './sessionRunnerStop';

const stamp = { serverId: 'home', machineId: 'machine', installationId: 'installation' };
const guest = { ...stamp, accountId: 'guest' };

afterEach(() => { resetActiveAccountSettingsSnapshotForTests(); vi.restoreAllMocks(); });

it.each([
  { name: 'own Session', attribution: undefined, stop: { status: 'stopped' }, stopped: true, asks: ['owner-token https://home.test'] },
  { name: 'guest Session', attribution: guest, stop: { status: 'stopped' }, stopped: true, asks: ['guest-token https://guest.test'] },
  { name: 'guest Session without their sign-in', attribution: guest, signedOut: true, stop: { status: 'stopped' }, stopped: true, asks: [] },
  { name: 'guest Session that names no sign-in to ask with', attribution: undefined, scoped: true, stop: { status: 'stopped' }, stopped: true, asks: [] },
  { name: 'own Session, automatic resume Never', attribution: undefined, resume: 'manual', stop: { status: 'stopped' }, stopped: true, asks: [] },
  { name: 'guest Session, their automatic resume Never', attribution: guest, resume: 'manual', stop: { status: 'stopped' }, stopped: true, asks: [] },
  { name: 'runner still alive', attribution: undefined, stop: { status: 'incomplete', reason: 'runner_exit_timeout' }, stopped: false, asks: [] },
] as const)('asks for waiting messages only after a proven exit and only as their owner: $name', async row => {
  const tracked: TrackedSession = { trackingKey: legacyPidSessionTrackingKey(10), pid: 10, happySessionId: 's', startedBy: 'daemon',
    ...(row.attribution ? { requesterWorkAttributionV1: row.attribution } : {}),
    ...('scoped' in row ? { scopedSessionRequester: { homeServerIdentityId: 'home', attribution: guest } } : {}) };
  const settings = accountSettingsParse({ sessionInactiveResumePolicy: 'resume' in row ? row.resume : 'online_only' });
  const other = accountSettingsParse({ sessionInactiveResumePolicy: 'resume' in row ? 'online_only' : 'manual' });
  const owner = { token: 'owner-token', encryption: null };
  // The other person's own choice never decides.
  setActiveAccountSettingsSnapshot({ source: 'network', settings: row.attribution ? other : settings, settingsVersion: 1,
    loadedAtMs: 1, scopeKey: resolveAccountSettingsScopeKey(owner), settingsSecretsReadKeys: [] });
  let ended = false;
  const { withAccess } = createGuardSessionAccess({
    readAccess: () => ({ credentials: owner, custodianAccountId: 'owner',
      serverId: 'home', machineId: 'machine', serverHttpBaseUrl: 'https://home.test' }),
    // Requester custody boundary; its own suite covers recovery.
    resolveRequesterSessionRuntimeContext: async () => row.attribution && !('signedOut' in row) ? { bootstrap: {
      credentials: { token: 'guest-token', encryption: null }, serverHttpBaseUrl: 'https://guest.test', attribution: guest,
      savedSecretOperationContext: { readSnapshot: () => ({ settings }) },
    }, isCurrent: async () => true } as never : null,
    releaseRequesterSessionRuntimeContext: async () => undefined,
    isTrackedCurrent: () => !ended,
  });
  const asks: string[] = [];
  vi.spyOn(axios, 'get').mockImplementation(async url => ({ status: 200, data: !String(url).endsWith('/pending') ? { session: {
    ...createSessionRecordFixture({ id: 's', encryptionMode: 'plain', metadata: '{}' }),
    ...('scoped' in row ? { share: { accessLevel: 'edit', canApprovePermissions: false } } : {}) } } : { pendingVersion: 1, pending: [
    { localId: 'going', status: 'queued', deliveryStatus: { status: 'delivering' }, requestedAction: { v: 1, kind: 'enqueue' } },
    { localId: 'waiting', status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction: { v: 1, kind: 'enqueue' } },
    { localId: 'later', status: 'queued', deliveryStatus: { status: 'queued' }, requestedAction: { v: 1, kind: 'enqueue' } },
  ] } }));
  vi.spyOn(axios, 'patch').mockImplementation(async (url, body, config) => {
    expect(ended).toBe(true);
    expect(body).toEqual({ requestedAction: { v: 1, kind: 'enqueue' }, resumeWhenAvailable: true });
    const { origin, pathname } = new URL(url);
    expect(pathname).toBe('/v2/sessions/s/pending/waiting/action');
    asks.push(`${String(config?.headers?.Authorization).slice('Bearer '.length)} ${origin}`);
    return { status: 200, data: { ok: true, didUpdate: true, requestedAction: { v: 1, kind: 'enqueue' } } };
  });
  const stop = createGuardSessionRunnerStop({ withAccess,
    stopSession: async () => { ended = row.stopped; return row.stop; } });
  expect(await stop('s', tracked, new AbortController().signal)).toBe(row.stopped);
  expect(asks).toEqual(row.asks);
});
