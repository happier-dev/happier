import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod/mini';
import { isAccountIdForStorageKey } from '@happier-dev/protocol/auth/accountIdForStorageKey';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { publishPrivateBearerFileIfAbsent, readPrivateBearerFile } from '@/daemon/privateBearerFile';

const StoredPassword = z.strictObject({ v: z.literal(1), accountId: z.string(), ciphertext: z.string() });
const RECOVERY_PREFIX = 'happier-vault-v1:';
const PURPOSE = 'backup_vault_repository_password';

function accountPath(homeDir: string, accountId: string): string {
  if (!isAccountIdForStorageKey(accountId)) throw new Error('backup_vault_account_invalid');
  return join(homeDir, 'backup-vault', `${accountId}.json`);
}

function parsePassword(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value)
    || Buffer.from(value, 'base64url').byteLength !== 32) throw new Error('backup_vault_recovery_invalid');
  return value;
}

/** One Account's restic key remains on this device. Recovery is shown only by an explicit local export. */
export function createVaultRepositoryPasswordCustody(input: Readonly<{ homeDir: string; keyFile: string }>) {
  const storage = () => readOrCreateDeviceLocalSecretStorage({ path: input.keyFile });
  const readExisting = async (accountId: string): Promise<string | null> => {
    const path = accountPath(input.homeDir, accountId);
    let raw: string;
    try { raw = await readPrivateBearerFile(path); }
    catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw error;
    }
    const parsed = StoredPassword.parse(JSON.parse(raw));
    if (parsed.accountId !== accountId) throw new Error('backup_vault_account_mismatch');
    const opened = (await storage()).openJson({ purpose: PURPOSE, ciphertext: parsed.ciphertext });
    if (opened === null) throw new Error('backup_vault_password_unavailable');
    return parsePassword(opened);
  };
  return {
    async read(accountId: string): Promise<string> {
      const password = await readExisting(accountId);
      if (!password) throw new Error('backup_vault_recovery_required');
      return password;
    },
    async readForRepository(accountId: string, repositoryExists: boolean): Promise<string> {
      const current = await readExisting(accountId);
      if (current) return current;
      if (repositoryExists) throw new Error('backup_vault_recovery_required');
      return this.readOrCreate(accountId);
    },
    async readOrCreate(accountId: string): Promise<string> {
      const current = await readExisting(accountId);
      if (current) return current;
      const password = randomBytes(32).toString('base64url');
      const ciphertext = (await storage()).sealJson({ purpose: PURPOSE, value: password });
      const published = await publishPrivateBearerFileIfAbsent({ path: accountPath(input.homeDir, accountId),
        contents: JSON.stringify({ v: 1, accountId, ciphertext }) });
      if (published) return password;
      return await readExisting(accountId) ?? (() => { throw new Error('backup_vault_password_unavailable'); })();
    },
    async exportRecovery(accountId: string): Promise<string> {
      const password = await readExisting(accountId);
      if (!password) throw new Error('backup_vault_password_unavailable');
      return `${RECOVERY_PREFIX}${password}`;
    },
    async importRecovery(accountId: string, recovery: string): Promise<void> {
      const path = accountPath(input.homeDir, accountId);
      if (!recovery.startsWith(RECOVERY_PREFIX)) throw new Error('backup_vault_recovery_invalid');
      const password = parsePassword(recovery.slice(RECOVERY_PREFIX.length));
      const current = await readExisting(accountId);
      if (current) {
        if (current !== password) throw new Error('backup_vault_recovery_conflict');
        return;
      }
      const ciphertext = (await storage()).sealJson({ purpose: PURPOSE, value: password });
      const published = await publishPrivateBearerFileIfAbsent({ path,
        contents: JSON.stringify({ v: 1, accountId, ciphertext }) });
      if (!published && await readExisting(accountId) !== password) throw new Error('backup_vault_recovery_conflict');
    },
  };
}
