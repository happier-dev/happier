import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod/mini';
import { PluginError } from '@happier-dev/plugin-sdk/errors';
import { isAccountIdForStorageKey } from '@happier-dev/protocol/auth/accountIdForStorageKey';
import { readOrCreateDeviceLocalSecretStorage } from '@/daemon/deviceLocalSecretStorage';
import { constantTimeEqualUtf8, publishPrivateBearerFileIfAbsent, readPrivateBearerFile, replacePrivateBearerFile } from '@/daemon/privateBearerFile';

const StoredPassword = z.strictObject({ v: z.literal(1), accountId: z.string(), ciphertext: z.string(),
  recoveryConfirmed: z.optional(z.boolean()) });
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

/** The person repairs this one by importing the Vault's phrase here, so its cause reaches them by name. */
const recoveryRequired = () => new PluginError({ code: 'backup_vault_recovery_required', message: 'backup_vault_recovery_required' });

/** Opens the Account's Vault with a password: `incorrect` when another key made its backups, `empty` before the first one. */
type VerifyVaultRepository = (password: string) => Promise<'verified' | 'incorrect' | 'empty'>;

/** One Account's restic key remains on this device. Recovery is shown only by an explicit local export. */
export function createVaultRepositoryPasswordCustody(input: Readonly<{ homeDir: string; keyFile: string }>) {
  const storage = () => readOrCreateDeviceLocalSecretStorage({ path: input.keyFile });
  const readExisting = async (accountId: string) => {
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
    return { password: parsePassword(opened), stored: parsed };
  };
  return {
    async read(accountId: string): Promise<string> {
      const password = await readExisting(accountId);
      if (!password) throw recoveryRequired();
      return password.password;
    },
    /** `verifyRepository` is passed when a new repository may be created: every repository of the Vault keeps one phrase. */
    async readForRepository(accountId: string, repositoryExists: () => Promise<boolean>,
      verifyRepository?: VerifyVaultRepository): Promise<string> {
      const current = await readExisting(accountId);
      if (current) {
        if (await verifyRepository?.(current.password) === 'incorrect') throw recoveryRequired();
        return current.password;
      }
      // A second key can't open what another Machine already stored.
      if (await repositoryExists()) throw recoveryRequired();
      return await this.readOrCreate(accountId);
    },
    /** Whether this Machine holds a key and its person said they saved the phrase. Never the phrase, never a new key. */
    async readRecoveryState(accountId: string): Promise<'none' | 'notSaved' | 'saved'> {
      const current = await readExisting(accountId);
      return current ? current.stored.recoveryConfirmed ? 'saved' : 'notSaved' : 'none';
    },
    async readOrCreate(accountId: string): Promise<string> {
      const current = await readExisting(accountId);
      if (current) return current.password;
      const password = randomBytes(32).toString('base64url');
      const ciphertext = (await storage()).sealJson({ purpose: PURPOSE, value: password });
      const published = await publishPrivateBearerFileIfAbsent({ path: accountPath(input.homeDir, accountId),
        contents: JSON.stringify({ v: 1, accountId, ciphertext }) });
      if (published) return password;
      return (await readExisting(accountId))?.password ?? (() => { throw new Error('backup_vault_password_unavailable'); })();
    },
    /** The phrase, or null when this Machine has none that opens the Vault: a key whose first backup failed opens nothing. */
    async exportRecovery(accountId: string, verifyRepository: VerifyVaultRepository): Promise<string | null> {
      const current = await readExisting(accountId);
      if (!current || await verifyRepository(current.password) !== 'verified') return null;
      return `${RECOVERY_PREFIX}${current.password}`;
    },
    /** The person kept the phrase: they said so in the App, or typed it again in the terminal. */
    async confirmRecovery(accountId: string, recovery?: string): Promise<void> {
      const current = await readExisting(accountId);
      if (!current || recovery !== undefined && !constantTimeEqualUtf8(`${RECOVERY_PREFIX}${current.password}`, recovery)) {
        throw new Error('backup_vault_recovery_invalid');
      }
      if (current.stored.recoveryConfirmed) return;
      await replacePrivateBearerFile({ path: accountPath(input.homeDir, accountId),
        contents: JSON.stringify({ ...current.stored, recoveryConfirmed: true }) });
    },
    async importRecovery(accountId: string, recovery: string,
      verifyRepository: VerifyVaultRepository): Promise<'verified' | 'empty'> {
      const path = accountPath(input.homeDir, accountId);
      if (!recovery.startsWith(RECOVERY_PREFIX)) throw new Error('backup_vault_recovery_invalid');
      const password = parsePassword(recovery.slice(RECOVERY_PREFIX.length));
      const current = await readExisting(accountId);
      const matches = current !== null && constantTimeEqualUtf8(current.password, password);
      // The repository decides which phrase is right, so a key that opens nothing gives way even when it was marked saved.
      const verified = await verifyRepository(password);
      if (verified === 'incorrect') throw new Error('backup_vault_recovery_invalid');
      if (matches && current.stored.recoveryConfirmed) return verified;
      if (verified === 'empty' && current && !matches) throw new Error('backup_vault_recovery_conflict');
      const ciphertext = (await storage()).sealJson({ purpose: PURPOSE, value: password });
      const contents = JSON.stringify({ v: 1, accountId, ciphertext, recoveryConfirmed: true });
      if (current) {
        const latest = await readExisting(accountId);
        if (!latest || latest.stored.ciphertext !== current.stored.ciphertext) {
          if (latest?.stored.recoveryConfirmed && constantTimeEqualUtf8(latest.password, password)) return verified;
          throw new Error('backup_vault_recovery_conflict');
        }
        await replacePrivateBearerFile({ path, contents });
        return verified;
      }
      const published = await publishPrivateBearerFileIfAbsent({ path, contents });
      if (!published && (await readExisting(accountId))?.password !== password) throw new Error('backup_vault_recovery_conflict');
      return verified;
    },
  };
}
