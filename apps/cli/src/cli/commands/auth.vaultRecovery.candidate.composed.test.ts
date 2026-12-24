import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { RESTIC_RUNTIME_V1 } from '@happier-dev/deployments';
import { configuration, reloadConfiguration } from '@/configuration';
import { nativeRestic0191 } from '@/daemon/local/services/launch/nativeResticRegistry.testkit';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { installRestoreBoundary } from '@/deployments/targets/ownServer/nativeRestore.testkit';
import { createOwnServerDockerBoundary } from '@/deployments/targets/ownServer/ownServerDeployment.testkit';
import { writeCredentialsTokenOnly } from '@/persistence';
import { createEnvKeyScope } from '@/testkit/env/envScope';
import { withTempDir } from '@/testkit/fs/tempDir';
import { handleVaultRecoveryCommand } from './auth/vaultRecovery';

const prompt = vi.hoisted(() => vi.fn<() => Promise<string>>());
vi.mock('@/terminal/prompts/promptInput', async original => ({
  ...await original<typeof import('@/terminal/prompts/promptInput')>(), promptSecretInput: prompt,
}));

it('replaces a key marked as saved by the phrase that opens the Vault another Machine filled, and exports only that one', async () => {
  await withTempDir('happier-vault-recovery-import-', async root => {
    const home = join(root, 'home');
    const toolDirectory = join(root, 'tools');
    const env = createEnvKeyScope(['HAPPIER_HOME_DIR', 'HAPPIER_ACTIVE_SERVER_ID', 'HAPPIER_SERVER_URL', 'PATH']);
    const accountId = 'c12345678901234567890';
    const realPassword = Buffer.alloc(32, 4).toString('base64url');
    const token = `${Buffer.from('{}').toString('base64url')}.${Buffer.from(JSON.stringify({ sub: accountId,
      provenance: { v: 1, kind: 'terminal', authority: 'account_automation' } })).toString('base64url')}.signature`;
    const docker = await createOwnServerDockerBoundary(toolDirectory);
    await docker.registerRecordedImage('restic', RESTIC_RUNTIME_V1.image, nativeRestic0191);
    await installRestoreBoundary(root, 'normal', { toolDirectory, environmentId: 'env-recovered',
      repositoryPasswordDigest: createHash('sha256').update(realPassword).digest('hex') });
    try {
      env.patch({ HAPPIER_HOME_DIR: home, HAPPIER_ACTIVE_SERVER_ID: 'fixture-server',
        HAPPIER_SERVER_URL: 'https://home.example.test', PATH: `${toolDirectory}:${process.env.PATH ?? ''}` });
      reloadConfiguration();
      await writeCredentialsTokenOnly({ token });
      const custody = createVaultRepositoryPasswordCustody({ homeDir: configuration.happyHomeDir,
        keyFile: configuration.deviceLocalSecretKeyFile });
      const output = vi.spyOn(console, 'log').mockImplementation(() => undefined);
      let empty = false;
      await custody.readOrCreate(accountId);
      await custody.confirmRecovery(accountId);
      const abandoned = await custody.read(accountId);
      vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, init) => {
        expect(String(url)).toBe('https://home.example.test/v1/account/backup-vault/credentials');
        expect(JSON.parse(String(init?.body))).toEqual({ requestedBytes: 0, operation: 'recover' });
        return Response.json({ endpoint: 'https://s3.us-east-005.backblazeb2.com',
          region: 'us-east-005', bucket: 'vault-fixture', prefix: `accounts/${accountId}/vault`,
          accessKeyId: 'recovery-id', secretAccessKey: 'secret', expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          usageBytes: empty ? 0 : 300, storageBytes: 1000, repositoryPrefix: empty ? null : 'env-recovered' });
      }));

      await expect(handleVaultRecoveryCommand(['export'])).rejects.toThrow(/happier auth vault-recovery import/);
      expect(output).not.toHaveBeenCalled();
      expect(prompt).not.toHaveBeenCalled();
      prompt.mockResolvedValueOnce(`happier-vault-v1:${abandoned}`);
      await expect(handleVaultRecoveryCommand(['import'])).rejects.toThrow('backup_vault_recovery_invalid');
      expect(await custody.read(accountId)).toBe(abandoned);
      prompt.mockResolvedValueOnce(`happier-vault-v1:${realPassword}`);
      await handleVaultRecoveryCommand(['import']);
      expect(await custody.read(accountId)).toBe(realPassword);
      output.mockClear();
      prompt.mockResolvedValueOnce(`happier-vault-v1:${realPassword}`);
      await handleVaultRecoveryCommand(['export']);
      expect(output.mock.calls[0]?.[0]).toBe(`happier-vault-v1:${realPassword}`);

      empty = true;
      prompt.mockResolvedValueOnce(`happier-vault-v1:${realPassword}`);
      await handleVaultRecoveryCommand(['import']);
      expect(output.mock.lastCall?.[0]).toContain('new, empty Vault');
    } finally { vi.unstubAllGlobals(); vi.restoreAllMocks(); env.restore(); reloadConfiguration(); }
  });
}, 30_000);
