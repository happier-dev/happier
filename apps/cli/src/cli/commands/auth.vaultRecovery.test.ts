import { afterEach, expect, it, vi } from 'vitest';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { configuration, reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { handleAuthCommand } from './auth';
import { handleVaultRecoveryCommand } from './auth/vaultRecovery';

const accountId = 'c12345678901234567890';
const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: accountId,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
const prompt = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock('@/terminal/prompts/promptInput', async original => ({
  ...await original<typeof import('@/terminal/prompts/promptInput')>(), promptSecretInput: prompt,
}));

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

it('uses the selected Home for recovery, exports no unusable phrase, and imports for an empty Vault', async () => {
  await withTempDir('happier-vault-recovery-command-', async home => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'HAPPIER_LOCAL_SERVER_URL']);
    try {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: 'fixture-server',
        HAPPIER_SERVER_URL: 'https://home.example.test', HAPPIER_LOCAL_SERVER_URL: 'http://127.0.0.1:53288' });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token });
      const custody = createVaultRepositoryPasswordCustody({ homeDir: configuration.happyHomeDir,
        keyFile: configuration.deviceLocalSecretKeyFile });
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      // A computer that made no Vault backup has no key. Making one here would block the import of the key that opens
      // backups another computer made, so it says so and names the import, before it prints or asks anything.
      await expect(handleVaultRecoveryCommand(['export'])).rejects.toThrow(/happier auth vault-recovery import/);
      expect(await custody.readRecoveryState(accountId)).toBe('none');
      expect(prompt).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();

      const phrase = `happier-vault-v1:${await custody.readOrCreate(accountId)}`;
      let refused = false;
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('http://127.0.0.1:53288/v1/account/backup-vault/credentials');
        expect(JSON.parse(String(init?.body))).toEqual({ requestedBytes: 0, operation: 'recover' });
        if (refused) return Response.json({ error: 'vault_entitlement_required' }, { status: 403 });
        return Response.json({ endpoint: 'https://s3.us-east-005.backblazeb2.com',
          region: 'us-east-005', bucket: 'vault-fixture', prefix: `accounts/${accountId}/vault`,
          accessKeyId: 'recovery-id', secretAccessKey: 'secret', expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          usageBytes: 0, storageBytes: 1000, repositoryPrefix: null });
      }));
      // A key whose first backup never finished opens nothing either.
      await expect(handleAuthCommand(['vault-recovery', 'export'])).rejects.toThrow(/happier auth vault-recovery import/);
      expect(prompt).not.toHaveBeenCalled();
      expect(log).not.toHaveBeenCalled();
      expect(await custody.readRecoveryState(accountId)).toBe('notSaved');

      refused = true;
      prompt.mockResolvedValueOnce(phrase);
      await expect(handleAuthCommand(['vault-recovery', 'import'])).rejects.toMatchObject({ code: 'vault_entitlement_required' });
      expect(await custody.readRecoveryState(accountId)).toBe('notSaved');

      refused = false;
      prompt.mockResolvedValueOnce(phrase);
      await handleAuthCommand(['vault-recovery', 'import']);
      expect(`happier-vault-v1:${await custody.read(accountId)}`).toBe(phrase);
      expect(await custody.readRecoveryState(accountId)).toBe('saved');
    } finally { env.restore(); reloadConfiguration(); }
  });
});
