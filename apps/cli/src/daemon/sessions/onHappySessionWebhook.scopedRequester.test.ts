import { join } from 'node:path';
import { expect, it } from 'vitest';

import { readOrCreateDeviceLocalSecretStorage } from '../deviceLocalSecretStorage';
import { readTrackedSessionRequester } from '../sessionEncryption/requesterSessionAccountContextCustody';
import { readSessionMarker } from '../sessionRegistry';
import { persistAcceptedSpawnMarker } from '../spawn/persistAcceptedSpawnMarker';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import type { TrackedSession } from '../types';
import { createOnHappySessionWebhook } from './onHappySessionWebhook';
import { legacyPidSessionTrackingKey } from './sessionTrackingKey';
import { buildTrackedSessionFromMarker } from './trackedSessionFromMarker';

it('keeps the guest Stop requester after a webhook replaces a PID marker with a canonical Session ID', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'scoped-requester-marker-rewrite-' }, async ({ homeDir }) => {
    const pid = 649151;
    const trackingKey = legacyPidSessionTrackingKey(pid);
    const placeholderId = `PID-${pid}`;
    const sessionId = 'guest-session';
    const attribution = { accountId: 'guest', serverId: 'home-identity', machineId: 'machine', installationId: 'installation' };
    const tracked: TrackedSession = {
      trackingKey, pid, startedBy: 'daemon', happySessionId: placeholderId,
      scopedSessionRequester: { attribution, homeServerIdentityId: 'home-identity' },
      spawnOptions: { directory: homeDir, backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' } },
    };
    const deviceLocalSecretStorage = await readOrCreateDeviceLocalSecretStorage({ path: join(homeDir, 'fixture-secret.key') });
    const readProcessIdentityByPidFn = async (pid: number) => ({ pid, processStartTimeMs: 1200, command: 'happier session runner' });
    await persistAcceptedSpawnMarker({ trackedSession: tracked, deviceLocalSecretStorage, readProcessIdentityByPidFn });

    const readRestartedRequester = async (id: string) => {
      const marker = await readSessionMarker(trackingKey);
      expect(marker?.happySessionId).toBe(id);
      if (!marker) throw new Error('Missing Session marker');
      const reattached = buildTrackedSessionFromMarker({ marker, startedByFallback: 'reattached', reattachedFromDiskMarker: true });
      return readTrackedSessionRequester([reattached], id, 'daemon-home');
    };
    const expectedRequester = { ...attribution, serverId: 'daemon-home' };
    expect(await readRestartedRequester(placeholderId)).toEqual(expectedRequester);

    const report = createOnHappySessionWebhook({
      trackedSessionsByKey: new Map([[trackingKey, tracked]]),
      spawnAwaiterByKey: new Map(),
      deviceLocalSecretStorage,
      readProcessIdentityByPidFn,
    });
    await report(sessionId, {
      path: homeDir, host: 'test-host', homeDir, happyHomeDir: homeDir, happyLibDir: homeDir, happyToolsDir: homeDir,
      hostPid: pid, startedBy: 'daemon', machineId: attribution.machineId,
    }, undefined, undefined, trackingKey);
    await tracked.reportMarkerCustody?.pending;

    expect(await readRestartedRequester(sessionId)).toEqual(expectedRequester);
  });
});
