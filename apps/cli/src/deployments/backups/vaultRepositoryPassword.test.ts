import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { createVaultRepositoryPasswordCustody } from './vaultRepositoryPassword';

const roots: string[] = [];
const opensRepository = async () => 'verified' as const;
const noRepositoryProbe = async (): Promise<never> => { throw new Error('Unexpected repository verification'); };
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
  const recovery = await first.exportRecovery(accountId, opensRepository);
  if (recovery === null) throw new Error('Expected a recovery phrase');
  expect(recovery).toContain(password);

  const second = createVaultRepositoryPasswordCustody({ homeDir: secondRoot, keyFile: join(secondRoot, 'device-local-key.json') });
  await expect(second.read(accountId)).rejects.toThrow('backup_vault_recovery_required');
  await second.importRecovery(accountId, recovery, async candidate => candidate === password ? 'verified' : 'incorrect');
  expect(await second.readOrCreate(accountId)).toBe(password);
  await expect(second.importRecovery(accountId, `happier-vault-v1:${'A'.repeat(43)}`, async () => 'empty')).rejects.toThrow('backup_vault_recovery_conflict');
  expect(await second.read(accountId)).toBe(password);
});

it.each([false, true])('replaces a key whose first backup failed only by the phrase that opens the repository (marked saved: %s)', async saved => {
  const root = await mkdtemp(join(tmpdir(), 'happier-vault-abandoned-export-'));
  roots.push(root);
  const accountId = '91af2c4a-0fda-4a80-b770-1d42289634c0';
  const custody = createVaultRepositoryPasswordCustody({ homeDir: root, keyFile: join(root, 'device-local-key.json') });
  const abandoned = await custody.readOrCreate(accountId);
  if (saved) await custody.confirmRecovery(accountId);
  const realPassword = Buffer.alloc(32, 4).toString('base64url');
  const realPhrase = `happier-vault-v1:${realPassword}`;
  const incorrect = `happier-vault-v1:${Buffer.alloc(32, 5).toString('base64url')}`;
  const openRepository = async (password: string) => password === realPassword ? 'verified' as const : 'incorrect' as const;

  // Another Machine made the first real backup meanwhile: this key opens nothing, so its phrase is not one to keep.
  expect(await custody.exportRecovery(accountId, openRepository)).toBeNull();
  expect(await custody.exportRecovery(accountId, async () => 'empty')).toBeNull();
  await expect(custody.exportRecovery(accountId, async () => { throw new Error('Vault unreachable'); })).rejects.toThrow('Vault unreachable');

  await expect(custody.importRecovery(accountId, incorrect, openRepository)).rejects.toThrow('backup_vault_recovery_invalid');
  expect(await custody.read(accountId)).toBe(abandoned);
  await custody.importRecovery(accountId, realPhrase, openRepository);
  expect(await custody.readForRepository(accountId, async () => {
    throw new Error('Verified recovery should not need a repository probe');
  })).toBe(realPassword);
  expect(await custody.exportRecovery(accountId, openRepository)).toBe(realPhrase);
  await expect(custody.importRecovery(accountId, incorrect, openRepository)).rejects.toThrow('backup_vault_recovery_invalid');
  expect(await custody.read(accountId)).toBe(realPassword);
});

it('rejects an invalid Account or recovery phrase before writing custody', async () => {
  const root = await mkdtemp(join(tmpdir(), 'happier-vault-secret-invalid-'));
  roots.push(root);
  const custody = createVaultRepositoryPasswordCustody({ homeDir: root, keyFile: join(root, 'device-local-key.json') });
  await expect(custody.readOrCreate('../other')).rejects.toThrow('backup_vault_account_invalid');
  await expect(custody.importRecovery('c12345678901234567890', 'happier-vault-v1:invalid', noRepositoryProbe))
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
  expect(await custody.readRecoveryState(accountId)).toBe('none');

  // The first backup makes its key and runs; nobody has to save the phrase before it.
  const password = await custody.readForRepository(accountId, emptyRepository);
  expect(password).toBe(await custody.read(accountId));
  expect(await custody.readRecoveryState(accountId)).toBe('notSaved');
  expect(await custody.readForRepository(accountId, existingRepository)).toBe(password);
  const phrase = await custody.exportRecovery(accountId, opensRepository);
  if (phrase === null) throw new Error('Expected a recovery phrase');
  await expect(custody.confirmRecovery(accountId, `${phrase}wrong`)).rejects.toThrow('backup_vault_recovery_invalid');
  await custody.confirmRecovery(accountId, phrase);
  expect(await custody.readRecoveryState(accountId)).toBe('saved');
  expect(await custody.readForRepository(accountId, async () => {
    throw new Error('Confirmed recovery should not need a repository probe');
  })).toBe(password);
});
