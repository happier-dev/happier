import { randomBytes } from 'node:crypto';
import { ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1 } from '@happier-dev/protocol/account/encryptionMode';
import { sealAccountEncryptionOffStatementV1 } from '@happier-dev/protocol/account/encryptionOffStatementV1';
import type { AccountScopedContentCryptoMaterial } from '@happier-dev/protocol/crypto/accountScopedCipher';
import { isAccountModeDowngradeUnverifiedError } from '@happier-dev/sync-client';
import { cmd, fail, gray, neutral, ok, warn } from '@happier-dev/cli-common/output';

import { fetchAccountEncryptionCurrentnessFromServer } from '@/api/client/accountEncryptionCurrentness';
import axios from '@/api/client/credentialAxios';
import { resolveServerHttpBaseUrl } from '@/api/client/serverHttpBaseUrl';
import { resolveCliAccountScopedCryptoMaterial } from '@/auth/accountScopedCryptoMaterial';
import { readAccountIdFromToken } from '@/cloud/decodeJwtPayload';
import { renewCredentialForActionInvocation } from '@/auth/refreshStoredCredentials';
import { configuration } from '@/configuration';
import { readAccountE2eeCustody, readSignedInHomeIdentityId, readStoredCredentialCustodyForServerId, writeAccountE2eeCustodyForServerId } from '@/persistence';
import { applyServerSelectionFromArgs } from '@/server/serverSelection';
import { resolveServerProfileHomeIdentityId } from '@/server/serverProfiles';
import { promptConfirmYesNo } from '@/terminal/prompts/promptConfirmYesNo';
import { readCliToolName } from '@/cli/runtime/publicReleaseChannel';

export function confirmKeepEncryptionKeys(signal?: AbortSignal): Promise<boolean> {
  console.log(warn("Your Account on this Home isn't encrypted. If you never turned encryption on, just continue. "
    + 'If you did, stop here and ask whoever runs this Home.'));
  return promptConfirmYesNo('Keep keys and continue?', { default: 'no', maxAttempts: 1, ...(signal ? { signal } : {}) });
}

/** Share the explicit choice using the sign-in that made it. */
export async function saveCliPlainAccountAcceptance(params: Readonly<{
  accountId: string; homeId: string; token: string; material: AccountScopedContentCryptoMaterial;
  serverBaseUrl: string; signal?: AbortSignal;
}>): Promise<void> {
  const { accountId, homeId, token, material, serverBaseUrl, signal } = params;
  if (signal?.aborted) return;
  try {
    const encryptionOffStatement = sealAccountEncryptionOffStatementV1({
      accountId, homeId, material, offAtMs: Date.now(), randomBytes,
    });
    await axios.put(`${serverBaseUrl}${ACCOUNT_ENCRYPTION_CURRENTNESS_PATH_V1}`, { encryptionOffStatement }, {
      headers: { Authorization: `Bearer ${token}` },
      timeout: configuration.sessionControlHttpTimeoutMs,
      signal,
    });
  } catch {
    // The local choice still counts; the next device can ask.
  }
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
    console.log(gray(`  Run ${cmd(`${readCliToolName()} auth login`)} to sign in.`));
    return;
  }
  if (readAccountE2eeCustody(stored) !== 'active') {
    console.log(neutral('This computer holds no active encryption keys for this Account. Nothing to change.'));
    return;
  }
  const serverBaseUrl = resolveServerHttpBaseUrl();
  const credentials = await renewCredentialForActionInvocation(serverId, stored, { serverHttpBaseUrl: serverBaseUrl, signal });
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
  const accountId = readAccountIdFromToken(credentials.token);
  const homeId = await resolveServerProfileHomeIdentityId(serverId).catch(() => undefined)
    ?? readSignedInHomeIdentityId(serverId, serverBaseUrl);
  const material = resolveCliAccountScopedCryptoMaterial(credentials);
  if (accountId && homeId && material) {
    await saveCliPlainAccountAcceptance({ accountId, homeId, token: credentials.token, material, serverBaseUrl, signal });
  }
  printKeysKept();
}

function printKeysKept(): void {
  console.log(ok('Kept the keys for older encrypted history'));
  console.log(gray(`  A running daemon applies this when it reconnects; run ${cmd(`${readCliToolName()} daemon restart`)} to apply it now.`));
}
