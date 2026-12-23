import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

import { readOrCreateDeviceLocalSecretStorage } from './deviceLocalSecretStorage';

describe('deviceLocalSecretStorage', () => {
  it.skipIf(process.platform === 'win32').each([false, true])('keeps reviewed home traversal while opening a device key (existing: %s)', async (existing) => {
    const home = await mkdtemp(join(tmpdir(), 'happier-device-key-traversal-'));
    const path = join(home, 'device-local-secret-key.json');
    try {
      if (existing) await readOrCreateDeviceLocalSecretStorage({ path });
      await chmod(home, 0o710);

      const storage = await readOrCreateDeviceLocalSecretStorage({ path });

      expect((await stat(home)).mode & 0o777).toBe(0o710);
      expect((await stat(path)).mode & 0o777).toBe(0o600);
      const sealed = storage.sealJson({ purpose: 'execution_run_state', value: { token: 'private' } });
      const restarted = await readOrCreateDeviceLocalSecretStorage({ path });
      expect(restarted.openJson({ purpose: 'execution_run_state', ciphertext: sealed })).toEqual({ token: 'private' });
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('uses the new key after another process deleted this computer’s data', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-device-key-removed-'));
    const path = join(home, 'private', 'device-local-secret-key.json');
    try {
      const first = await readOrCreateDeviceLocalSecretStorage({ path });
      const sealedBefore = first.sealJson({ purpose: 'execution_run_state', value: 'before' });
      await rm(join(home, 'private'), { recursive: true });
      const second = await readOrCreateDeviceLocalSecretStorage({ path });
      const sealed = second.sealJson({ purpose: 'execution_run_state', value: 'after' });
      expect(second.openJson({ purpose: 'execution_run_state', ciphertext: sealedBefore })).toBeNull();

      // A process that starts later knows only the file.
      vi.resetModules();
      const later = await (await import('./deviceLocalSecretStorage')).readOrCreateDeviceLocalSecretStorage({ path });
      expect(later.openJson({ purpose: 'execution_run_state', ciphertext: sealed })).toBe('after');
    } finally { await rm(home, { recursive: true, force: true }); }
  });

  it('publishes one device-local key under concurrent startup and reuses it across daemon restarts', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-device-local-secret-'));
    const privateDirectory = join(home, 'private');
    const path = join(privateDirectory, 'device-local-secret.json');
    try {
      const stores = await Promise.all(
        Array.from({ length: 8 }, async () =>
          await readOrCreateDeviceLocalSecretStorage({ path })),
      );
      const sealed = stores[0]!.sealJson({
        purpose: 'session_respawn_environment',
        value: { OPENAI_API_KEY: 'secret' },
        randomBytes: (length) => new Uint8Array(length).fill(7),
      });

      expect(sealed).not.toContain('secret');
      for (const store of stores) {
        expect(store.openJson({
          purpose: 'session_respawn_environment',
          ciphertext: sealed,
        })).toEqual({ OPENAI_API_KEY: 'secret' });
      }
      const cursorIdentity = stores[0]!.deriveOpaqueIdentity({
        purpose: 'external_session_transcript_refresh_cursor',
        value: 'authority-and-cursor',
      });
      const persisted = JSON.parse(await readFile(path, 'utf8'));
      await writeFile(path, JSON.stringify({ ...persisted, retired: true }));
      const restarted = await readOrCreateDeviceLocalSecretStorage({ path });
      expect(restarted.openJson({ purpose: 'session_respawn_environment', ciphertext: sealed }))
        .toEqual({ OPENAI_API_KEY: 'secret' });
      expect(cursorIdentity).toMatch(/^[0-9a-f]{64}$/);
      for (const store of stores) {
        expect(store.deriveOpaqueIdentity({
          purpose: 'external_session_transcript_refresh_cursor',
          value: 'authority-and-cursor',
        })).toBe(cursorIdentity);
      }
      expect(stores[0]!.deriveOpaqueIdentity({
        purpose: 'external_session_transcript_refresh_cursor',
        value: 'changed-authority-or-cursor',
      })).not.toBe(cursorIdentity);
      const memorySettingsKey = stores[0]!.deriveSecretKey({
        purpose: 'memory_settings_secrets',
      });
      expect(memorySettingsKey).toHaveLength(32);
      for (const store of stores) {
        expect(store.deriveSecretKey({
          purpose: 'memory_settings_secrets',
        })).toEqual(memorySettingsKey);
      }
      const pluginSecretsKey = stores[0]!.deriveSecretKey({
        purpose: 'plugin_secrets',
      });
      expect(pluginSecretsKey).toHaveLength(32);
      expect(pluginSecretsKey).not.toEqual(memorySettingsKey);
      for (const store of stores) {
        expect(store.deriveSecretKey({
          purpose: 'plugin_secrets',
        })).toEqual(pluginSecretsKey);
      }
      const npmRegistryCredentialsKey = stores[0]!.deriveSecretKey({
        purpose: 'npm_registry_credentials',
      });
      expect(npmRegistryCredentialsKey).toHaveLength(32);
      expect(npmRegistryCredentialsKey).not.toEqual(pluginSecretsKey);
      expect(npmRegistryCredentialsKey).not.toEqual(memorySettingsKey);
      for (const store of stores) {
        expect(store.deriveSecretKey({
          purpose: 'npm_registry_credentials',
        })).toEqual(npmRegistryCredentialsKey);
      }
      if (process.platform !== 'win32') {
        expect((await stat(privateDirectory)).mode & 0o777).toBe(0o700);
        expect((await stat(path)).mode & 0o777).toBe(0o600);
      }
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });

  it('binds ciphertext to its exact local purpose and device key', async () => {
    const firstHome = await mkdtemp(join(tmpdir(), 'happier-device-local-secret-a-'));
    const secondHome = await mkdtemp(join(tmpdir(), 'happier-device-local-secret-b-'));
    try {
      const first = await readOrCreateDeviceLocalSecretStorage({
        path: join(firstHome, 'key.json'),
      });
      const second = await readOrCreateDeviceLocalSecretStorage({
        path: join(secondHome, 'key.json'),
      });
      const sealed = first.sealJson({
        purpose: 'session_respawn_environment',
        value: { TOKEN: 'one' },
        randomBytes: (length) => new Uint8Array(length).fill(3),
      });

      expect(second.openJson({
        purpose: 'session_respawn_environment',
        ciphertext: sealed,
      })).toBeNull();
      expect(first.openJson({
        purpose: 'session_respawn_environment',
        ciphertext: `${sealed}x`,
      })).toBeNull();
      expect(first.openJson({
        purpose: 'execution_run_worker_update',
        ciphertext: sealed,
      })).toBeNull();
    } finally {
      await Promise.all([
        rm(firstHome, { recursive: true, force: true }),
        rm(secondHome, { recursive: true, force: true }),
      ]);
    }
  });

  it('fails closed on a corrupt existing key instead of replacing it', async () => {
    const home = await mkdtemp(join(tmpdir(), 'happier-device-local-secret-corrupt-'));
    const path = join(home, 'key.json');
    try {
      await writeFile(path, '{"version":1,"key":"invalid"}', { mode: 0o600 });
      await expect(readOrCreateDeviceLocalSecretStorage({ path })).rejects.toThrow(
        /Invalid device-local secret key/,
      );
      await expect(readOrCreateDeviceLocalSecretStorage({ path })).rejects.toThrow(
        /Invalid device-local secret key/,
      );
    } finally {
      await rm(home, { recursive: true, force: true });
    }
  });
});
