import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { configuration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { promptSecretInput } from '@/terminal/prompts/promptInput';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

/** An explicit local ceremony; the restic key never enters Home or a CLI argument. */
export async function handleVaultRecoveryCommand(args: readonly string[], signal?: AbortSignal): Promise<void> {
  if (args.length !== 1 || args[0] !== 'export' && args[0] !== 'import') {
    throw new Error('Usage: happier auth vault-recovery export|import');
  }
  const credentials = await readStoredCredentials();
  const accountId = credentials && readAccountIdFromToken(credentials.token);
  if (!credentials || !accountId) throw new Error('Sign in to the Vault Account on this Machine first.');
  const custody = createVaultRepositoryPasswordCustody({ homeDir: configuration.happyHomeDir,
    keyFile: configuration.deviceLocalSecretKeyFile });
  const verifyRepository = async (password: string) => {
    const { verifyVaultRecoveryRepository } = await import('@/deployments/backups/vaultRecoveryRepository');
    return await verifyVaultRecoveryRepository({ accountId, token: credentials.token,
      serverHttpBaseUrl: resolveServerHttpBaseUrl(), password, signal: signal ?? new AbortController().signal });
  };
  if (args[0] === 'export') {
    const recovery = await custody.exportRecovery(accountId, verifyRepository);
    if (recovery === null) {
      throw new Error('This Machine has no recovery phrase that opens your Vault. '
        + `If another Machine already backs up to your Vault, export the phrase there and run "${readCliToolName()} auth vault-recovery import" here. `
        + 'Otherwise run the first backup, then export.');
    }
    console.log(recovery);
    console.log('Save this phrase securely. If you lose it, you lose access to your Vault backups.');
    const confirmed = await promptSecretInput('Re-enter the Vault recovery phrase to confirm: ', { signal });
    await custody.confirmRecovery(accountId, confirmed.trim());
    console.log('Vault recovery phrase confirmed.');
    return;
  }
  const phrase = await promptSecretInput('Vault recovery phrase: ', { signal });
  const repository = await custody.importRecovery(accountId, phrase.trim(), verifyRepository);
  console.log(repository === 'empty'
    ? 'Vault recovery phrase stored for a new, empty Vault.'
    : 'Vault recovery phrase stored on this Machine.');
}
