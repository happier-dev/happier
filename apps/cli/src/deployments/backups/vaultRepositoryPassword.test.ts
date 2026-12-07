import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createVaultRepositoryPasswordCustody } from './vaultRepositoryPassword';

const roots: string[] = [];
afterEach(async () => { await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });

it('keeps a stable Account repository password only in protected device-local ciphertext and recovers it on a second device', async () => {
  const firstRoot = await mkdtemp(join(tmpdir(), 'happier-vault-secret-a-'));
  const secondRoot = await mkdtemp(join(tmpdir(), 'happier-vault-secret-b-'));
  roots.push(firstRoot, secondRoot);
  const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
  const first = createVaultRepositoryPasswordCustody({ homeDir: firstRoot, keyFile: join(firstRoot, 'device-local-key.json') });
  const password = await first.readOrCreate(accountId);
  expect(password).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(await first.readOrCreate(accountId)).toBe(password);
  const bytes = await readFile(join(firstRoot, 'backup-vault', `${accountId}.json`), 'utf8');
  expect(bytes).not.toContain(password);
  const recovery = await first.exportRecovery(accountId);
  expect(recovery).toContain(password);

  const second = createVaultRepositoryPasswordCustody({ homeDir: secondRoot, keyFile: join(secondRoot, 'device-local-key.json') });
  await expect(second.read(accountId)).rejects.toThrow('backup_vault_recovery_required');
  await second.importRecovery(accountId, recovery);
  expect(await second.readOrCreate(accountId)).toBe(password);
  await expect(second.importRecovery(accountId, `happier-vault-v1:${'A'.repeat(43)}`)).rejects.toThrow('backup_vault_recovery_conflict');
});

it('rejects an invalid Account or recovery phrase before writing custody', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-vault-secret-invalid-'));
  roots.push(root);
  const custody = createVaultRepositoryPasswordCustody({ homeDir: root, keyFile: join(root, 'device-local-key.json') });
  await expect(custody.readOrCreate('../other')).rejects.toThrow('backup_vault_account_invalid');
  await expect(custody.importRecovery('c12345678901234567890', 'happier-vault-v1:invalid'))
    .rejects.toThrow('backup_vault_recovery_invalid');
});

it('requires the recovery phrase on a new Machine when the Account Vault already holds backups', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-vault-existing-'));
  roots.push(root);
  const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
  const custody = createVaultRepositoryPasswordCustody({ homeDir: root, keyFile: join(root, 'device-local-key.json') });
  const existingRepository = async () => true;
  const emptyRepository = async () => false;
  await expect(custody.readForRepository(accountId, existingRepository)).rejects.toThrow('backup_vault_recovery_required');
  await expect(custody.readForRepository(accountId, emptyRepository)).rejects.toMatchObject({ code: 'vault_recovery_confirmation_required' });
  const password = await custody.read(accountId);
  await expect(custody.readForRepository(accountId, emptyRepository)).rejects.toMatchObject({ code: 'vault_recovery_confirmation_required' });
  expect(await custody.readForRepository(accountId, existingRepository)).toBe(password);
  const phrase = await custody.exportRecovery(accountId);
  await expect(custody.confirmRecovery(accountId, `${phrase}wrong`)).rejects.toThrow('backup_vault_recovery_invalid');
  await custody.confirmRecovery(accountId, phrase);
  expect(await custody.readForRepository(accountId, async () => {
    throw new Error('Confirmed recovery should not need a repository probe');
  })).toBe(password);
});
