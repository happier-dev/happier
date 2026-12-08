import { afterEach, expect, it, vi } from 'vitest';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { configuration, reloadConfiguration } from '@/configuration';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { handleAuthCommand } from './auth';

const accountId = 'c12345678901234567890';
const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: accountId,
  provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
const prompt = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock('@/terminal/prompts/promptInput', async original => ({
  ...await original<typeof import('@/terminal/prompts/promptInput')>(), promptSecretInput: prompt,
}));

afterEach(() => { vi.restoreAllMocks(); });

it('exports and imports a Vault recovery phrase only through an explicit local command', async () => {
  await withTempDir('happier-vault-recovery-command-', async home => {
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL']);
    try {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: 'fixture-server',
        HAPPIER_SERVER_URL: 'https://home.example.test' });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token });
      const custody = createVaultRepositoryPasswordCustody({ homeDir: configuration.happyHomeDir,
        keyFile: configuration.deviceLocalSecretKeyFile });
      const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      prompt.mockImplementationOnce(() => custody.exportRecovery(accountId));
      await handleAuthCommand(['vault-recovery', 'export']);
      const phrase = String(log.mock.calls[0]?.[0]);
      expect(phrase).toMatch(/^happier-vault-v1:/);
      expect(await custody.readForRepository(accountId, async () => {
        throw new Error('Confirmed recovery should not need a repository probe');
      })).toMatch(/^[A-Za-z0-9_-]{43}$/);
      prompt.mockResolvedValue(phrase);
      await handleAuthCommand(['vault-recovery', 'import']);
      expect(await custody.exportRecovery(accountId)).toBe(phrase);
    } finally { env.restore(); reloadConfiguration(); }
  });
});
