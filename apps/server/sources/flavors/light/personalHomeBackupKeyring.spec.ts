import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { resolvePersonalHomeRuntimeLayout } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/layout';
import { createPersonalHomeBackup } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/backup';
import { restorePersonalHomeBackup } from '../../../../../packages/cli-common/src/firstPartyRuntime/personalHome/restore';
import {
  ensureAuthSigningKeyring,
  ensureHandyMasterSecret,
  ensureStorageSealingKeyring,
} from './env';
import { decryptString, encryptString, initEncrypt, readSealedKeyId } from '@/modules/encrypt';

function stubSqliteMaintenance() {
  return {
    checkpoint: async () => ({ busy: 0 }),
    quickCheck: async () => true,
    close: async () => undefined,
  };
}

function createRestoreHooks(configDir: string) {
  return {
    isSchemaSupported: async () => true,
    sqliteMaintenance: async () => stubSqliteMaintenance(),
    runMigrations: async () => undefined,
    verifyStagedIdentity: async () => true,
    inspectConfigurationStorage: async () => ({
      targetPath: join(configDir, 'server.env'),
      incomingBytes: 64,
      rollbackBytes: 64,
    }),
    prepareConfiguration: async () => {
      const rollbackArtifact = join(configDir, 'server.env.00000000-0000-4000-8000-000000000001.restore-rollback');
      await mkdir(configDir, { recursive: true });
      await writeFile(rollbackArtifact, 'previous-env\n', { mode: 0o600 });
      return {
        rollbackArtifact,
        apply: async () => undefined,
        rollback: async () => undefined,
      };
    },
  };
}

describe('Personal Home backup and restore with server keyrings', () => {
  it('preserves storage sealing and auth signing keyrings so restored Home can unseal sealed data', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-personal-home-keyring-'));
    try {
      const sourceHome = join(root, 'source-home');
      const destHome = join(root, 'dest-home');
      const sourceLayout = resolvePersonalHomeRuntimeLayout({ homeDir: sourceHome, platform: 'linux', mode: 'user' });
      const destLayout = resolvePersonalHomeRuntimeLayout({ homeDir: destHome, platform: 'linux', mode: 'user' });

      await mkdir(sourceLayout.dataDir, { recursive: true });
      await mkdir(sourceLayout.publicFilesDir, { recursive: true });
      await mkdir(sourceLayout.privateFilesDir, { recursive: true });
      await writeFile(sourceLayout.databasePath, 'sqlite-fixture-bytes');

      const sourceEnv: NodeJS.ProcessEnv = {};
      await ensureHandyMasterSecret(sourceEnv, { dataDir: sourceLayout.dataDir });
      await ensureStorageSealingKeyring(sourceEnv, { dataDir: sourceLayout.dataDir });
      await ensureAuthSigningKeyring(sourceEnv, { dataDir: sourceLayout.dataDir });

      await initEncrypt(
        sourceEnv.HANDY_MASTER_SECRET!,
        JSON.parse(sourceEnv.HAPPIER_SERVER_STORAGE_KEYRING!),
      );
      const sealed = encryptString(['account', 'cred-1'], 'sensitive-connected-service-credential');
      expect(readSealedKeyId(sealed)).toBeTruthy();

      const archivePath = join(root, 'home-backup.tar');
      const backup = await createPersonalHomeBackup({
        layout: sourceLayout,
        outputPath: archivePath,
        stagingDir: join(root, 'backup-stage'),
        homeServerIdentityId: 'home-keyring-test-id',
        schemaVersion: '20260101_init',
        happierVersion: '0.3.0',
        configuration: { PORT: '3005' },
        sqlite: stubSqliteMaintenance(),
      });

      const restore = await restorePersonalHomeBackup({
        layout: destLayout,
        archivePath: backup.path,
        ...createRestoreHooks(destLayout.configDir),
      });
      expect(restore.outcome).toBe('restored');

      // Simulate server startup on the freshly restored Personal Home data dir.
      const restoredEnv: NodeJS.ProcessEnv = {};
      await ensureHandyMasterSecret(restoredEnv, { dataDir: destLayout.dataDir });
      await ensureStorageSealingKeyring(restoredEnv, { dataDir: destLayout.dataDir });
      await ensureAuthSigningKeyring(restoredEnv, { dataDir: destLayout.dataDir });

      await initEncrypt(
        restoredEnv.HANDY_MASTER_SECRET!,
        JSON.parse(restoredEnv.HAPPIER_SERVER_STORAGE_KEYRING!),
      );
      expect(decryptString(['account', 'cred-1'], sealed)).toBe('sensitive-connected-service-credential');

      expect(restoredEnv.HAPPIER_SERVER_STORAGE_KEYRING).toBe(sourceEnv.HAPPIER_SERVER_STORAGE_KEYRING);
      expect(restoredEnv.HAPPIER_SERVER_AUTH_KEYRING).toBe(sourceEnv.HAPPIER_SERVER_AUTH_KEYRING);
      expect((await stat(join(destLayout.dataDir, 'server-storage-keyring.json'))).mode & 0o777).toBe(0o600);
      expect((await stat(join(destLayout.dataDir, 'server-auth-keyring.json'))).mode & 0o777).toBe(0o600);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('restores a legacy v1 archive without keyring files cleanly', async () => {
    const root = await mkdtemp(join(tmpdir(), 'happier-personal-home-legacy-v1-'));
    try {
      const sourceHome = join(root, 'source-home');
      const destHome = join(root, 'dest-home');
      const sourceLayout = resolvePersonalHomeRuntimeLayout({ homeDir: sourceHome, platform: 'linux', mode: 'user' });
      const destLayout = resolvePersonalHomeRuntimeLayout({ homeDir: destHome, platform: 'linux', mode: 'user' });

      await mkdir(sourceLayout.dataDir, { recursive: true });
      await mkdir(sourceLayout.publicFilesDir, { recursive: true });
      await mkdir(sourceLayout.privateFilesDir, { recursive: true });
      await writeFile(sourceLayout.databasePath, 'sqlite-legacy-bytes');
      const sourceEnv: NodeJS.ProcessEnv = {};
      await ensureHandyMasterSecret(sourceEnv, { dataDir: sourceLayout.dataDir });

      // Legacy Home has only handy-master-secret.txt and no keyring files.
      const archivePath = join(root, 'legacy-backup.tar');
      const backup = await createPersonalHomeBackup({
        layout: sourceLayout,
        outputPath: archivePath,
        stagingDir: join(root, 'backup-stage'),
        homeServerIdentityId: 'home-legacy-test-id',
        schemaVersion: '20260101_init',
        happierVersion: '0.3.0',
        configuration: { PORT: '3005' },
        sqlite: stubSqliteMaintenance(),
      });
      expect(backup.manifest.entries.some((entry) => entry.path === 'secrets/server-storage-keyring.json')).toBe(false);
      expect(backup.manifest.entries.some((entry) => entry.path === 'secrets/server-auth-keyring.json')).toBe(false);

      const restore = await restorePersonalHomeBackup({
        layout: destLayout,
        archivePath: backup.path,
        ...createRestoreHooks(destLayout.configDir),
      });
      expect(restore.outcome).toBe('restored');
      expect((await readFile(destLayout.masterSecretPath, 'utf8')).trim()).toBe(sourceEnv.HANDY_MASTER_SECRET);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
