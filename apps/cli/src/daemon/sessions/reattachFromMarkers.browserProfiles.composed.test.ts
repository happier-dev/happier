import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readdir, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { expect, it, vi } from 'vitest';

import { createConfiguredBrowserProfileStore } from '../browser/profiles/configuredStore';
import { deriveSessionBrowserProfileId } from '../browser/profiles/store';
import { writeSessionMarker } from '../sessionRegistry';
import { withConfiguredDaemonTestHome } from '../testkit/fakeDaemonLifecycle.testkit';
import { legacyPidSessionTrackingKey, mintSessionTrackingKey, type SessionTrackingKey } from './sessionTrackingKey';
import type { TrackedSession } from '../types';
import { reattachTrackedSessionsFromMarkers } from './reattachFromMarkers';

// Process discovery is an OS boundary. Markers, liveness, startup reconciliation
// and Browser disk storage remain real; no stack or Browser engine is started.
vi.mock('../doctor', async importOriginal => ({
  ...await importOriginal<typeof import('../doctor')>(),
  findAllHappyProcesses: vi.fn(async () => []),
  findHappyProcessesByPid: vi.fn(async () => []),
}));

it.each(['SIGTERM', 'SIGKILL'] as const)('keeps the sign-ins of a %s-ended Session at startup without the bytes Chromium downloads again', async signal => {
  await withConfiguredDaemonTestHome({ prefix: 'browser-unclean-stop-' }, async () => {
    const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      if (!child.pid) throw new Error('Missing owned fixture PID');
      const deadSessionId = `browser-ended-${signal}`;
      const liveSessionId = 'browser-still-live';
      await writeSessionMarker({ trackingKey: legacyPidSessionTrackingKey(child.pid), pid: child.pid,
        happySessionId: deadSessionId, startedBy: 'daemon' });
      // A stale runner marker can coexist with a live sibling for one Session.
      // Startup's recovered Session result, rather than the dead PID, owns retention.
      await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: child.pid,
        happySessionId: liveSessionId, startedBy: 'daemon' });
      const guestSessionId = 'browser-ended-guest';
      await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: child.pid, happySessionId: guestSessionId,
        startedBy: 'daemon', requesterWorkAttributionV1: { accountId: 'guest', serverId: 'home', machineId: 'machine', installationId: 'installation' } });
      const previous = createConfiguredBrowserProfileStore();
      const guestProfileId = deriveSessionBrowserProfileId(guestSessionId);
      const deadProfileId = deriveSessionBrowserProfileId(deadSessionId);
      const liveProfileId = deriveSessionBrowserProfileId(liveSessionId);
      for (const [sessionId, profileId] of [[deadSessionId, deadProfileId], [liveSessionId, liveProfileId], [guestSessionId, guestProfileId]]) {
        previous.register({ profileId, storageMode: 'ephemeral', owner: { kind: 'session', id: sessionId }, cleanupOnSessionClose: true });
        for (const name of ['Default/Cookies', 'Default/Cache/data', 'Safe Browsing/lists', 'component_crx_cache/item']) {
          const file = join(previous.resolveProfileDirectory(profileId), name);
          await mkdir(dirname(file), { recursive: true });
          await writeFile(file, 'fixture');
        }
      }
      for (const storageMode of ['user', 'plugin'] as const) {
        await previous.registerPersistentProfile({ profileId: `saved-${storageMode}`, storageMode,
          owner: { kind: storageMode, id: 'fixture-owner' } });
      }
      child.kill(signal);
      await exited;
      expect(await stat(previous.resolveProfileDirectory(deadProfileId))).toBeTruthy();
      // A Session that outlives its daemon is already tracked by reattachment.
      const trackingKey = legacyPidSessionTrackingKey(process.pid);
      const tracked = new Map<SessionTrackingKey, TrackedSession>([[trackingKey,
        { trackingKey, pid: process.pid, happySessionId: liveSessionId, startedBy: 'daemon' }]]);
      const result = await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: tracked });
      expect(result.orphanedDeadDaemonSessions).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: deadSessionId }),
        expect.objectContaining({ sessionId: liveSessionId, recoveredLiveSession: true }),
      ]));
      expect(result.recoveredLiveSessionIds).toContain(liveSessionId);
      await expect(stat(previous.resolveProfileDirectory(liveProfileId))).resolves.toBeTruthy();
      for (const mode of ['user', 'plugin']) {
        await expect(createConfiguredBrowserProfileStore().loadPersistentProfile(`saved-${mode}`)).resolves.toMatchObject({ storageMode: mode });
      }
      expect((await readdir(previous.resolveProfileDirectory(deadProfileId), { recursive: true })).sort())
        .toEqual(['Default', join('Default', 'Cookies')]);
      // Another person's Session may be deleted without this daemon hearing of it, so nothing of it stays.
      await expect(stat(previous.resolveProfileDirectory(guestProfileId))).rejects.toMatchObject({ code: 'ENOENT' });
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });
});

it('keeps startup reattachment whole when one ended Session profile cannot be read', async () => {
  await withConfiguredDaemonTestHome({ prefix: 'browser-unclean-purge-failure-' }, async () => {
    const child = spawn(process.execPath, ['-e', "process.send('ready'); setInterval(() => {}, 1000)"],
      { stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const exited = once(child, 'exit');
    try {
      await once(child, 'message');
      if (!child.pid) throw new Error('Missing owned fixture PID');
      const brokenSessionId = 'browser-ended-broken';
      const endedSessionId = 'browser-ended-clean';
      for (const happySessionId of [brokenSessionId, endedSessionId]) {
        await writeSessionMarker({ trackingKey: mintSessionTrackingKey(), pid: child.pid, happySessionId, startedBy: 'daemon' });
      }
      const store = createConfiguredBrowserProfileStore();
      // A file where the default Session profile directory belongs makes that one Session throw.
      const brokenPath = store.resolveProfileDirectory(deriveSessionBrowserProfileId(brokenSessionId));
      await mkdir(join(brokenPath, '..'), { recursive: true });
      await writeFile(brokenPath, 'not a directory');
      const endedPath = store.resolveProfileDirectory(deriveSessionBrowserProfileId(endedSessionId));
      await mkdir(join(endedPath, 'Safe Browsing'), { recursive: true });
      child.kill('SIGKILL');
      await exited;
      const result = await reattachTrackedSessionsFromMarkers({ trackedSessionsByKey: new Map() });
      expect(result.inventoryReliable).toBe(true);
      expect(result.orphanedDeadDaemonSessions).toEqual(expect.arrayContaining([
        expect.objectContaining({ sessionId: brokenSessionId }), expect.objectContaining({ sessionId: endedSessionId }),
      ]));
      await expect(readdir(endedPath)).resolves.toEqual([]);
    } finally {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
      await exited;
    }
  });
});
