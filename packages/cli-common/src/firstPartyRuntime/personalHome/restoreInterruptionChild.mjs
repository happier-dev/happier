import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import { join } from 'node:path';

import { createPersonalHomeBackupWithLease } from './backup.ts';
import { assertPersonalHomeBootAdmission } from './bootAdmission.ts';
import { syncPersonalHomeParentDirectory } from './durableFile.ts';
import { resolvePersonalHomeRuntimeLayout } from './layout.ts';
import { restorePersonalHomeBackup } from './restore.ts';

const [root, archivePath, recoveryPath, phase, incumbent] = process.argv.slice(2);
const layout = resolvePersonalHomeRuntimeLayout({ homeDir: root, platform: 'linux', mode: 'user' });
const journalPath = join(layout.dataDir, '.operations', 'restore-journal.json');
const configPath = join(layout.configDir, 'server.env');
const rollbackArtifact = `${configPath}.00000000-0000-4000-8000-000000000001.restore-rollback`;
const sqlite = {
  checkpoint: async () => ({ busy: 0 }),
  quickCheck: async () => true,
  close: async () => undefined,
};

// Interrupt after the journal rename and directory sync, bypassing normal restore cleanup.
const rename = fs.rename;
fs.rename = async (source, destination) => {
  await rename(source, destination);
  if (destination !== journalPath || phase === 'applying_configuration') return;
  const journal = JSON.parse(await fs.readFile(journalPath, 'utf8'));
  if (journal.phase !== phase) return;
  if (phase === 'preserving' && !journal.entries.some(({ state }) => state === 'preserved')) return;
  if (phase === 'promoting' && !journal.entries.some(({ state }) => state === 'promoted')) return;
  if (phase === 'rolling_back' && !journal.entries.some(({ state }) => state === 'rollback_applied')) return;
  await syncPersonalHomeParentDirectory(journalPath);
  process.exit(42);
};
syncBuiltinESMExports();

let running = true;
const recordService = async (action) => fs.appendFile(join(root, 'service-commands'), `${action}\n`);
const stopHome = async () => { await recordService('stop'); running = false; };
const result = await restorePersonalHomeBackup({
  layout,
  archivePath,
  confirmOverwrite: true,
  isSchemaSupported: async () => true,
  isHomeRunning: async () => running,
  stopHome,
  startHome: async () => { await assertPersonalHomeBootAdmission(layout); await recordService('start'); running = true; },
  healthCheck: async () => phase !== 'rolling_back',
  sqliteMaintenance: async () => sqlite,
  runMigrations: async () => undefined,
  verifyStagedIdentity: async () => true,
  inspectConfigurationStorage: async () => ({ targetPath: configPath, incomingBytes: 32, rollbackBytes: 32 }),
  ...(incumbent === 'initialized' ? {
    prepareOccupiedDestination: async () => ({
      homeServerIdentityId: 'home-identity',
      createRecoveryArchive: async () => {
        const wasRunning = running;
        await stopHome();
        const archive = await createPersonalHomeBackupWithLease({
          layout,
          operationLeaseHeld: true,
          outputPath: recoveryPath,
          stagingDir: join(root, 'recovery-staging'),
          homeServerIdentityId: 'home-identity',
          schemaVersion: '1',
          happierVersion: '0.0.0',
          configuration: {},
          sqlite,
        });
        return { archive, wasRunning };
      },
    }),
  } : {}),
  prepareConfiguration: async () => {
    await fs.copyFile(configPath, rollbackArtifact);
    return {
      rollbackArtifact,
      apply: async () => {
        await fs.writeFile(configPath, 'incoming-configuration');
        if (phase === 'applying_configuration') process.exit(42);
      },
      rollback: async () => fs.copyFile(rollbackArtifact, configPath),
    };
  },
});
throw new Error(`Restore reached ${result.outcome} without interrupting at ${phase}. ${result.error ?? ''}`);
