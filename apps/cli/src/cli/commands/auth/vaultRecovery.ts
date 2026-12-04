import { configuration } from '@/configuration';
import { readStoredCredentials } from '@/persistence';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { createVaultRepositoryPasswordCustody } from '@/deployments/backups/vaultRepositoryPassword';
import { promptSecretInput } from '@/terminal/prompts/promptInput';

/** An explicit local ceremony; the restic key never enters Home or a CLI argument. */
export async function handleVaultRecoveryCommand(args: readonly string[], signal?: AbortSignal): Promise<void> {
  if (args.length !== 1 || args[0] !== 'export' && args[0] !== 'import') {
    throw new Error('Usage: happier auth vault-recovery export|import');
  }
  const credentials = await readStoredCredentials();
  const accountId = credentials && readAccountIdFromToken(credentials.token);
  if (!accountId) throw new Error('Sign in to the Vault Account on this Machine first.');
  const custody = createVaultRepositoryPasswordCustody({ homeDir: configuration.happyHomeDir,
    keyFile: configuration.deviceLocalSecretKeyFile });
  if (args[0] === 'export') {
    console.log(await custody.exportRecovery(accountId));
    return;
  }
  const phrase = await promptSecretInput('Vault recovery phrase: ', { signal });
  await custody.importRecovery(accountId, phrase.trim());
  console.log('Vault recovery phrase stored on this Machine.');
}
