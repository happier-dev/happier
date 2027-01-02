import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createTempDir, removeTempDir } from '@/testkit/fs/tempDir';
import { createAdmittedPluginRuntimeFixture } from '@/plugins/testkit/admittedRuntime';
import { pluginReloadController } from '@/plugins/runtime/reload/singleton';
import { resolveRequesterSessionRuntimeDirectories } from '../../sessionEncryption/requesterSessionRuntimeDirectories';
import { verifyResumeReachableThroughCatalog } from '../catalogHooks';
import { resolveConnectedServiceNativeHomeTargetRoot } from '../materialize/resolveConnectedServiceNativeHomeTarget';
import type { TrackedSession } from '../../types';
import { createConnectedServiceGroupHomeCleanupScheduler } from './createConnectedServiceGroupHomeCleanupScheduler';
import { resolveConnectedServiceHomeDir } from './resolveConnectedServiceHomeDir';
import { legacyPidSessionTrackingKey, type SessionTrackingKey } from '@/daemon/sessions/sessionTrackingKey';

let runtime: Awaited<ReturnType<typeof createAdmittedPluginRuntimeFixture>>;
beforeAll(async () => {
  runtime = await createAdmittedPluginRuntimeFixture({ controller: pluginReloadController,
    runtimeOptions: { pluginIds: ['happier.agent.codex'] } });
});
afterAll(async () => { await runtime?.dispose(); });

async function writeRetainedAccountHome(home: string) {
  await mkdir(join(home, 'codex-home'), { recursive: true });
  await writeFile(join(home, 'codex-home', 'auth.json'), 'fake-selected-credential');
  await writeFile(join(home, 'codex-home', 'retained-history'), 'isolated-session-history');
}

describe('createConnectedServiceGroupHomeCleanupScheduler', () => {
  it('removes ordinary and admitted same-Account homes after the selected Session releases them', async () => {
    const root = await createTempDir('happier-connected-service-account-scoped-home-');
    try {
      const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
      const requesterRoot = (accountId: string) => resolveRequesterSessionRuntimeDirectories({
        activeServerDir: root, connectedServicesMaterializationBaseDir: root, attribution: { accountId },
      }).activeServerDir;
      const homeAt = (activeServerDir: string) => resolveConnectedServiceHomeDir({
        activeServerDir, serviceId: 'happier.agent.codex/openai-codex', profileId: 'work', agentId: 'codex',
      });
      const ownRoots = [root, requesterRoot('owner')];
      const ownHomes = ownRoots.map(homeAt);
      const foreignHome = homeAt(requesterRoot('other-account'));
      await Promise.all([...ownHomes, foreignHome].map(writeRetainedAccountHome));
      const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>([[legacyPidSessionTrackingKey(123), {
        trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'session-1', pid: 123,
        spawnOptions: { directory: '/tmp/project', connectedServices: { v: 2, bindingsByServiceId: {
          'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
        } } },
      }]]);
      const scheduler = createConnectedServiceGroupHomeCleanupScheduler({
        activeServerDir: root, additionalAccountHomeRoots: [ownRoots[1]!], trackedSessionsByKey,
      });
      await expect(scheduler.scheduleDeletedAccountCleanup({ account })).resolves.toMatchObject({ cleaned: false, pending: true });
      await expect(scheduler.cleanupPendingDeletedGroupHomes()).resolves.toEqual([]);
      for (const home of ownHomes) await expect(stat(home)).resolves.toBeTruthy();
      trackedSessionsByKey.clear();
      await scheduler.cleanupPendingDeletedGroupHomes();
      for (const home of ownHomes) {
        await expect(stat(join(home, 'codex-home', 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
        expect(await readFile(join(home, 'codex-home', 'retained-history'), 'utf8')).toBe('isolated-session-history');
      }
      expect(await readFile(join(foreignHome, 'codex-home', 'auth.json'), 'utf8')).toBe('fake-selected-credential');
    } finally { await removeTempDir(root); }
  });

  it('preserves a stopped Codex conversation when revoking an Account used by its pool', async () => {
    const root = await createTempDir('happier-stopped-pool-home-');
    try {
      const service = { pluginId: 'happier.agent.codex', localId: 'openai-codex' };
      const target = { kind: 'group' as const, service, groupId: 'work' };
      const catalog = await runtime.registry.acquireAgentCatalogEntry!('codex');
      const descriptor = await catalog!.getConnectedServiceStateSharingDescriptor!();
      const nativeHome = resolveConnectedServiceNativeHomeTargetRoot({
        agentId: 'codex', activeServerDir: root, nativeHome: descriptor!.nativeHome!, target,
      })!;
      const vendorResumeId = '019fea40-8040-7d00-9b7e-9b8f3b5cfca8';
      const history = join(nativeHome, 'sessions', `rollout-2026-09-07T12-00-00-${vendorResumeId}.jsonl`);
      const conversation = JSON.stringify({ type: 'session_meta', payload: { id: vendorResumeId } }) + '\n';
      const credential = join(nativeHome, 'auth.json');
      await mkdir(join(nativeHome, 'sessions'), { recursive: true });
      await writeFile(history, conversation);
      await writeFile(credential, 'fixture-sign-in');
      const checkResume = () => verifyResumeReachableThroughCatalog('codex', {
        targetMaterializedRoot: nativeHome, vendorResumeId,
      });
      await expect(checkResume()).resolves.toEqual({ ok: true, resolvedPath: history });

      // The restarted daemon has no live registration for the stopped session.
      const scheduler = createConnectedServiceGroupHomeCleanupScheduler({
        activeServerDir: root, trackedSessionsByKey: new Map(),
      });
      await expect(scheduler.scheduleDeletedAccountCleanup({ account: { service, accountId: 'work' } })).resolves.toMatchObject({
        cleaned: true,
      });

      await expect(stat(credential)).rejects.toMatchObject({ code: 'ENOENT' });
      await expect(checkResume()).resolves.toEqual({ ok: true, resolvedPath: history });
      expect(await readFile(history, 'utf8')).toBe(conversation);
    } finally {
      await removeTempDir(root);
    }
  });

  it('retains a revoked account home until its tracked Session exits', async () => {
    const root = await createTempDir('happier-connected-service-account-home-live-target-');
    try {
      const account = { service: { pluginId: 'happier.agent.codex', localId: 'openai-codex' }, accountId: 'work' };
      const trackedSessionsByKey = new Map<SessionTrackingKey, TrackedSession>([[legacyPidSessionTrackingKey(123), {
        trackingKey: legacyPidSessionTrackingKey(123), startedBy: 'daemon', happySessionId: 'session-1', pid: 123,
        spawnOptions: { directory: '/tmp/project', backendTarget: { kind: 'backend', backendId: 'codex', sourceKind: 'built_in' },
          connectedServices: { v: 2, bindingsByServiceId: {
            'happier.agent.codex/openai-codex': { source: 'connected', selection: 'profile', profileId: 'work' },
          } } },
      }]]);
      const home = resolveConnectedServiceHomeDir({ activeServerDir: root, serviceId: 'happier.agent.codex/openai-codex', profileId: 'work', agentId: 'codex' });
      await writeRetainedAccountHome(home);
      const scheduler = createConnectedServiceGroupHomeCleanupScheduler({ activeServerDir: root, trackedSessionsByKey });
      await expect(scheduler.scheduleDeletedAccountCleanup({ account })).resolves.toMatchObject({ cleaned: false, pending: true });
      await expect(scheduler.cleanupPendingDeletedGroupHomes()).resolves.toEqual([]);
      await expect(stat(home)).resolves.toBeTruthy();
      trackedSessionsByKey.clear();
      await expect(scheduler.cleanupPendingDeletedGroupHomes()).resolves.toEqual([expect.objectContaining({ cleaned: true })]);
      await expect(stat(join(home, 'codex-home', 'auth.json'))).rejects.toMatchObject({ code: 'ENOENT' });
      expect(await readFile(join(home, 'codex-home', 'retained-history'), 'utf8')).toBe('isolated-session-history');
    } finally { await removeTempDir(root); }
  });
});
