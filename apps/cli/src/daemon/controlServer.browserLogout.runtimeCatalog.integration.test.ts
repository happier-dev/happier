import { mkdtemp, mkdir, writeFile, stat, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createDaemonControlApp } from './controlServer';
import { createBrowserProfileStore } from './browser/profiles/store';
import { createBrowserStoragePartitionOwner } from './browser/storage/partitions';

describe('server-scoped logout Browser cleanup', () => {
  it('purges live ephemeral profiles before daemon shutdown, preserving saved profiles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'browser-logout-'));
    const store = createBrowserProfileStore({ storageRootDirectory: root,
      partitionOwner: createBrowserStoragePartitionOwner({ storageRootDirectory: root }) });
    store.register({ profileId: 'ephemeral', storageMode: 'ephemeral', owner: { kind: 'session', id: 'session-a' } });
    store.register({ profileId: 'saved', storageMode: 'user', owner: { kind: 'user', id: 'person-a' } });
    const ephemeral = store.resolveProfileDirectory('ephemeral');
    const saved = store.resolveProfileDirectory('saved');
    await mkdir(ephemeral, { recursive: true }); await writeFile(join(ephemeral, 'private'), 'fixture');
    await mkdir(saved, { recursive: true }); await writeFile(join(saved, 'keep'), 'fixture');
    let shutdown = false;
    const app = createDaemonControlApp({
      getChildren: () => [], machineId: 'machine_local',
      stopSession: async () => ({ status: 'not_found' as const }),
      spawnSession: async () => ({ type: 'success' as const, sessionId: 'unused' }),
      requestShutdown: () => { shutdown = true; }, onHappySessionWebhook: () => {}, controlToken: 'test-token',
      purgeBrowserStorageForLogout: async () => { await store.purgeForLogout(); },
    });
    try {
      const ordinaryStop = await app.inject({ method: 'POST', url: '/stop',
        headers: { 'x-happier-daemon-token': 'test-token' }, payload: {} });
      expect(ordinaryStop.statusCode).toBe(200);
      expect((await stat(ephemeral)).isDirectory()).toBe(true);
      shutdown = false;
      const response = await app.inject({ method: 'POST', url: '/stop',
        headers: { 'x-happier-daemon-token': 'test-token' }, payload: { logout: true } });
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ status: 'stopping' });
      await expect(stat(ephemeral)).rejects.toMatchObject({ code: 'ENOENT' });
      expect((await stat(saved)).isDirectory()).toBe(true);
      expect(shutdown).toBe(true);
    } finally { await app.close(); await rm(root, { recursive: true, force: true }); }
  });
});
