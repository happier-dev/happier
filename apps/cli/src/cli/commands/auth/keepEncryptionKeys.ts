import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { cmd, fail, gray, neutral, ok, warn } from '@happier-dev/cli-common/output';

import { fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/accountEncryptionCurrentness';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { renewCredentialForActionInvocation } from '@/auth/refreshStoredCredentials';
import { configuration } from '@/configuration';
import { readAccountE2eeCustody, readStoredCredentialCustodyForServerId, writeAccountE2eeCustodyForServerId } from '@/persistence';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';

export function confirmKeepEncryptionKeys(signal?: AbortSignal): Promise<boolean> {
  console.log(warn('This Account isn\'t encrypted on its Home'));
  console.log(gray('  Keep this computer\'s keys for older encrypted history. If you expected encryption, answer no.'));
  return promptConfirmYesNo('Keep keys and continue?', { default: 'no', maxAttempts: 1, ...(signal ? { signal } : {}) });
}

/**
 * The person's one local confirmation that moves this computer's active keys
 * to history when the Home reports the Account as unencrypted. A Home's
 * report alone never does this; removing keys stays a separate decision.
 */
export async function handleAuthKeepEncryptionKeys(argv: string[] = [], signal?: AbortSignal): Promise<void> {
  signal?.throwIfAborted();
  await applyServerSelectionFromArgs(argv);
  const serverId = configuration.activeServerId;
  const stored = await readStoredCredentialCustodyForServerId(serverId);
  if (!stored) {
    console.log(fail('Not authenticated'));
    console.log(gray(`  Run ${cmd('happier auth login')} to sign in.`));
    return;
  }
  if (readAccountE2eeCustody(stored) !== 'active') {
    console.log(neutral('This computer holds no active encryption keys for this Account. Nothing to change.'));
    return;
  }
  const credentials = await renewCredentialForActionInvocation(serverId, stored, { serverHttpBaseUrl: resolveServerHttpBaseUrl(), signal });
  try {
    const { mode } = await fetchAccountEncryptionCurrentnessFromServer({ credentials: credentials, token: credentials.token, ...(signal ? { signal } : {}) });
    // This read can itself follow the person's own statement that encryption was turned off.
    if (mode === 'plain') printKeysKept();
    else console.log(neutral('This Account is end-to-end encrypted. Nothing to change.'));
    return;
  } catch (error) {
    if (!isAccountModeDowngradeUnverifiedError(error)) throw error;
  }
  const keep = await confirmKeepEncryptionKeys(signal);
  if (!keep) {
    console.log(gray('  Nothing changed. Account writes from this computer stay paused.'));
    return;
  }
  if (!await writeAccountE2eeCustodyForServerId(serverId, credentials.token, 'historical')) {
    throw new Error('Stored credentials changed while confirming. Run the command again.');
  }
  printKeysKept();
}

function printKeysKept(): void {
  console.log(ok('Kept the keys for older encrypted history'));
  console.log(gray(`  A running daemon applies this when it reconnects; run ${cmd('happier daemon restart')} to apply it now.`));
}
